import { NextRequest } from 'next/server';
import { describe, expect, it, vi } from 'vitest';
import { loadCaseDetailNext } from '@/lib/case-detail/server';
import { grantPropertyToPractice, seedPracticeOrg } from '@/lib/case-store/entry-test-kit';
import { newUlid } from '@/lib/pg/ulid';
import {
  ANY_TIME, NOT_FOUND, WANG, asOrg, asOwnerParty, asTenant, confirmAsTenant, day, futureNotice, ids, inA, json, moveIn, nid, noticeCount, ownerSql, rec, record, recorded, refused, req, routeDb,
  rowsOf, RUNNING_TERM, seed, seedManaged, snap, started, stateOf, submitInspection, setupNoticeRouteDb, type Json,
} from '@/lib/termination-notices/route-test-kit';
import { POST as createContract } from '../contracts/route';
import { GET as getInspections, POST as postCreateInspection } from './[id]/inspections/route';
import { POST as postDemandNotice } from './[id]/inspections/[inspectionId]/demand-notices/route';
import { POST as postDeemComplete } from './[id]/inspections/[inspectionId]/deem-complete/route';
import { POST as postCancelPeriods } from './[id]/ledger/cancel-periods/route';
import { POST as postMoveOut } from './[id]/move-out/route';
import { POST as postRelease } from './[id]/release/route';
import { GET as getCase } from './[id]/route';
import { POST as postSettlement } from './[id]/settlement/route';
import { GET as getNotices } from './[id]/termination-notices/route';
import { POST as postCorrection } from './[id]/termination-notices/[noticeId]/corrections/route';

// 終止通知和既有入口的接合（#1603 第二次盲審的必改 1 到 6、8，與「讀的時候看有效通知、寫的時候沒看」的整理）。
// 每一步都走真的 route；案件、契約與成員用 SQL 準備（共用的準備在 src/lib/termination-notices/route-test-kit.ts）。
// 日期都用相對今天的寫法：通知昨天送達，終止日在未來，測試不會隨日期過去而改變結果。

vi.mock('@/lib/db', async (importOriginal) => {
  const os = await import('node:os');
  const fsMod = await import('node:fs');
  const pathMod = await import('node:path');
  return { ...(await importOriginal<typeof import('@/lib/db')>()), DATA_DIR: fsMod.mkdtempSync(pathMod.join(os.tmpdir(), 'case-termination-notice-')) };
});
vi.mock('@/lib/current-request-context', async () => ({
  requestContext: (await import('@/lib/pg/route-test-kit')).stubRequestContext,
}));

setupNoticeRouteDb();

const moveOut = (caseId: string, body?: Json) => postMoveOut(req('POST', body), ids(caseId));
const MUTUAL = () => ({ endReason: 'mutual_termination', terminationDate: day(30), reason: '雙方談妥提早結束', agreedOn: day(-1) });
const caseOf = async (caseId: string) => (await json(await getCase(req('GET'), ids(caseId)))).data.case as Json;
const historyOf = (caseId: string) =>
  routeDb().asOwner(async (db) => (await db.query(`SELECT end_reason, to_char(period_end, 'YYYY-MM-DD') AS period_end, end_reason_text FROM registry.rental_unit_history WHERE case_id = $1`, [caseId])).rows as Json[]);
const reminders = async () => (await rowsOf<{ title: string; body: string }>(`SELECT title, body FROM org.notifications WHERE kind = 'master_lease.sublease_notice_due' ORDER BY created_at, id`)).map((r) => `${r.title}｜${r.body}`);
/** 退租點交：出租方送出，承租人確認。結束後身分是主辦組織的管理員。 */
async function moveOutInspected(caseId: string, lessee: string): Promise<Json> {
  const id = await submitInspection(caseId, 'move_out');
  const confirmed = await confirmAsTenant(caseId, id, lessee);
  expect(confirmed.status, await confirmed.clone().text()).toBe(200);
  asOrg();
  return (await json(confirmed)).data;
}
const settle = (caseId: string) => postSettlement(req('POST', { method: 'external', settledOn: day(0), note: '已結清' }), ids(caseId));

describe('必改 1：舊的「發起退租」只留租期到期與雙方同意提前終止', () => {
  it('單方提前終止（現有畫面送的欄位）：擋下並說明要登記終止通知，案件不動，也沒有通知', async () => {
    const { caseId } = await seed({ kind: 'master_lease', anyTime: 'not_allowed', term: RUNNING_TERM() });
    const res = await moveOut(caseId, { endReason: 'early_termination', terminationDate: day(1), reason: '屋主要收回', terminatedByLessor: true, knownOn: day(0) });
    const body = await refused(res, 422, 'termination_notice_required');
    expect(body.error).toContain('登記終止通知');
    expect(body.error).toMatch(/依據.*送達日.*證明/);
    expect(body.error).toContain('雙方同意提前終止');
    expect(await stateOf(caseId)).toBe('active');
    expect(await noticeCount(caseId)).toBe(0);
    expect(await started(caseId)).toEqual([]);
    // 擋下之後還登記得進去：不會像以前一樣先進退租中，通知反而記不了
    expect((await recorded(caseId, futureNotice())).case).toMatchObject({ state: 'move_out' });
  });

  it('沒有帶結束原因：擋下，請對方選是哪一種', async () => {
    const { caseId } = await seed({ term: RUNNING_TERM() });
    const body = await refused(await moveOut(caseId), 400, 'end_reason_required');
    expect(body.error).toMatch(/租期到期.*雙方同意提前終止/);
    expect(await stateOf(caseId)).toBe('active');
  });

  it('到期：離租期迄日還超過 30 天時擋下；30 天內、當天與已過期都能發起，事件記到期', async () => {
    const far = await seed({ term: [day(-200), day(31)] });
    const body = await refused(await moveOut(far.caseId, { endReason: 'expiry' }), 409, 'term_not_ending');
    expect(body.error).toContain(day(31));
    expect(await stateOf(far.caseId)).toBe('active');
    for (const end of [day(30), day(0), day(-5)]) {
      const near = await seed({ term: [day(-200), end] });
      expect((await moveOut(near.caseId, { endReason: 'expiry' })).status, end).toBe(200);
      expect(await started(near.caseId)).toEqual([{ endReason: 'expiry' }]);
    }
  });

  it('雙方同意提前終止：要填雙方同意的日期，事件與結案後都分得出是雙方同意', async () => {
    const { caseId, lessee } = await seed({ term: RUNNING_TERM() });
    await refused(await moveOut(caseId, { ...MUTUAL(), agreedOn: undefined }), 400, 'invalid_end_reason');
    await refused(await moveOut(caseId, { ...MUTUAL(), agreedOn: day(1) }), 400, 'agreed_on_in_future');
    await refused(await moveOut(caseId, { ...MUTUAL(), terminationDate: day(500) }), 400, 'out_of_term');
    expect((await moveOut(caseId, MUTUAL())).status).toBe(200);
    expect(await started(caseId)).toEqual([expect.objectContaining({ endReason: 'early_termination', terminationKind: 'mutual_agreement', terminationDate: day(30), agreedOn: day(-1), endReasonText: '雙方談妥提早結束' })]);
    await moveOutInspected(caseId, lessee);
    expect((await settle(caseId)).status).toBe(201);
    expect(await caseOf(caseId)).toMatchObject({ state: 'closed', endSource: 'early_termination', endBasis: 'mutual_agreement' });
  });

  it('兩個入口先後抵達：先登記通知，舊入口不能再改成別的結束原因；先走舊入口，通知就記不進去', async () => {
    // 先通知（還沒入住，案件留在生效中），再走舊入口
    const first = await seed({ term: RUNNING_TERM(), movedIn: false });
    await recorded(first.caseId, futureNotice());
    await refused(await moveOut(first.caseId, MUTUAL()), 409, 'termination_notice_exists');
    expect(await stateOf(first.caseId)).toBe('active');
    // 先走舊入口（雙方同意），再登記通知
    const second = await seed({ term: RUNNING_TERM() });
    expect((await moveOut(second.caseId, MUTUAL())).status).toBe(200);
    await refused(await record(second.caseId, futureNotice()), 409, 'wrong_state');
    expect(await noticeCount(second.caseId)).toBe(0);
  });

  it('已在退租中的舊案件不受影響：沒有通知、原因是舊的提前終止，照常點交、結算與結案', async () => {
    const { caseId, lessee } = await seed({ term: RUNNING_TERM() });
    // 新規則上線前就進退租中的案件：事件是舊的形狀
    await ownerSql(`UPDATE org.cases SET state = 'move_out' WHERE id = $1`, [caseId]);
    await ownerSql(
      `INSERT INTO org.case_events (id, org_id, case_id, type, from_state, to_state, payload, occurred_at) VALUES ($1, $2, $3, 'move_out_started', 'active', 'move_out', $4::jsonb, now())`,
      [newUlid(), routeDb().orgA, caseId, JSON.stringify({ endReason: 'early_termination', terminationDate: day(10), endReasonText: '舊的提前終止' })],
    );
    await moveOutInspected(caseId, lessee);
    expect(await stateOf(caseId)).toBe('settling');
    expect((await settle(caseId)).status).toBe(201);
    expect(await caseOf(caseId)).toMatchObject({ state: 'closed', endSource: 'early_termination', endBasis: null });
  });
});

describe('必改 2：共同的入口重查等待條件', () => {
  it('還沒起租、也還沒入住：手動發起退租被擋（聲明已入住也不行），入住點交照常，確認後只進退租中一次', async () => {
    const { caseId, lessee } = await seed({ term: [day(10), day(400)], movedIn: false });
    expect((await recorded(caseId, futureNotice())).case).toMatchObject({ state: null, hold: 'not_moved_in' });
    for (const body of [{ endReason: 'expiry' }, undefined, { movedInWithoutRecord: true }]) {
      const refusedBody = await refused(await moveOut(caseId, body), 409, 'not_moved_in');
      expect(refusedBody.error).toContain('入住點交');
    }
    expect(await stateOf(caseId)).toBe('active');
    const id = await submitInspection(caseId, 'move_in');
    expect((await confirmAsTenant(caseId, id, lessee)).status).toBe(200);
    asOrg();
    expect(await stateOf(caseId)).toBe('move_out');
    expect(await started(caseId)).toHaveLength(1);
    // 再送一次確認：點交已經確認過，被擋下，案件也不會再推進一次
    expect((await confirmAsTenant(caseId, id, lessee)).status).toBe(409);
    asOrg();
    expect(await started(caseId)).toHaveLength(1);
    expect(await stateOf(caseId)).toBe('move_out');
  });

  it('已起租、還沒入住：手動發起退租被擋，之後仍建得了入住點交', async () => {
    const { caseId } = await seed({ term: RUNNING_TERM(), movedIn: false });
    await recorded(caseId, futureNotice());
    await refused(await moveOut(caseId, { endReason: 'expiry' }), 409, 'not_moved_in');
    expect(await stateOf(caseId)).toBe('active');
    expect((await postCreateInspection(req('POST', { kind: 'move_in' }), ids(caseId))).status).toBe(201);
  });

  it('舊案件漏登入住點交：經手方聲明承租人已經入住，才進退租中，事件記下這是聲明', async () => {
    const { caseId } = await seed({ term: RUNNING_TERM(), movedIn: false });
    const { notice } = await recorded(caseId, futureNotice());
    expect((await moveOut(caseId, { movedInWithoutRecord: true })).status).toBe(200);
    expect(await started(caseId)).toEqual([expect.objectContaining({ terminationNoticeId: notice.id, terminationKind: 'notice', movedInDeclared: true })]);
  });

  it('終止日已經過了、沒有入住點交：租約已經終止，不必聲明也能進退租中', async () => {
    const { caseId } = await seed({ movedIn: false });
    await recorded(caseId, ANY_TIME);
    expect((await moveOut(caseId, { endReason: 'expiry' })).status).toBe(200);
    expect(await started(caseId)).toEqual([expect.objectContaining({ endReason: 'early_termination', terminationDate: '2026-02-28', terminationKind: 'notice' })]);
  });

  it('終止日早於起租日：手動發起退租被擋，說明這份租約不會起租', async () => {
    const { caseId } = await seed({ term: [day(100), day(500)], movedIn: false });
    expect((await recorded(caseId, futureNotice(40))).case).toMatchObject({ hold: 'before_term_start' });
    await refused(await moveOut(caseId, { movedInWithoutRecord: true }), 409, 'termination_before_term_start');
    expect(await stateOf(caseId)).toBe('active');
  });

  it('雙方同意提前終止不看入住：和之前相同，沒有入住點交也能發起（等待入住是終止通知的條件）', async () => {
    const { caseId } = await seed({ term: RUNNING_TERM(), movedIn: false });
    expect((await moveOut(caseId, MUTUAL())).status).toBe(200);
    const [event] = await started(caseId);
    expect(event).toMatchObject({ terminationKind: 'mutual_agreement' });
    expect(event).not.toHaveProperty('movedInDeclared');
  });
});

describe('必改 3：代管業者不能代辦點交時，屋主登記之後每一步都有人做得到', () => {
  const ownerInspection = async (caseId: string, kind: 'move_in' | 'move_out') => {
    asOwnerParty(WANG);
    return submitInspection(caseId, kind);
  };

  it('委託範圍只有修繕：屋主登記、屋主做入住與退租點交、承租人確認、業者記結算，案件結案；業者全程不能代辦點交', async () => {
    const { caseId, lessee } = await seedManaged(['repair']);
    // 業者的範圍不含點交：不能登記，也不能建點交
    expect(await snap(await postCreateInspection(req('POST', { kind: 'move_in' }), ids(caseId)))).toEqual(NOT_FOUND);
    asOwnerParty(WANG);
    const { notice } = await recorded(caseId, futureNotice());
    expect((await json(await getInspections(req('GET'), ids(caseId)))).meta).toEqual({ canWrite: true });

    const moveInId = await ownerInspection(caseId, 'move_in');
    expect((await confirmAsTenant(caseId, moveInId, lessee)).status).toBe(200);
    expect(await stateOf(caseId)).toBe('move_out');

    const moveOutId = await ownerInspection(caseId, 'move_out');
    // 業者仍然不能碰這份點交
    asOrg();
    expect(await snap(await postDemandNotice(req('POST', { noticedOn: day(0), deadlineOn: day(7), method: 'registered_letter', content: '請會同點交' }), rec(caseId, moveOutId)))).toEqual(NOT_FOUND);
    const confirmed = await confirmAsTenant(caseId, moveOutId, lessee);
    expect((await json(confirmed)).data).toMatchObject({ completed: true, caseAdvanced: true });
    expect(await stateOf(caseId)).toBe('settling');

    // 結算：委託還有效，由業者記
    asOrg();
    const settled = await settle(caseId);
    expect(settled.status, await settled.clone().text()).toBe(201);
    expect(await caseOf(caseId)).toMatchObject({ state: 'closed', endSource: 'early_termination', endBasis: notice.basis });
  });

  it('承租人不會同：屋主自己記催告，期限過了由屋主標記視為完成', async () => {
    const { caseId } = await seedManaged(['repair']);
    await ownerSql(`INSERT INTO org.inspection_records (id, org_id, case_id, kind, state, submitted_at, submitted_by_party_id, confirmed_at, created_by_party_id, inspected_on) VALUES ($1, $2, $3, 'move_in', 'confirmed', now(), $4, now(), $4, '2025-07-01')`, [newUlid(), routeDb().orgA, caseId, WANG]);
    asOwnerParty(WANG);
    expect((await recorded(caseId, futureNotice())).case).toMatchObject({ state: 'move_out' });
    const moveOutId = await submitInspection(caseId, 'move_out');
    const demanded = await postDemandNotice(req('POST', { noticedOn: day(0), deadlineOn: day(7), method: 'registered_letter', content: '請會同點交' }), rec(caseId, moveOutId));
    expect(demanded.status, await demanded.clone().text()).toBe(201);
    // 期限還沒到：擋下的原因是期限，不是權限
    await refused(await postDeemComplete(req('POST'), rec(caseId, moveOutId)), 409, 'deadline_not_passed');
  });

  it('委託已經失效：屋主一樣走得完，結算也由屋主記', async () => {
    const { caseId, mandateCaseId, lessee } = await seedManaged(['handover']);
    await ownerSql(`UPDATE org.cases SET state = 'terminated' WHERE id = $1`, [mandateCaseId]);
    asOwnerParty(WANG);
    await recorded(caseId, futureNotice());
    const moveInId = await submitInspection(caseId, 'move_in');
    expect((await confirmAsTenant(caseId, moveInId, lessee)).status).toBe(200);
    const moveOutId = await ownerInspection(caseId, 'move_out');
    expect((await confirmAsTenant(caseId, moveOutId, lessee)).status).toBe(200);
    expect(await stateOf(caseId)).toBe('settling');
    asOwnerParty(WANG);
    const settled = await settle(caseId);
    expect(settled.status, await settled.clone().text()).toBe(201);
    expect(await stateOf(caseId)).toBe('closed');
  });

  it('委託範圍含點交：點交由業者做，屋主不能自己建，業者的委託範圍沒有因此改變', async () => {
    const { caseId } = await seedManaged(['handover']);
    asOwnerParty(WANG);
    await refused(await postCreateInspection(req('POST', { kind: 'move_in' }), ids(caseId)), 409, 'handler_records');
    expect((await json(await getInspections(req('GET'), ids(caseId)))).meta).toEqual({ canWrite: false });
    asOrg();
    expect((await postCreateInspection(req('POST', { kind: 'move_in' }), ids(caseId))).status).toBe(201);
  });

  it('承租人與別的組織的人：不能用屋主的路徑建點交', async () => {
    const { caseId, lessee } = await seedManaged(['repair']);
    asOwnerParty(lessee);
    expect(await snap(await postCreateInspection(req('POST', { kind: 'move_in' }), ids(caseId)))).toEqual(NOT_FOUND);
    asOwnerParty(newUlid());
    expect(await snap(await postCreateInspection(req('POST', { kind: 'move_in' }), ids(caseId)))).toEqual(NOT_FOUND);
    // 承租人用個人身分登入，沒有組織脈絡：和以前一樣是 403
    asTenant(lessee);
    expect((await postCreateInspection(req('POST', { kind: 'move_in' }), ids(caseId))).status).toBe(403);
    expect(await rowsOf('SELECT id FROM org.inspection_records WHERE case_id = $1', [caseId])).toEqual([]);
  });
});

describe('必改 4：退租點交雙方確認之後不能再更正', () => {
  it('包租：退租點交已確認、還在等點交證明時，選項、更正與資料庫都擋下', async () => {
    const { caseId, lessee } = await seed({ kind: 'master_lease', term: RUNNING_TERM() });
    const { notice } = await recorded(caseId, futureNotice());
    const fix = { ...futureNotice(90), correctionReason: '終止日抄錯' };
    // 確認之前還能更正
    const before = await postCorrection(req('POST', fix), nid(caseId, notice.id));
    expect(before.status, await before.clone().text()).toBe(201);
    const current = (await json(before)).data.notice.id as string;
    await moveOutInspected(caseId, lessee);
    // 包租要等點交證明，案件還在退租中
    expect(await stateOf(caseId)).toBe('move_out');
    expect((await json(await getNotices(req('GET'), ids(caseId)))).data).toMatchObject({ canRecord: false, options: null });
    const body = await refused(await postCorrection(req('POST', { ...fix, terminationDate: day(120) }), nid(caseId, current)), 409, 'move_out_inspection_confirmed');
    expect(body.error).toContain('退租點交');
    // 繞過程式直接寫入也被資料庫擋下
    await expect(
      inA((tx) =>
        tx.query(
          `INSERT INTO org.termination_notices (id, org_id, case_id, corrects_notice_id, correction_reason, given_by, basis, cause, noticed_on, served_on, method, termination_date, reason, evidence_key, evidence_sha256, evidence_name, evidence_content_type, recorded_by_party_id)
           SELECT $1, n.org_id, n.case_id, n.id, '繞過', n.given_by, n.basis, n.cause, n.noticed_on, n.served_on, n.method, n.termination_date + 1, n.reason, n.evidence_key, n.evidence_sha256, n.evidence_name, n.evidence_content_type, n.recorded_by_party_id
             FROM org.termination_notices n WHERE n.id = $2`,
          [newUlid(), current],
        ),
      ),
    ).rejects.toThrow(/退租點交已經確認/);
    expect(await noticeCount(caseId)).toBe(2);
  });
});

describe('必改 5：取消應收期別的寫入要核對有效的通知', () => {
  it('更正終止日之後，用舊的終止日取消期別被擋下，三月的期別仍有效', async () => {
    const { caseId, lessee } = await seed();
    await inA(async (tx) => {
      for (const month of ['02', '03', '04']) {
        await tx.query(`INSERT INTO org.receivable_periods (id, org_id, case_id, period_key, period_start, period_end, due_date, amount) VALUES ($1, $2, $3, $4, $5, $6, $5, 20000)`, [
          newUlid(), routeDb().orgA, caseId, `2026-${month}`, `2026-${month}-01`, `2026-${month}-28`,
        ]);
      }
    });
    const { notice } = await recorded(caseId, ANY_TIME);
    const corrected = await postCorrection(req('POST', { ...ANY_TIME, terminationDate: '2026-03-31', correctionReason: '終止日抄錯' }), nid(caseId, notice.id));
    expect(corrected.status, await corrected.clone().text()).toBe(201);
    await moveOutInspected(caseId, lessee);
    expect(await stateOf(caseId)).toBe('settling');
    const periodStates = async () => Object.fromEntries((await rowsOf<{ period_key: string; state: string }>(`SELECT period_key, state FROM org.receivable_periods WHERE case_id = $1`, [caseId])).map((p) => [p.period_key, p.state]));
    const stale = await refused(await postCancelPeriods(req('POST', { terminationDate: '2026-02-28' }), ids(caseId)), 409, 'termination_date_mismatch');
    expect(stale).toMatchObject({ terminationDate: '2026-03-31' });
    expect(stale.error).toContain('2026-03-31');
    expect(await periodStates()).toEqual({ '2026-02': 'active', '2026-03': 'active', '2026-04': 'active' });
    const ok = await postCancelPeriods(req('POST', { terminationDate: '2026-03-31' }), ids(caseId));
    expect(ok.status, await ok.clone().text()).toBe(200);
    expect(await periodStates()).toEqual({ '2026-02': 'active', '2026-03': 'active', '2026-04': 'cancelled' });
  });
});

describe('必改 6：有終止通知的案件走別的結案入口，結束的來源與依據不會不見', () => {
  it('代管：委託失效後管理員「結束此案件」，案件與履歷都記提前終止與依據', async () => {
    const { caseId, mandateCaseId, lessee } = await seedManaged(['handover']);
    await moveIn(caseId, lessee);
    const notice = futureNotice();
    await recorded(caseId, notice);
    expect(await stateOf(caseId)).toBe('move_out');
    await ownerSql(`UPDATE org.cases SET state = 'terminated' WHERE id = $1`, [mandateCaseId]);
    const released = await postRelease(req('POST'), ids(caseId));
    expect(released.status, await released.clone().text()).toBe(200);
    expect(await caseOf(caseId)).toMatchObject({ state: 'closed', endSource: 'early_termination', endBasis: 'lessor_statutory' });
    expect(await historyOf(caseId)).toEqual([{ end_reason: 'early_termination', period_end: notice.terminationDate, end_reason_text: notice.reason }]);
  });

  it('包租：原租期過了之後屋主「結束此案件」，案件與履歷都記提前終止與依據', async () => {
    const kit = routeDb();
    const owner = newUlid();
    await kit.asOwner((db) => db.query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, 'owner@example.com', '屋主')`, [owner]));
    await seedPracticeOrg(kit, { orgId: kit.orgA });
    const granted = await grantPropertyToPractice(kit, { practiceOrgId: kit.orgA, kind: 'master_lease', submittedByPartyId: owner });
    asOrg();
    const created = await createContract(new NextRequest('http://localhost/api/contracts', { method: 'POST', body: JSON.stringify({ property_id: granted.propertyId, case_kind: 'master_lease', request_id: granted.requestId }) }));
    expect(created.status, await created.clone().text()).toBe(201);
    const { id: contractId, case_id: caseId } = (await json(created)).data;
    await ownerSql(`UPDATE org.cases SET state = 'active', term_start = $2, term_end = $3 WHERE id = $1`, [caseId, day(-200), day(400)]);
    await ownerSql(`UPDATE org.contracts SET status = 'completed', fields = fields || $2::jsonb WHERE id = $1`, [contractId, JSON.stringify({ templateVersion: 6, leaseTerms: { earlyTermination: 'allowed' } })]);
    const notice = futureNotice();
    await recorded(caseId, notice);
    // 沒有入住點交紀錄的包租：業者聲明已經交屋，才進退租中
    expect((await moveOut(caseId, { movedInWithoutRecord: true })).status).toBe(200);
    // 原租期過了
    await ownerSql(`UPDATE org.cases SET term_end = $2 WHERE id = $1`, [caseId, day(-1)]);
    asOwnerParty(owner);
    const released = await postRelease(req('POST'), ids(caseId));
    expect(released.status, await released.clone().text()).toBe(200);
    asOrg();
    expect(await caseOf(caseId)).toMatchObject({ state: 'closed', endSource: 'early_termination', endBasis: 'lessor_statutory' });
    expect(await historyOf(caseId)).toEqual([{ end_reason: 'early_termination', period_end: notice.terminationDate, end_reason_text: notice.reason }]);
  });
});

describe('必改 8：屋主提前終止包租，五日的通知期限從知悉日算，不等案件進退租中', () => {
  it('包租還沒有入住點交紀錄：登記當下就回期限並通知業者；之後進退租中不重複通知', async () => {
    const master = await seed({ kind: 'master_lease', term: RUNNING_TERM(), movedIn: false });
    const sub = await seed({ kind: 'sublease', term: RUNNING_TERM(), master: master.caseId });
    const data = await recorded(master.caseId, futureNotice());
    expect(data.case).toMatchObject({ state: null, hold: 'not_moved_in', subleaseNotice: { deadline: day(4), subleaseCaseIds: [sub.caseId], total: 1 } });
    const [reminder] = await reminders();
    expect(await reminders()).toHaveLength(1);
    for (const text of [day(4), '第 30 條第 1 項', '1 件轉租']) expect(reminder, text).toContain(text);
    // 通知不放原因文字：原因可能含個資
    expect(reminder).not.toContain('另有規劃');
    expect(await stateOf(sub.caseId)).toBe('active');
    // 之後才進退租中：期限沒有變，不再通知一次
    expect((await moveOut(master.caseId, { movedInWithoutRecord: true })).status).toBe(200);
    expect(await reminders()).toHaveLength(1);
    expect((await started(master.caseId))[0]).toMatchObject({ terminatedByLessor: true, knownOn: day(-1), subleaseNoticeDeadline: day(4) });
  });

  it('更正知悉日：改早或改晚都重新通知新的期限；更正成不是屋主終止：通知先前的期限不再適用', async () => {
    const master = await seed({ kind: 'master_lease', term: RUNNING_TERM(), movedIn: false });
    await seed({ kind: 'sublease', term: RUNNING_TERM(), master: master.caseId });
    const first = await recorded(master.caseId, futureNotice());
    const correct = async (id: string, fields: Json) => {
      const res = await postCorrection(req('POST', { ...futureNotice(), correctionReason: '抄錯', ...fields }), nid(master.caseId, id));
      expect(res.status, await res.clone().text()).toBe(201);
      return (await json(res)).data;
    };
    const earlier = await correct(first.notice.id, { noticedOn: day(-4), servedOn: day(-3) });
    expect(earlier.case.subleaseNotice).toMatchObject({ deadline: day(2) });
    const later = await correct(earlier.notice.id, { servedOn: day(0) });
    expect(later.case.subleaseNotice).toMatchObject({ deadline: day(5) });
    // 期限沒有變：不重複通知
    expect((await correct(later.notice.id, { servedOn: day(0), reason: '改寫原因' })).case.subleaseNotice).toMatchObject({ deadline: day(5) });
    expect(await reminders()).toHaveLength(3);
    // 更正成業者（承租人）自己終止：先前的期限不再適用
    const current = (await json(await getNotices(req('GET'), ids(master.caseId)))).data.notice.id as string;
    const byLessee = await correct(current, { basis: 'lessee_statutory', cause: 'uninhabitable', servedOn: day(0) });
    expect(byLessee.case.subleaseNotice).toBeNull();
    const all = await reminders();
    expect(all).toHaveLength(4);
    expect(all[3]).toContain('不再適用');
  });
});

describe('驗收第 5 項：租期先到期的過早提示也要完整', () => {
  it('最早的終止日晚於租期迄日：寫出最早的一天、不另外賠償，要更早結束走雙方同意，補償最多一個月租金', async () => {
    const { caseId } = await seed({ term: ['2025-07-01', '2026-01-31'] });
    const body = await refused(await record(caseId, { ...ANY_TIME, terminationDate: '2026-01-31' }), 422, 'term_ends_first');
    expect(body).toMatchObject({ earliestDate: '2026-02-28' });
    for (const text of ['2026-02-28', '2026-01-31', '不用另外賠償', '雙方同意', '補償最多一個月租金']) expect(body.error, text).toContain(text);
  });
});

describe('契約「得不先期通知」的情形沒有涵蓋：登記時明說', () => {
  it('選項帶這句說明並標出會碰到的依據；法定事由太早被擋下時，說明也寫出來', async () => {
    const { caseId } = await seed({ term: RUNNING_TERM() });
    const { options } = (await json(await getNotices(req('GET'), ids(caseId)))).data;
    expect(options.notCovered).toContain('得不先期通知');
    expect(Object.fromEntries(options.bases.map((b: Json) => [b.basis, b.noPriorNoticeExceptionNotCovered]))).toEqual({
      agreed_any_time: false, lessor_statutory: true, lessor_rebuild: false, lessee_statutory: true, lessee_death: false,
    });
    // 危害公共安全想當天終止：系統照滿 30 日擋下，並說明這種情形還沒有涵蓋
    const body = await refused(await record(caseId, { ...futureNotice(), cause: 'other', terminationDate: day(0) }), 422, 'before_earliest');
    expect(body.error).toContain('得不先期通知');
    expect(body.error).toContain('還沒有涵蓋');
    // 約定得任意終止沒有這個但書，不帶這句
    const anyTime = await refused(await record(caseId, { ...futureNotice(), basis: 'agreed_any_time', givenBy: 'lessee', cause: undefined, terminationDate: day(0) }), 422, 'before_earliest');
    expect(anyTime.error).not.toContain('得不先期通知');
  });
});

describe('必改 9：欠租月數用契約的月租', () => {
  it('兩個不足月的期別都沒收：用月租 31,000 算，沒有達二個月；案件沒有月租時標明算不出來', async () => {
    const short = async (monthlyRent: number | undefined) => {
      const { caseId } = await seed({ term: ['2026-07-16', '2026-08-16'], monthlyRent });
      await inA(async (tx) => {
        for (const [key, from, to] of [['2026-07', '2026-07-16', '2026-07-31'], ['2026-08', '2026-08-01', '2026-08-16']]) {
          await tx.query(`INSERT INTO org.receivable_periods (id, org_id, case_id, period_key, period_start, period_end, due_date, amount) VALUES ($1, $2, $3, $4, $5, $6, $5, 16000)`, [newUlid(), routeDb().orgA, caseId, key, from, to]);
        }
      });
      return (await json(await getNotices(req('GET'), ids(caseId)))).data.options.arrears as Json;
    };
    expect(await short(31000)).toMatchObject({ overdueAmount: 32000, monthlyRent: 31000, months: 1, reachesTwoMonthsAfterDeposit: false });
    expect(await short(undefined)).toMatchObject({ overdueAmount: 32000, monthlyRent: null, months: null, monthsAfterDeposit: null, reachesTwoMonthsAfterDeposit: null });
  });
});

describe('讀與寫用同一個判斷', () => {
  it('屋主在自己的組織是唯讀角色：登記會被拒，讀到的也是不能登記', async () => {
    const { caseId } = await seedManaged(['repair']);
    asOwnerParty(WANG, 'viewer');
    expect(await snap(await record(caseId, futureNotice()))).toEqual(NOT_FOUND);
    expect((await json(await getNotices(req('GET'), ids(caseId)))).data).toMatchObject({ canRecord: false, options: null });
  });

  it('續約案件還沒起租：下一步說的是等新租期開始，不是入住點交', async () => {
    const source = await seed({ state: 'closed' });
    const { caseId } = await seed({ movedIn: false, term: [day(30), day(400)] });
    await inA((tx) => tx.query(`INSERT INTO org.case_renewals (id, org_id, case_id, source_case_id) VALUES ($1, $2, $3, $4)`, [newUlid(), routeDb().orgA, caseId, source.caseId]));
    await recorded(caseId, futureNotice(90));
    const view = await loadCaseDetailNext(caseId, new Date());
    if (view.kind !== 'ok') throw new Error(view.kind);
    expect(view.detail.nextStep.headline).toContain('新租期開始');
    expect(view.detail.nextStep.headline).not.toContain('入住點交');
  });
});
