import { describe, expect, it, vi } from 'vitest';
import {
  WANG, asOrg, asOwnerParty, confirmAsTenant, day, futureNotice, ids, json, rec, recorded, refused, req, rowsOf, seed, seedManaged, stateOf, submitInspection,
  setupNoticeRouteDb, type Json,
} from '@/lib/termination-notices/route-test-kit';
import { POST as postExternalCompletion } from './[id]/inspections/[inspectionId]/external-completion/route';
import { POST as postMoveOut } from './[id]/move-out/route';
import { GET as getCase } from './[id]/route';
import { POST as postSettlement } from './[id]/settlement/route';
import { GET as getNotices } from './[id]/termination-notices/route';

// 經手方式 × 案件階段：每一格都有走得通的下一步（#1603 第二次盲審的整理項）。
//
// 經手方式：自管、代管（業者代辦點交）、代管（業者不能代辦點交，屋主自己做）、包租、轉租。
// 階段：未起租、已起租未入住、已入住、退租中、點交已確認、結算中。
// 每一步都打真的 route，身分是那一步真的有權限的人；階段之間不改資料庫。資料庫只用來準備起點（一件已簽完、生效中的案件，
// 起租日在未來或過去：日期沒辦法用入口改）與讀出現在的狀態。
// 三條路各走一次，合起來每一格都走過：
//   甲 從「未起租」：入住點交 →（已入住）登記終止通知 →（退租中）退租點交 →（點交已確認）→（結算中）結算 → 結案
//   乙 從「已起租未入住」：登記終止通知（留在生效中）→ 入住點交 →（退租中）… → 結案
//   丙 「已入住」走舊的發起退租：雙方同意提前終止 →（退租中）… → 結案
//   丁 「未起租」而雙方同意不租了：雙方同意提前終止（終止日是起租日那一天）→（退租中）… → 結案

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

interface Mode {
  name: string;
  /** 建一件生效中、還沒有入住點交的案件。 */
  setup: (term: [string, string]) => Promise<{ caseId: string; lessee: string }>;
  /** 出租方的事（登記通知、點交、發起退租）由誰做：主辦組織，或代管案件的屋主。 */
  lessorSide: 'host' | 'owner';
  /** 退租點交確認之後，要不要等點交證明才進結算中。 */
  awaitsCertificate: boolean;
}

const MODES: Mode[] = [
  { name: '自管', setup: (term) => seed({ kind: 'lease', term, movedIn: false }), lessorSide: 'host', awaitsCertificate: false },
  { name: '代管（業者代辦點交）', setup: (term) => seedManaged(['handover'], term), lessorSide: 'host', awaitsCertificate: true },
  { name: '代管（業者不能代辦點交，屋主自己做）', setup: (term) => seedManaged(['repair'], term), lessorSide: 'owner', awaitsCertificate: false },
  { name: '包租', setup: (term) => seed({ kind: 'master_lease', term, movedIn: false }), lessorSide: 'host', awaitsCertificate: true },
  { name: '轉租', setup: (term) => seed({ kind: 'sublease', term, movedIn: false }), lessorSide: 'host', awaitsCertificate: true },
];

const NOT_STARTED: [string, string] = [day(10), day(400)];
const STARTED: [string, string] = [day(-200), day(400)];

/** 案件現在在哪一個階段。只讀。 */
async function stageOf(caseId: string, termStart: string): Promise<string> {
  const state = await stateOf(caseId);
  const inspections = await rowsOf<{ kind: string; state: string }>(`SELECT kind, state FROM org.inspection_records WHERE case_id = $1 AND state <> 'withdrawn'`, [caseId]);
  const has = (kind: string, ...states: string[]) => inspections.some((r) => r.kind === kind && states.includes(r.state));
  if (state === 'active') return has('move_in', 'confirmed') ? '已入住' : termStart > day(0) ? '未起租' : '已起租未入住';
  if (state === 'move_out') return has('move_out', 'confirmed', 'deemed_completed') ? '點交已確認' : '退租中';
  if (state === 'settling') return '結算中';
  return state;
}

describe.each(MODES)('$name', (mode) => {
  const asLessorSide = () => (mode.lessorSide === 'owner' ? asOwnerParty(WANG) : asOrg());

  /** 入住點交：出租方建立並送出，承租人確認。 */
  async function moveInStep(caseId: string, lessee: string): Promise<void> {
    asLessorSide();
    const id = await submitInspection(caseId, 'move_in');
    const confirmed = await confirmAsTenant(caseId, id, lessee);
    expect(confirmed.status, await confirmed.clone().text()).toBe(200);
  }

  /** 從「退租中」走到結案，回每一步之後的階段。 */
  async function finishFromMoveOut(caseId: string, lessee: string, termStart: string): Promise<string[]> {
    const stages: string[] = [];
    // 退租中 → 下一步：出租方送出退租點交，承租人確認
    asLessorSide();
    const moveOutId = await submitInspection(caseId, 'move_out');
    const confirmed = await confirmAsTenant(caseId, moveOutId, lessee);
    expect(confirmed.status, await confirmed.clone().text()).toBe(200);
    asOrg();
    if (mode.awaitsCertificate) {
      // 點交已確認、等點交證明 → 下一步：業者記錄點交證明已在系統外完成（線上簽完是同一個結果）
      stages.push(await stageOf(caseId, termStart));
      const external = await postExternalCompletion(req('POST', { completedOn: day(0), note: '專任管理人員已在紙本簽章' }), rec(caseId, moveOutId));
      expect(external.status, await external.clone().text()).toBe(201);
    } else {
      // 自己點交的不等點交證明：確認的同一個交易就進結算中
      expect((await json(confirmed)).data).toMatchObject({ completed: true, caseAdvanced: true });
      stages.push('點交已確認');
    }
    stages.push(await stageOf(caseId, termStart));
    // 結算中 → 下一步：主辦組織記結算並結案
    const settled = await postSettlement(req('POST', { method: 'external', settledOn: day(0), note: '已結清' }), ids(caseId));
    expect(settled.status, await settled.clone().text()).toBe(201);
    stages.push(await stageOf(caseId, termStart));
    return stages;
  }

  const closedCase = async (caseId: string) => (await json(await getCase(req('GET'), ids(caseId)))).data.case as Json;

  it('甲：未起租 → 入住點交 → 已入住 → 登記終止通知 → 退租中 → 點交已確認 → 結算中 → 結案', async () => {
    const { caseId, lessee } = await mode.setup(NOT_STARTED);
    expect(await stageOf(caseId, NOT_STARTED[0])).toBe('未起租');
    // 未起租 → 下一步：入住點交
    await moveInStep(caseId, lessee);
    expect(await stageOf(caseId, NOT_STARTED[0])).toBe('已入住');
    // 已入住 → 下一步：登記終止通知，送達後同一個交易進退租中
    asLessorSide();
    const { notice, case: after } = await recorded(caseId, futureNotice());
    expect(after).toMatchObject({ state: 'move_out', hold: null });
    expect(await stageOf(caseId, NOT_STARTED[0])).toBe('退租中');
    expect(await finishFromMoveOut(caseId, lessee, NOT_STARTED[0])).toEqual(['點交已確認', '結算中', 'closed']);
    expect(await closedCase(caseId)).toMatchObject({ state: 'closed', endSource: 'early_termination', endBasis: notice.basis });
  });

  it('乙：已起租未入住 → 登記終止通知（留在生效中）→ 入住點交 → 退租中 → 點交已確認 → 結算中 → 結案', async () => {
    const { caseId, lessee } = await mode.setup(STARTED);
    expect(await stageOf(caseId, STARTED[0])).toBe('已起租未入住');
    // 已起租未入住 → 下一步之一：登記終止通知。通知記得進去，案件留在生效中
    asLessorSide();
    const { case: held } = await recorded(caseId, futureNotice());
    expect(held).toMatchObject({ state: null, hold: 'not_moved_in' });
    expect((await json(await getNotices(req('GET'), ids(caseId)))).data).toMatchObject({ canRecord: true, hold: 'not_moved_in' });
    // 不能跳過入住點交直接發起退租
    await refused(await postMoveOut(req('POST', { endReason: 'expiry' }), ids(caseId)), 409, 'not_moved_in');
    expect(await stageOf(caseId, STARTED[0])).toBe('已起租未入住');
    // 下一步：入住點交。承租人確認的同一個交易，案件進退租中
    await moveInStep(caseId, lessee);
    expect(await stageOf(caseId, STARTED[0])).toBe('退租中');
    expect(await finishFromMoveOut(caseId, lessee, STARTED[0])).toEqual(['點交已確認', '結算中', 'closed']);
  });

  it('丙：已入住 → 舊的發起退租（雙方同意提前終止）→ 退租中 → 點交已確認 → 結算中 → 結案', async () => {
    const { caseId, lessee } = await mode.setup(STARTED);
    await moveInStep(caseId, lessee);
    expect(await stageOf(caseId, STARTED[0])).toBe('已入住');
    asLessorSide();
    const started = await postMoveOut(req('POST', { endReason: 'mutual_termination', terminationDate: day(30), reason: '雙方談妥', agreedOn: day(0) }), ids(caseId));
    expect(started.status, await started.clone().text()).toBe(200);
    expect(await stageOf(caseId, STARTED[0])).toBe('退租中');
    expect(await finishFromMoveOut(caseId, lessee, STARTED[0])).toEqual(['點交已確認', '結算中', 'closed']);
    expect(await closedCase(caseId)).toMatchObject({ state: 'closed', endSource: 'early_termination', endBasis: 'mutual_agreement' });
  });

  it('丁：未起租 → 雙方同意提前終止（終止日是起租日）→ 退租中 → 點交已確認 → 結算中 → 結案', async () => {
    const { caseId, lessee } = await mode.setup(NOT_STARTED);
    expect(await stageOf(caseId, NOT_STARTED[0])).toBe('未起租');
    asLessorSide();
    // 起租日之前的終止日不收（起租前的解除由 #1554 做），所以用起租日那一天
    await refused(await postMoveOut(req('POST', { endReason: 'mutual_termination', terminationDate: day(5), reason: '雙方談妥不租了', agreedOn: day(0) }), ids(caseId)), 400, 'out_of_term');
    const started = await postMoveOut(req('POST', { endReason: 'mutual_termination', terminationDate: NOT_STARTED[0], reason: '雙方談妥不租了', agreedOn: day(0) }), ids(caseId));
    expect(started.status, await started.clone().text()).toBe(200);
    expect(await stageOf(caseId, NOT_STARTED[0])).toBe('退租中');
    expect(await finishFromMoveOut(caseId, lessee, NOT_STARTED[0])).toEqual(['點交已確認', '結算中', 'closed']);
  });
});
