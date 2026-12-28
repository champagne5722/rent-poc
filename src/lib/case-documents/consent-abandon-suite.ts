import { NextRequest } from 'next/server';
import { describe, expect, it } from 'vitest';
import { POST as postAbandon } from '@/app/api/cases/[id]/abandon/route';
import { POST as advanceDocument } from '@/app/api/cases/[id]/documents/[documentId]/advance/route';
import { POST as postVoidDocument } from '@/app/api/cases/[id]/documents/[documentId]/void/route';
import { POST as postSendConsent } from '@/app/api/cases/[id]/documents/sublease-consent/send/route';
import { createTaskHook } from '@/app/api/contracts/create-task-hook-test-kit';
import { POST as advanceContract } from '@/app/api/mock/advance/route';
import { ABANDONED, useAbandonKit, WITHDRAW_FIRST, type AbandonKit, type Draft, type Reply } from '../contracts/abandon-sending-suite';
import { loadCaseDetailNext } from '../case-detail/server';
import type { CaseDetailDocumentAction } from '../case-detail/view';
import { callAs, type ConcurrentRouteDb } from '../pg/concurrent-route-test-kit';
import { withTx } from '../pg/database';
import { newUlid } from '../pg/ulid';
import { afterConsentRenderHook } from '../sublease-consent/after-render-hook-test-kit';
import { REQUIREMENT_OF } from './repository';
import { asAnotherRequest } from '../pg/half-write-test-kit';

// 附件二送簽處理中放棄案件（#1667）的測試本體。PGlite 版是 consent-abandon.test.ts，真實 PostgreSQL 版是 consent-abandon.pg.test.ts（另有兩個交易真的重疊的案例）。
// 送簽、拒簽、撤回、重送與放棄都從使用者的入口（route）走，建案件用合約那一組的工具（abandon-sending-suite.ts）。
// 「送簽處理中」是服務商建立任務的期間，在兩個交易之間，PGlite 也測得到。
// 使用的測試檔要做的 vi.mock 是請求的身分（callerRequestContext）、線上的服務商（withCreateTaskHook）、附件二的 PDF（withAfterConsentRenderHook）與 DATA_DIR。

const req = (payload?: unknown) => new NextRequest('http://localhost/api/x', { method: 'POST', body: payload === undefined ? undefined : JSON.stringify(payload) });
const reply = async (res: Response): Promise<Reply> => ({ status: res.status, body: (await res.json()) as Reply['body'] });

/** 附件二送簽處理中放棄案件：資料庫擋下，使用者看到的說明。 */
export const CONSENT_BLOCKED = { status: 409, body: { error: '附件二正在送簽，暫時不能放棄案件，請稍後重新整理再試', code: 'sublease_consent_sending' } };
/** 重送的途中案件被放棄：這次送簽不成立。 */
export const CONSENT_REFUSED = { status: 409, body: { error: '案件剛被放棄，附件二沒有送出', code: 'case_abandoned' } };
/** 重送成立、案件沒有被放棄的樣子。 */
export const CONSENT_SENT = { case: 'signing', consent: 'signing', tasks: 1, outbox: ['done'] };
/** 案件放棄、附件二沒有送出的樣子。outbox 是中斷過的送簽留下的紀錄。 */
export const consentAbandoned = (outbox: string[] = []) => ({ case: 'aborted', consent: 'draft', tasks: 0, outbox });

/** 契約書已簽完，附件二沒有完成的兩種原因。之後業者單獨重送附件二。 */
export type Unsigned = 'declined' | 'voided';
export const UNSIGNED: readonly { name: string; how: Unsigned }[] = [
  { name: '附件二被出租人拒簽', how: 'declined' },
  { name: '附件二已撤回', how: 'voided' },
];

export function createConsentKit(kit: () => AbandonKit) {
  const inHost = <T>(d: Draft, sql: string, values: unknown[]) => withTx({ kind: 'org', orgId: d.host.orgId, partyId: d.host.partyId }, async (tx) => (await tx.query<T>(sql, values)).rows);
  const documentCtx = (d: Draft, documentId: string) => ({ params: Promise.resolve({ id: d.caseId, documentId }) });
  const caseCtx = (d: Draft) => ({ params: Promise.resolve({ id: d.caseId }) });

  /** 案件目前的那一份附件二。 */
  async function currentConsent(d: Draft): Promise<string> {
    const [row] = await inHost<{ subject_id: string }>(d, `SELECT subject_id FROM org.case_documents WHERE case_id = $1 AND requirement_key = 'master_lease.sublease_consent'`, [d.caseId]);
    return row.subject_id;
  }
  const end = (d: Draft, documentId: string, how: Unsigned): Promise<Reply> =>
    callAs(d.host, async () => reply(how === 'declined' ? await advanceDocument(req({ event: 'declined' }), documentCtx(d, documentId)) : await postVoidDocument(req(), documentCtx(d, documentId))));

  /** 包租案件：契約書已簽完，附件二被拒簽或撤回，可以單獨重送。 */
  async function readyToResend(how: Unsigned = 'declined'): Promise<Draft> {
    const d = await kit().build.master_lease();
    expect(await kit().send(d)).toMatchObject({ status: 200 });
    const signed = await callAs(d.host, async () => reply(await advanceContract(req({ contract_id: d.contractId, event: 'completed' }))));
    expect(signed, JSON.stringify(signed.body)).toMatchObject({ status: 200 });
    expect(await end(d, await currentConsent(d), how)).toMatchObject({ status: 200 });
    createTaskHook.created.length = 0;
    createTaskHook.voided.length = 0;
    return d;
  }

  /** 單獨重送附件二。afterRender 在產生 PDF 之後、寫入「送簽處理中」之前執行，during 在服務商建立任務的期間執行。 */
  async function resend(d: Draft, { afterRender, during }: { afterRender?: () => Promise<void>; during?: () => Promise<void> } = {}): Promise<Reply> {
    afterConsentRenderHook.run = afterRender ?? null;
    createTaskHook.during = during ?? null;
    try {
      return await callAs(d.host, async () => reply(await postSendConsent(req(), caseCtx(d))));
    } finally {
      afterConsentRenderHook.run = null;
      createTaskHook.during = null;
    }
  }

  /** 放棄案件。契約書已簽完，所以確認雙方已同意終止並寫原因；agreed 是 false 時不附確認。 */
  const abandon = (d: Draft, agreed = true): Promise<Reply> =>
    callAs(d.host, async () => reply(await postAbandon(req(agreed ? { reason: '雙方同意終止', contract_ended_by_agreement: true } : {}), caseCtx(d))));

  /** 把附件二送簽處理中的那一列當成 `minutes` 分鐘前開始的。 */
  async function startedAgo(d: Draft, minutes: number): Promise<void> {
    const consentId = await currentConsent(d);
    // 模擬時間經過是測試自己動的手，不算在進行中的送簽請求頭上（#1720 的自動檢查）
    const rows = await asAnotherRequest(() => inHost(d, `UPDATE org.outbox SET updated_at = clock_timestamp() - ($2::int * interval '1 minute') WHERE subject_id = $1 AND status = 'sending' RETURNING id`, [consentId, minutes]));
    expect(rows).toHaveLength(1);
  }

  /** 案件與目前的附件二現在的狀態、它有幾個簽署任務，與它每一次送簽在送出佇列的結果。 */
  async function stateOf(d: Draft): Promise<{ case: string; consent: string; tasks: number; outbox: string[] }> {
    const consent = await currentConsent(d);
    const [kase] = await inHost<{ state: string }>(d, 'SELECT state FROM org.cases WHERE id = $1', [d.caseId]);
    const [document] = await inHost<{ status: string }>(d, 'SELECT status FROM org.documents WHERE id = $1', [consent]);
    const tasks = await inHost(d, 'SELECT 1 FROM org.sign_tasks WHERE subject_id = $1', [consent]);
    const outbox = await inHost<{ status: string }>(d, `SELECT status FROM org.outbox WHERE subject_id = $1 AND action = 'create_sign_task' ORDER BY id`, [consent]);
    return { case: kase.state, consent: document.status, tasks: tasks.length, outbox: outbox.map((o) => o.status) };
  }
  /** 案件在簽署中的每一份附件二。 */
  const signingConsents = async (d: Draft): Promise<string[]> => (await inHost<{ id: string }>(d, `SELECT id FROM org.documents WHERE case_id = $1 AND status = 'signing' ORDER BY id`, [d.caseId])).map((r) => r.id);

  /** 案件詳情附件二那一列的操作。 */
  async function actions(d: Draft): Promise<CaseDetailDocumentAction> {
    const page = await callAs(d.host, () => loadCaseDetailNext(d.caseId));
    const action = page.kind === 'ok' ? page.detail.documentActions?.[REQUIREMENT_OF.sublease_consent] : undefined;
    if (!action) throw new Error(`讀不到附件二的操作：${page.kind}`);
    return action;
  }

  /**
   * #1673 之前的舊資料：兩個人同時重送，留下兩份附件二。較早的那一份在簽署中，案件目前的是較新的那一份。
   * 現在從畫面做不出來，所以較新的那一份直接寫進資料庫。它沒有簽署任務。
   * 沒給 sent 時用契約書已簽完、附件二重送過的案件。
   */
  async function twoSent(newer: 'signing' | 'declined', sent?: Draft): Promise<{ d: Draft; older: string; current: string }> {
    const d = sent ?? (await readyToResend());
    if (!sent) expect(await resend(d)).toMatchObject({ status: 200 });
    const older = await currentConsent(d);
    const current = newUlid();
    await inHost(
      d,
      `INSERT INTO org.documents (id, org_id, case_id, document_type, status, field_values, source_contract_id, derived_from, created_at, updated_at)
       SELECT $2, org_id, case_id, document_type, 'signing', field_values, source_contract_id, derived_from, now(), now() FROM org.documents WHERE id = $1`,
      [older, current],
    );
    if (newer === 'declined') await inHost(d, `UPDATE org.documents SET status = 'declined' WHERE id = $1`, [current]);
    await inHost(d, `UPDATE org.case_documents SET subject_id = $2 WHERE case_id = $1 AND requirement_key = $3`, [d.caseId, current, REQUIREMENT_OF.sublease_consent]);
    createTaskHook.created.length = 0;
    return { d, older, current };
  }

  return { readyToResend, resend, abandon, end, startedAgo, stateOf, currentConsent, signingConsents, actions, twoSent };
}

export type ConsentKit = ReturnType<typeof createConsentKit>;

export function useConsentKit(open: () => Promise<ConcurrentRouteDb>): { readonly d: AbandonKit; readonly db: ConcurrentRouteDb; readonly c: ConsentKit } {
  const s = useAbandonKit(open);
  return Object.defineProperty(s as typeof s & { c: ConsentKit }, 'c', { value: createConsentKit(() => s.d) });
}

export function describeConsentAbandon(label: string, open: () => Promise<ConcurrentRouteDb>): void {
  describe(label, () => {
    const s = useConsentKit(open);

    describe.each(UNSIGNED)('契約書已簽完，$name，單獨重送', ({ how }) => {
      it('服務商建立任務的期間放棄：擋下並說明附件二正在送簽，送簽成立；之後照舊要先撤回', async () => {
        const d = await s.c.readyToResend(how);
        let blocked!: Reply;
        const sent = await s.c.resend(d, { during: async () => void (blocked = await s.c.abandon(d)) });
        expect(blocked).toEqual(CONSENT_BLOCKED);
        expect(sent).toMatchObject({ status: 200 });
        expect(await s.c.stateOf(d)).toEqual(CONSENT_SENT);
        expect(createTaskHook.voided).toEqual([]);

        expect(await s.c.abandon(d)).toEqual(WITHDRAW_FIRST);
        expect(await s.c.end(d, await s.c.currentConsent(d), 'voided')).toMatchObject({ status: 200 });
        expect(await s.c.abandon(d)).toEqual(ABANDONED);
      });

      it('產生 PDF 之後、開始建立任務之前放棄：放棄成立，送簽不成立並說明，不呼叫服務商', async () => {
        const d = await s.c.readyToResend(how);
        const sent = await s.c.resend(d, { afterRender: async () => expect(await s.c.abandon(d)).toEqual(ABANDONED) });
        expect(sent).toEqual(CONSENT_REFUSED);
        expect(createTaskHook.created).toEqual([]);
        expect(await s.c.stateOf(d)).toEqual(consentAbandoned());
      });

      it('送簽中斷超過 10 分鐘後能放棄；那一次晚回來時不成立，服務商的任務撤回', async () => {
        const d = await s.c.readyToResend(how);
        const late = await s.c.resend(d, {
          during: async () => {
            await s.c.startedAgo(d, 9);
            expect(await s.c.abandon(d)).toEqual(CONSENT_BLOCKED);
            await s.c.startedAgo(d, 11);
            expect(await s.c.abandon(d)).toEqual(ABANDONED);
          },
        });
        expect(late).toEqual(CONSENT_REFUSED);
        expect(createTaskHook.created).toHaveLength(1);
        expect(createTaskHook.voided).toEqual(createTaskHook.created);
        expect(await s.c.stateOf(d)).toEqual(consentAbandoned(['failed']));
      });

      it('沒有送簽：放棄與重送的回應不變', async () => {
        const d = await s.c.readyToResend(how);
        expect(await s.c.abandon(d, false)).toMatchObject({ status: 409, body: { code: 'completed_contract_needs_agreement' } });
        expect(await s.c.resend(d)).toEqual({ status: 200, body: { data: { id: await s.c.currentConsent(d) } } });
        expect(await s.c.stateOf(d)).toEqual(CONSENT_SENT);

        const other = await s.c.readyToResend(how);
        expect(await s.c.abandon(other)).toEqual(ABANDONED);
        createTaskHook.created.length = 0;
        expect((await s.c.resend(other)).status).toBeGreaterThanOrEqual(400);
        expect(createTaskHook.created).toEqual([]);
      });
    });

    it('和契約書一起送出的附件二正在送簽，同事撤回契約書再放棄：擋下並說明；附件二因契約書已撤回而不成立，之後能放棄', async () => {
      const d = await s.d.build.master_lease();
      let blocked!: Reply;
      const sent = await s.d.send(d, {
        // 第一次建立任務是契約書，第二次是附件二
        during: async () => {
          createTaskHook.during = async () => {
            expect(await s.d.withdraw(d)).toMatchObject({ status: 200 });
            blocked = await s.d.abandon(d);
          };
        },
      });
      expect(blocked).toEqual(CONSENT_BLOCKED);
      expect(sent).toMatchObject({ status: 200, body: { data: { consent_failure_code: 'consent_source_changed' } } });
      expect(await s.c.stateOf(d)).toEqual({ case: 'draft', consent: 'draft', tasks: 0, outbox: ['failed'] });
      expect(await s.d.abandon(d)).toEqual(ABANDONED);
    });

    it('附件二在簽署中：不經應用程式直接改，資料庫也擋下；撤回之後放行', async () => {
      const d = await s.c.readyToResend();
      expect(await s.c.resend(d)).toMatchObject({ status: 200 });
      await expect(s.d.abandonInDatabase(d)).rejects.toMatchObject({ code: 'CS003' });
      expect(await s.c.end(d, await s.c.currentConsent(d), 'voided')).toMatchObject({ status: 200 });
      await s.d.abandonInDatabase(d);
      expect(await s.c.stateOf(d)).toMatchObject({ case: 'aborted', consent: 'voided' });
    });

    it('服務商拒絕建立任務之後：能放棄', async () => {
      const d = await s.c.readyToResend();
      expect(await s.c.resend(d, { during: () => Promise.reject(new Error('服務商拒絕')) })).toMatchObject({ status: 502 });
      expect(await s.c.abandon(d)).toEqual(ABANDONED);
      expect(await s.c.stateOf(d)).toEqual(consentAbandoned(['failed']));
    });

    it('別的案件的附件二正在送簽：不影響這個案件的放棄', async () => {
      const sending = await s.c.readyToResend();
      const other = await s.c.readyToResend();
      const sent = await s.c.resend(sending, { during: async () => expect(await s.c.abandon(other)).toEqual(ABANDONED) });
      expect(sent).toMatchObject({ status: 200 });
      expect(await s.c.stateOf(sending)).toEqual(CONSENT_SENT);
    });

    it('中斷的那一次晚回來時，第二次重送已經成立：第一次不成立並撤回，第二次的任務不受影響', async () => {
      const d = await s.c.readyToResend();
      const late = await s.c.resend(d, {
        during: async () => {
          await s.c.startedAgo(d, 11);
          expect(await s.c.resend(d)).toMatchObject({ status: 200 });
        },
      });
      expect(late).toMatchObject({ status: 409 });
      expect(createTaskHook.created).toHaveLength(2);
      expect(createTaskHook.voided).toEqual([createTaskHook.created[1]]);
      expect(await s.c.stateOf(d)).toEqual({ ...CONSENT_SENT, outbox: ['failed', 'done'] });
    });
  });
}
