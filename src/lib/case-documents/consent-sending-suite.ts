import { describe, expect, it } from 'vitest';
import { createTaskHook } from '@/app/api/contracts/create-task-hook-test-kit';
import { ABANDONED, WITHDRAW_FIRST, type Draft, type Reply } from '../contracts/abandon-sending-suite';
import type { ConcurrentRouteDb } from '../pg/concurrent-route-test-kit';
import { withTx } from '../pg/database';
import type { SignableDocument } from '../signing-module/provider';
import { afterConsentRenderHook } from '../sublease-consent/after-render-hook-test-kit';
import { useConsentKit } from './consent-abandon-suite';

// 附件二送簽的途中，契約書或附件二被同事動過（#1672、#1673）的測試本體。PGlite 版是 consent-sending.test.ts，真實 PostgreSQL 版是 consent-sending.pg.test.ts（另有兩個交易真的重疊的案例）。
// 都從使用者的入口（route 與案件詳情）走。測試檔要做的 vi.mock 和 consent-abandon-suite.ts 相同。

/** 附件二已經有人送出：沒有成立的那一位看到的說明。 */
export const ALREADY_SENT = { status: 409, body: { error: '附件二已經有人送出，請重新整理頁面', code: 'consent_already_sent' } };
/** 契約書已送出，附件二因為契約書被撤回而沒有送出。 */
export const SOURCE_CHANGED = { status: 200, body: { data: { consent_failure: expect.stringMatching(/契約書.*撤回.*附件二.*沒有送出/), consent_failure_code: 'consent_source_changed' } } };
const OLD_END = /^20\d\d-\d\d-\d\d$/;

type Printed = Pick<SignableDocument, 'pdf'>;

async function textOf({ pdf }: Printed): Promise<string> {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const doc = await pdfjs.getDocument({ data: new Uint8Array(pdf) }).promise;
  let text = '';
  for (let i = 1; i <= doc.numPages; i++) text += ((await (await doc.getPage(i)).getTextContent()).items as { str: string }[]).map((it) => it.str).join('');
  return text.replace(/\s/g, '');
}
const printedDate = (iso: string) => {
  const [y, m, d] = iso.split('-').map(Number);
  return `${y - 1911}年${m}月${d}日`;
};

export function useSendingKit(open: () => Promise<ConcurrentRouteDb>) {
  const s = useConsentKit(open);

  /** 系統存的附件二：來源合約、租期迄日與狀態。 */
  async function stored(d: Draft): Promise<{ source: string; end: string; status: string }> {
    const id = await s.c.currentConsent(d);
    const { rows } = await withTx({ kind: 'org', orgId: d.host.orgId, partyId: d.host.partyId }, (tx) =>
      tx.query<{ source: string; end: string; status: string }>(`SELECT source_contract_id AS source, field_values->'units'->0->>'endDate' AS end, status FROM org.documents WHERE id = $1`, [id]),
    );
    return rows[0];
  }

  /** 契約書與附件二一起送簽。beforeConsent 在契約書送出、附件二產生 PDF 之後執行，duringConsent 在服務商建立附件二任務的期間執行。 */
  async function sendBoth(d: Draft, { beforeConsent, duringConsent }: { beforeConsent?: () => Promise<void>; duringConsent?: (consent: Printed) => Promise<void> } = {}): Promise<Reply> {
    return s.d.send(d, {
      // 第一次建立任務是契約書，第二次是附件二
      during: async () => {
        afterConsentRenderHook.run = beforeConsent ?? null;
        createTaskHook.during = duringConsent ? (input) => duringConsent(input.document) : null;
      },
    });
  }

  /** 同事撤回契約書，複製成新草稿，把租期迄日改成 endDate。 */
  async function replaceContract(d: Draft, endDate: string): Promise<Draft> {
    expect(await s.d.withdraw(d)).toMatchObject({ status: 200 });
    const next = await s.d.copy(d);
    await s.d.save(next, { fields: { endDate } });
    return next;
  }

  return Object.assign(s, { stored, sendBoth, replaceContract });
}

export function describeConsentSending(label: string, open: () => Promise<ConcurrentRouteDb>): void {
  describe(label, () => {
    const s = useSendingKit(open);
    const NEW_END = '2031-08-09';

    describe('和契約書一起送簽，途中同事動了契約書（#1672）', () => {
      it('沒有人動：兩份都送出，PDF 印的租期、來源合約和系統存的相同', async () => {
        const d = await s.d.build.master_lease();
        let printed!: Printed;
        const sent = await s.sendBoth(d, { duringConsent: async (consent) => void (printed = consent) });
        expect(sent.status).toBe(200);
        expect(sent.body.data).not.toHaveProperty('consent_failure');
        const saved = await s.stored(d);
        expect(saved).toEqual({ source: d.contractId, end: expect.stringMatching(OLD_END), status: 'signing' });
        expect(await textOf(printed)).toContain(printedDate(saved.end));
      });

      it('建立附件二任務的期間撤回契約書：附件二不成立，任務撤回，送出的人看到原因', async () => {
        const d = await s.d.build.master_lease();
        const sent = await s.sendBoth(d, { duringConsent: async () => expect(await s.d.withdraw(d)).toMatchObject({ status: 200 }) });
        expect(sent).toMatchObject(SOURCE_CHANGED);
        expect(createTaskHook.created).toHaveLength(2);
        expect(createTaskHook.voided).toContain(createTaskHook.created[1]);
        expect(await s.c.stateOf(d)).toEqual({ case: 'draft', consent: 'draft', tasks: 0, outbox: ['failed'] });
      });

      it('產生附件二的 PDF 之後，同事撤回、改租期並送出新契約書：只有新的附件二成立，內容和新契約書相同', async () => {
        const d = await s.d.build.master_lease();
        let next!: Draft;
        let printed!: Printed;
        const sent = await s.sendBoth(d, {
          beforeConsent: async () => {
            next = await s.replaceContract(d, NEW_END);
            const replaced = await s.sendBoth(next, { duringConsent: async (consent) => void (printed = consent) });
            expect(replaced, JSON.stringify(replaced.body)).toMatchObject({ status: 200 });
            expect(replaced.body.data).not.toHaveProperty('consent_failure');
          },
        });
        expect(sent).toMatchObject(SOURCE_CHANGED);
        // 舊契約書、新契約書與新的附件二。過期的附件二沒有請服務商建立任務
        expect(createTaskHook.created).toHaveLength(3);
        expect(await s.stored(d)).toEqual({ source: next.contractId, end: NEW_END, status: 'signing' });
        expect(await textOf(printed)).toContain(printedDate(NEW_END));
        expect(await s.c.signingConsents(d)).toHaveLength(1);
      });

      it('建立附件二任務的期間，同事改租期再送新契約書：先擋下，過期的附件二不成立；之後重新送簽，內容和新契約書相同', async () => {
        const d = await s.d.build.master_lease();
        let next!: Draft;
        let blocked!: Reply;
        const sent = await s.sendBoth(d, {
          duringConsent: async () => {
            next = await s.replaceContract(d, NEW_END);
            blocked = await s.d.send(next);
          },
        });
        expect(blocked).toMatchObject({ status: 409, body: { code: 'consent_not_sendable', error: '附件二正在送簽，請稍後重新整理再試' } });
        expect(sent).toMatchObject(SOURCE_CHANGED);
        expect(await s.d.stateOf(next)).toMatchObject({ contract: 'draft', tasks: 0 });
        expect(await s.c.signingConsents(d)).toEqual([]);

        let printed!: Printed;
        expect(await s.sendBoth(next, { duringConsent: async (consent) => void (printed = consent) })).toMatchObject({ status: 200 });
        expect(await s.stored(d)).toEqual({ source: next.contractId, end: NEW_END, status: 'signing' });
        expect(await textOf(printed)).toContain(printedDate(NEW_END));
      });

      it('中斷超過 10 分鐘的附件二晚回來時，新契約書與新的附件二已送出：舊的不成立並撤回，新的不受影響', async () => {
        const d = await s.d.build.master_lease();
        let next!: Draft;
        const sent = await s.sendBoth(d, {
          duringConsent: async () => {
            await s.c.startedAgo(d, 11);
            next = await s.replaceContract(d, NEW_END);
            expect(await s.d.send(next)).toMatchObject({ status: 200 });
          },
        });
        expect(sent).toMatchObject(SOURCE_CHANGED);
        expect(await s.stored(d)).toEqual({ source: next.contractId, end: NEW_END, status: 'signing' });
        expect(await s.c.signingConsents(d)).toHaveLength(1);
        // 舊的附件二最後才建立完成，也只有它撤回（撤回契約書另外算）
        expect(createTaskHook.voided).toContain(createTaskHook.created.at(-1));
      });

      it('契約書送出後、附件二送簽之前，同事撤回契約書並放棄案件：說明案件已放棄，不叫人重送', async () => {
        const d = await s.d.build.master_lease();
        const sent = await s.sendBoth(d, {
          beforeConsent: async () => {
            expect(await s.d.withdraw(d)).toMatchObject({ status: 200 });
            expect(await s.d.abandon(d)).toEqual(ABANDONED);
          },
        });
        expect(sent).toMatchObject({ status: 200, body: { data: { consent_failure: expect.stringMatching(/案件.*放棄/), consent_failure_code: 'case_abandoned' } } });
        expect((sent.body.data as { consent_failure: string }).consent_failure).not.toMatch(/重送|重新送簽/);
        expect(createTaskHook.created).toHaveLength(1);
      });

      it('服務商拒絕建立附件二的任務：說明不變，請人到案件頁重送', async () => {
        const d = await s.d.build.master_lease();
        const sent = await s.sendBoth(d, { duringConsent: () => Promise.reject(new Error('服務商拒絕')) });
        expect(sent).toMatchObject({ status: 200, body: { data: { consent_failure: '包租契約書已送出，附件二（轉租同意確認書）沒有送出。請到案件頁重送附件二', consent_failure_code: 'consent_unsent' } } });
        expect(await s.c.resend(d)).toMatchObject({ status: 200 });
      });

      it('契約書送出後、附件二送簽之前，同事已在案件頁重送附件二：只成立一份，說明已經有人送出', async () => {
        const d = await s.d.build.master_lease();
        const sent = await s.sendBoth(d, { beforeConsent: async () => expect(await s.c.resend(d)).toMatchObject({ status: 200 }) });
        expect(sent).toMatchObject({ status: 200, body: { data: { consent_failure: '包租契約書已送出。附件二（轉租同意確認書）已經由其他人送出，請到案件頁確認', consent_failure_code: 'consent_already_sent' } } });
        expect(createTaskHook.created).toHaveLength(2);
        expect(await s.c.signingConsents(d)).toHaveLength(1);
      });
    });

    describe('兩個人同時重送附件二（#1673）', () => {
      it.each([
        { name: '第一個人的任務正在建立', at: 'during' as const },
        { name: '第一個人剛產生 PDF', at: 'afterRender' as const },
      ])('$name，第二個人重送：只成立一份，另一位看到已經有人送出', async ({ at }) => {
        const d = await s.c.readyToResend();
        let second!: Reply;
        const first = await s.c.resend(d, { [at]: async () => void (second = await s.c.resend(d)) });
        const [won, lost] = at === 'during' ? [first, second] : [second, first];
        expect(won).toMatchObject({ status: 200 });
        expect(lost).toEqual(ALREADY_SENT);
        expect(createTaskHook.created).toHaveLength(1);
        expect(await s.c.signingConsents(d)).toEqual([await s.c.currentConsent(d)]);
      });

      it('頁面沒有重新整理，附件二已在簽署中：說明已經有人送出；撤回之後能重送', async () => {
        const d = await s.c.readyToResend();
        expect(await s.c.resend(d)).toMatchObject({ status: 200 });
        expect(await s.c.resend(d)).toEqual(ALREADY_SENT);
        expect(await s.c.end(d, await s.c.currentConsent(d), 'voided')).toMatchObject({ status: 200 });
        expect(await s.c.resend(d)).toMatchObject({ status: 200 });
      });
    });

    describe('已經有兩份附件二的舊資料（#1673）', () => {
      it('目前的那一份被拒簽，較早的還在簽署中：不能重送，那一列能撤回較早的；撤回之後能重送', async () => {
        const { d, older } = await s.c.twoSent('declined');
        const blocked = { status: 409, body: { error: '上一份附件二還在簽署中，請先撤回', code: 'consent_not_sendable' } };
        expect(await s.c.resend(d)).toEqual(blocked);
        const before = await s.c.actions(d);
        expect(before.send).toMatchObject({ enabled: false, disabledReason: '上一份附件二還在簽署中，請先撤回' });
        expect(before.withdraw).toMatchObject({ label: '撤回較早的附件二', documentId: older, documentName: '附件二 轉租同意確認書（較早送出的那一份）', notified: [{ role: '出租人', signed: false }] });

        expect(await s.c.abandon(d)).toEqual(WITHDRAW_FIRST);
        expect(await s.c.end(d, before.withdraw!.documentId, 'voided')).toMatchObject({ status: 200 });
        const after = await s.c.actions(d);
        expect(after.withdraw).toBeNull();
        expect(after.send).toMatchObject({ enabled: true });
        expect(await s.c.resend(d)).toMatchObject({ status: 200 });
      });

      it('兩份都在簽署中：那一列先撤回較早的，再撤回目前的，之後能放棄', async () => {
        const { d, older, current } = await s.c.twoSent('signing');
        expect((await s.c.actions(d)).withdraw).toMatchObject({ label: '撤回較早的附件二', documentId: older });
        expect(await s.c.end(d, older, 'voided')).toMatchObject({ status: 200 });
        expect((await s.c.actions(d)).withdraw).toMatchObject({ label: '撤回', documentId: current, documentName: '附件二 轉租同意確認書' });
        expect(await s.c.end(d, current, 'voided')).toMatchObject({ status: 200 });
        expect(await s.c.abandon(d)).toEqual(ABANDONED);
      });

      it('目前的那一份被拒簽，契約書也撤回，案件回到草稿：較早的那一份仍能撤回，撤回之後新的契約書能送簽', async () => {
        const sent = await s.d.build.master_lease();
        expect(await s.d.send(sent)).toMatchObject({ status: 200 });
        const { d, older } = await s.c.twoSent('declined', sent);
        expect(await s.d.withdraw(d)).toMatchObject({ status: 200 });
        const next = await s.d.copy(d);
        expect(await s.d.stateOf(next)).toMatchObject({ case: 'draft' });
        expect(await s.d.send(next)).toMatchObject({ status: 409 });

        expect((await s.c.actions(d)).withdraw).toMatchObject({ label: '撤回較早的附件二', documentId: older });
        expect(await s.c.end(d, older, 'voided')).toMatchObject({ status: 200 });
        expect(await s.d.send(next)).toMatchObject({ status: 200 });
        expect(await s.c.signingConsents(d)).toHaveLength(1);
      });
    });
  });
}
