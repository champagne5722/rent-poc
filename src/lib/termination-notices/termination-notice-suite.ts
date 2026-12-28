import { beforeEach, describe, expect, it, vi } from 'vitest';
import { listUnitCaseHistory } from '../case-history';
import { recordSettlement } from '../case-settlement';
import { lockCase } from '../case-store/case-lock';
import { termOverlapRefusalOf } from '../case-term-overlap';
import { addDays } from '../contracts/renewal-draft';
import { useSendKit, type Draft, type OverlappingSendDatabase } from '../contracts/overlapping-send-suite';
import { startMoveOut } from '../inspection-records/move-out';
import { newUlid } from '../pg/ulid';
import type { OrgTx } from '../pg/with-tx';
import { taipeiDateOf } from '../review-period';
import { effectiveNoticeOf, listNotices } from './read';
import { recordNotice, type NoticeRequest } from './record';
import { earliestTerminationDate } from './rules';

// 終止通知和案件佔著的期間、租賃單位履歷，以及同時登記（#1603，migration 0580）。只給測試用。
// PGlite 版是 termination-notice.test.ts，真實 PostgreSQL 版是 termination-notice.pg.test.ts。日期從今天（台北）推算。

const signal = () => Promise.withResolvers<void>();
const day = (offset: number) => addDays(taipeiDateOf(new Date()), offset);

export function describeTerminationNotice(label: string, open: () => Promise<OverlappingSendDatabase>, options: { concurrentConnections?: boolean } = {}): void {
  describe(label, () => {
    const s = useSendKit(open);
    const partyId = newUlid();
    beforeEach(async () => {
      vi.spyOn(console, 'error').mockImplementation(() => {});
      await s.db.owner(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, 'notice-recorder@example.com', '登記人') ON CONFLICT DO NOTHING`, [partyId]);
    });

    const as = <T,>(orgId: string, fn: (tx: OrgTx) => Promise<T>) => s.db.withTx({ kind: 'org', orgId, partyId }, fn);
    async function move(draft: Draft, type: string, from: string, to: string) {
      await as(draft.orgId, async (tx) => {
        await tx.query('UPDATE org.cases SET state = $2 WHERE id = $1', [draft.caseId, to]);
        await tx.query(`INSERT INTO org.case_events (id, org_id, case_id, type, from_state, to_state, payload, occurred_at) VALUES ($1, $2, $3, $4, $5, $6, '{}'::jsonb, now())`, [newUlid(), draft.orgId, draft.caseId, type, from, to]);
      });
    }
    /** 今天送達的法定事由通知，終止日是今天起 offset 天。 */
    const request = (draft: Draft, offset: number, correction: NoticeRequest['correction'] = null): NoticeRequest & { evidence: Parameters<typeof recordNotice>[1]['evidence'] } => ({
      caseId: draft.caseId,
      actorPartyId: partyId,
      path: 'host_org',
      correction,
      notice: { givenBy: 'lessor', basis: 'lessor_statutory', cause: 'other', noticedOn: day(0), servedOn: day(0), method: 'mail', terminationDate: day(offset), demandNoticedOn: null, demandDeadlineOn: null, reason: '法定事由' },
      evidence: correction ? null : { objectKey: `org/${draft.orgId}/termination-notice/${newUlid()}.pdf`, sha256: 'a'.repeat(64), fileName: '回執.pdf', contentType: 'application/pdf' },
    });
    /** 送簽並簽完，生效中的租約：今天前 100 天到今天後 265 天。 */
    async function activeLease(kind: 'lease' | 'sublease' = 'lease'): Promise<{ draft: Draft; unit: string }> {
      const units = await s.kit.newProperty([s.org]);
      const draft = await s.kit.newDraft(s.org, kind, units.whole, { start: day(-100), end: day(265) });
      await s.kit.send(draft).result;
      await move(draft, 'contract_completed', 'signing', 'active');
      return { draft, unit: units.whole };
    }
    /**
     * 記通知並發起退租。這裡的案件沒有入住點交紀錄，終止日也還沒過：
     * 直接發起會被擋下（not_moved_in），經手方聲明承租人已經入住才進退租中（租期 100 天前就開始了）。
     */
    async function terminated(draft: Draft, offset: number) {
      const written = await as(draft.orgId, (tx) => recordNotice(tx, request(draft, offset)));
      if (!written.ok) throw new Error(written.failure.reason);
      expect(await as(draft.orgId, (tx) => startMoveOut(tx, { caseId: draft.caseId, actorPartyId: partyId }))).toEqual({ ok: false, reason: 'not_moved_in' });
      expect(await as(draft.orgId, (tx) => startMoveOut(tx, { caseId: draft.caseId, actorPartyId: partyId, movedInWithoutRecord: true }))).toMatchObject({ ok: true });
      return written.notice;
    }
    /** 這件案件的退租點交已經雙方確認。點交的流程由點交的測試涵蓋，這裡直接寫結果。 */
    const confirmMoveOutInspection = (draft: Draft) =>
      // 資料表的擁有者也受組織隔離，所以同一句先設定組織
      s.db.owner(
        `WITH ctx AS (SELECT set_config('app.org_id', $2, true) AS org_id)
         INSERT INTO org.inspection_records (id, org_id, case_id, kind, state, submitted_at, submitted_by_party_id, confirmed_at, created_by_party_id, inspected_on)
         SELECT $1, ctx.org_id, $3, 'move_out', 'confirmed', now(), $4, now(), $4, current_date FROM ctx`,
        [newUlid(), draft.orgId, draft.caseId, partyId],
      );
    const terminatedOn = async (draft: Draft) => (await s.db.owner<{ d: string | null }>(`SELECT to_char(terminated_on, 'YYYY-MM-DD') AS d FROM registry.case_terms WHERE case_id = $1`, [draft.caseId]))[0].d;

    it('最早的終止日：資料表的計算欄位和程式的規則，兩年內每一天都相同', async () => {
      const cases = [['agreed_any_time', 'lessor'], ['agreed_any_time', 'lessee'], ['lessor_statutory', 'lessor'], ['lessor_rebuild', 'lessor'], ['lessee_statutory', 'lessee'], ['lessee_death', 'lessee_heir']] as const;
      // 直接用資料表上的那一條算式，不另寫一份
      const [{ expr }] = await s.db.owner<{ expr: string }>(
        `SELECT pg_get_expr(d.adbin, d.adrelid) AS expr FROM pg_attrdef d JOIN pg_attribute a ON a.attrelid = d.adrelid AND a.attnum = d.adnum
          WHERE d.adrelid = 'org.termination_notices'::regclass AND a.attname = 'earliest_termination_date'`,
        [],
      );
      for (const [basis, givenBy] of cases) {
        const rows = await s.db.owner<{ served: string; earliest: string }>(
          `SELECT to_char(served_on, 'YYYY-MM-DD') AS served, to_char(${expr}, 'YYYY-MM-DD') AS earliest
             FROM (SELECT $1::text AS basis, $2::text AS given_by, d::date AS served_on FROM generate_series('2027-01-01'::date, '2028-12-31'::date, interval '1 day') d) n`,
          [basis, givenBy],
        );
        expect(rows).toHaveLength(731);
        expect(rows.filter((r) => r.earliest !== earliestTerminationDate(basis, givenBy, r.served)), basis).toEqual([]);
      }
    });

    it('更正終止日：案件佔著的期間跟著改；延後到別的契約的期間時整筆不寫', async () => {
      const { draft, unit } = await activeLease();
      const first = await terminated(draft, 60);
      expect(await terminatedOn(draft)).toBe(day(60));
      const next = await s.kit.newDraft(s.org, 'lease', unit, { start: day(81), end: day(400) });
      await s.kit.send(next).result;

      const fixed = await as(draft.orgId, (tx) => recordNotice(tx, request(draft, 80, { noticeId: first.id, reason: '抄錯' })));
      expect(fixed).toMatchObject({ ok: true });
      expect(await terminatedOn(draft)).toBe(day(80));

      const second = (await as(draft.orgId, (tx) => effectiveNoticeOf(tx, draft.caseId)))!;
      const error = await as(draft.orgId, (tx) => recordNotice(tx, request(draft, 90, { noticeId: second.id, reason: '再改' }))).catch((e: unknown) => e);
      expect(termOverlapRefusalOf(error)?.extra.code).toBe('term_overlap');
      expect(await terminatedOn(draft)).toBe(day(80));
      expect(await as(draft.orgId, (tx) => listNotices(tx, draft.caseId))).toHaveLength(2);
    });

    it('更正只能指向已經存在的通知：指向自己、或同一句寫入兩筆互相更正，資料庫都擋下，有效的通知仍然只有一筆', async () => {
      const { draft } = await activeLease();
      const first = await terminated(draft, 60);
      const insert = (pairs: [string, string][]) =>
        as(draft.orgId, (tx) =>
          tx.query(
            `INSERT INTO org.termination_notices
               (id, org_id, case_id, corrects_notice_id, correction_reason, given_by, basis, cause, noticed_on, served_on, method, termination_date, reason,
                evidence_key, evidence_sha256, evidence_name, evidence_content_type, recorded_by_party_id)
             SELECT x.id, n.org_id, n.case_id, x.corrects, '抄錯', n.given_by, n.basis, n.cause, n.noticed_on, n.served_on, n.method, n.termination_date, n.reason,
                    n.evidence_key, n.evidence_sha256, n.evidence_name, n.evidence_content_type, n.recorded_by_party_id
               FROM org.termination_notices n, unnest($2::text[], $3::text[]) AS x(id, corrects) WHERE n.id = $1`,
            [first.id, pairs.map((p) => p[0]), pairs.map((p) => p[1])],
          ),
        );
      const [a, b] = [newUlid(), newUlid()];
      await expect(insert([[a, a]])).rejects.toThrow(/更正必須指向已經存在的通知/);
      await expect(insert([[a, b], [b, a]])).rejects.toThrow(/更正必須指向已經存在的通知/);
      expect((await as(draft.orgId, (tx) => effectiveNoticeOf(tx, draft.caseId)))?.id).toBe(first.id);
      expect(await as(draft.orgId, (tx) => listNotices(tx, draft.caseId))).toHaveLength(1);
    });

    it('結案寫進租賃單位履歷的是更正後的終止日', async () => {
      const { draft, unit } = await activeLease();
      const first = await terminated(draft, 60);
      await as(draft.orgId, (tx) => recordNotice(tx, request(draft, 45, { noticeId: first.id, reason: '抄錯' })));
      await move(draft, 'advanced_after_notice', 'move_out', 'settling');
      const closed = await as(draft.orgId, (tx) =>
        recordSettlement(tx, { caseId: draft.caseId, method: 'external', settledOn: day(0), note: '已結清', evidence: null, actorPartyId: partyId, path: 'host_org' }),
      );
      expect(closed.ok).toBe(true);
      expect(await as(draft.orgId, (tx) => listUnitCaseHistory(tx, unit))).toMatchObject([{ caseId: draft.caseId, periodEnd: day(45), endReason: 'early_termination', endReasonText: '法定事由' }]);
    });

    it.runIf(options.concurrentConnections)('兩個人同時登記：只有一筆成功，另一筆回已經有通知', async () => {
      const { draft } = await activeLease();
      const results = await Promise.all([60, 70].map((offset) => as(draft.orgId, (tx) => recordNotice(tx, request(draft, offset)))));
      expect(results.filter((r) => r.ok)).toHaveLength(1);
      expect(results.filter((r) => !r.ok)).toEqual([{ ok: false, failure: { reason: 'notice_exists' } }]);
      expect(await as(draft.orgId, (tx) => listNotices(tx, draft.caseId))).toHaveLength(1);
    });

    it.runIf(options.concurrentConnections)('登記通知和發起退租（到期）同時：發起退租等登記結束，結束原因用通知的', async () => {
      // 租賃自管案件本來就會鎖（和續約依序），所以用轉租案件
      const { draft } = await activeLease('sublease');
      const [recorded, release] = [signal(), signal()];
      const recording = as(draft.orgId, async (tx) => {
        expect(await recordNotice(tx, request(draft, 60))).toMatchObject({ ok: true });
        recorded.resolve();
        await release.promise;
      });
      await recorded.promise;
      const started = as(draft.orgId, (tx) => startMoveOut(tx, { caseId: draft.caseId, actorPartyId: partyId, endReason: { kind: 'expiry' }, movedInWithoutRecord: true }));
      // 登記還沒提交：發起退租在等這件案件的鎖
      expect(await Promise.race([started.then(() => 'done'), new Promise((resolve) => setTimeout(() => resolve('waiting'), 300))])).toBe('waiting');
      release.resolve();
      await recording;
      expect(await started).toMatchObject({ ok: true });
      const events = await as(draft.orgId, async (tx) => (await tx.query<{ payload: object }>(`SELECT payload FROM org.case_events WHERE case_id = $1 AND type = 'move_out_started'`, [draft.caseId])).rows);
      expect(events.map((e) => e.payload)).toEqual([expect.objectContaining({ endReason: 'early_termination', terminationKind: 'notice', terminationDate: day(60), movedInDeclared: true })]);
    });

    it('退租點交已經雙方確認：更正被擋下，程式與資料庫都擋', async () => {
      const { draft } = await activeLease();
      const first = await terminated(draft, 60);
      await confirmMoveOutInspection(draft);
      const correction = { noticeId: first.id, reason: '抄錯' };
      expect(await as(draft.orgId, (tx) => recordNotice(tx, request(draft, 70, correction)))).toEqual({ ok: false, failure: { reason: 'move_out_inspection_confirmed' } });
      // 繞過程式直接寫入
      await expect(
        as(draft.orgId, (tx) =>
          tx.query(
            `INSERT INTO org.termination_notices (id, org_id, case_id, corrects_notice_id, correction_reason, given_by, basis, cause, noticed_on, served_on, method, termination_date, reason, evidence_key, evidence_sha256, evidence_name, evidence_content_type, recorded_by_party_id)
             SELECT $1, n.org_id, n.case_id, n.id, '繞過', n.given_by, n.basis, n.cause, n.noticed_on, n.served_on, n.method, n.termination_date + 1, n.reason, n.evidence_key, n.evidence_sha256, n.evidence_name, n.evidence_content_type, n.recorded_by_party_id
               FROM org.termination_notices n WHERE n.id = $2`,
            [newUlid(), first.id],
          ),
        ),
      ).rejects.toThrow(/退租點交已經確認/);
      expect((await as(draft.orgId, (tx) => effectiveNoticeOf(tx, draft.caseId)))?.id).toBe(first.id);
    });

    it.runIf(options.concurrentConnections)('更正和退租點交的確認同時送出：更正等確認結束；確認先提交，更正就被擋下', async () => {
      const { draft } = await activeLease('sublease');
      const first = await terminated(draft, 60);
      const [locked, release] = [signal(), signal()];
      // 確認的交易先鎖住案件（applyConfirmation 的第一步），提交前把點交標成已確認
      const confirming = as(draft.orgId, async (tx) => {
        await lockCase(tx, draft.caseId);
        locked.resolve();
        await release.promise;
      });
      await locked.promise;
      const correcting = as(draft.orgId, (tx) => recordNotice(tx, request(draft, 70, { noticeId: first.id, reason: '抄錯' })));
      // 確認還沒提交：更正在等這件案件的鎖
      expect(await Promise.race([correcting.then(() => 'done'), new Promise((resolve) => setTimeout(() => resolve('waiting'), 300))])).toBe('waiting');
      await confirmMoveOutInspection(draft);
      release.resolve();
      await confirming;
      expect(await correcting).toEqual({ ok: false, failure: { reason: 'move_out_inspection_confirmed' } });
      expect(await as(draft.orgId, (tx) => listNotices(tx, draft.caseId))).toHaveLength(1);
    });

    it.runIf(options.concurrentConnections)('兩個人同時更正同一筆：只有一筆成功，有效的通知仍然只有一筆', async () => {
      const { draft } = await activeLease();
      const first = await terminated(draft, 60);
      const correction = { noticeId: first.id, reason: '抄錯' };
      const results = await Promise.all([50, 55].map((offset) => as(draft.orgId, (tx) => recordNotice(tx, request(draft, offset, correction)))));
      expect(results.filter((r) => r.ok)).toHaveLength(1);
      expect(results.filter((r) => !r.ok)).toEqual([{ ok: false, failure: { reason: 'notice_not_effective' } }]);
    });
  });
}
