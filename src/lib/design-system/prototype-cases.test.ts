import { describe, expect, it } from 'vitest';
import type { Situations } from '@/components/reui/templates/PrototypeTemplate';
import { caseModel, SPINE_STEPS } from '@/lib/case-model';
import { SPINE_STEP_LABELS } from '@/lib/case-model/labels';
import { initialListState, queryOf, runQuery } from '@/components/reui/templates/list-table';
import { prototypeCaseDetail, prototypeListRow } from './prototype-case-detail';
import { CREATE_CASE_SITUATIONS } from './prototype-case-create';
import { CASES_PROTOTYPE_HREF, NEW_CASE_ID, PROTOTYPE_CASES, PROTOTYPE_SITUATIONS, caseTables, casesPrototype, longCases } from './prototype-cases';

// 案件列表的原型（#1222）：假資料也要符合系統的規則，使用者看到的才是真的會出現的情況。
describe('案件列表原型的假資料', () => {
  it('每一件的狀態都是那種案件真的有的狀態', () => {
    for (const row of PROTOTYPE_CASES) expect(caseModel.statesOf(row.kind), `${row.title} ${row.kind}`).toContain(row.state);
  });

  it('五種案件與每一種檢視都有資料，進行中的超過一頁', () => {
    expect(new Set(PROTOTYPE_CASES.map((row) => row.kind)).size).toBe(5);
    const [active, all, ended] = caseTables(PROTOTYPE_CASES);
    expect(active.rows.length).toBeGreaterThan(10);
    expect(ended.rows.length).toBeGreaterThan(0);
    expect(all.rows).toHaveLength(active.rows.length + ended.rows.length);
  });

  it('已簽完的文件份數不是負數；列表顯示的進度不超過總數，生效之後的案件進度已滿', () => {
    for (const row of PROTOTYPE_CASES) {
      const { progress, state, title } = prototypeListRow(row);
      expect(progress.done, title).toBeGreaterThanOrEqual(0);
      expect(progress.done, title).toBeLessThanOrEqual(progress.total);
      if (state !== 'draft' && state !== 'signing') expect(progress.done, title).toBe(progress.total);
      // 簽署中的案件至少還有一份文件在簽
      if (state === 'signing' && progress.total > 0) expect(progress.done, title).toBeLessThan(progress.total);
    }
  });
});

describe('案件列表與詳情用同一個來源（#1354）', () => {
  it('每一列的步驟與被擋住的前提取自詳情：列表寫的步驟和詳情推導的步驟相同', () => {
    for (const base of [...PROTOTYPE_CASES, ...longCases()]) {
      const row = prototypeListRow(base);
      const detail = prototypeCaseDetail(base.id)!;
      expect(row.step, base.id).toBe(detail.step);
      const blocked = detail.state === 'draft' || detail.state === 'signing' ? detail.prerequisites.filter((p) => !p.effective).map((p) => p.caseName) : [];
      expect(row.blockedBy, base.id).toEqual(blocked);
    }
  });

  it('列表原本手寫的三件和詳情不同的案件，列表現在顯示詳情的步驟', () => {
    const step = (id: string) => caseTables(PROTOTYPE_CASES.map(prototypeListRow))[1].rows.find((r) => r.id === id)!.values.step;
    for (const id of ['case-10', 'case-12', 'case-20']) expect(step(id), id).toBe(SPINE_STEP_LABELS[prototypeCaseDetail(id)!.step]);
  });
});

describe('案件列表原型的畫面資料', () => {
  it('被前提案件擋住時，步驟寫等哪一件生效', () => {
    const blocked = PROTOTYPE_CASES.find((row) => row.blockedBy.length > 0)!;
    expect(caseTables([blocked])[0].rows[0].values.step).toBe(`等${blocked.blockedBy[0]}生效`);
  });

  it('步驟欄照底層的步驟排序，被擋住的列和它的步驟排在一起（和正式的案件列表 CaseListNext 相同）', () => {
    const all = caseTables(PROTOTYPE_CASES.map(prototypeListRow))[1];
    const stepOf = new Map(PROTOTYPE_CASES.map(prototypeListRow).map((r) => [r.id, SPINE_STEPS.indexOf(r.step)]));
    for (const direction of ['asc', 'desc'] as const) {
      const sorted = runQuery(all, { ...queryOf(initialListState([all]), all), sort: { key: 'step', direction }, pageSize: 50 }).rows.map((r) => stepOf.get(r.id)!);
      const expected = [...sorted].sort((a, b) => (direction === 'asc' ? a - b : b - a));
      expect(sorted, direction).toEqual(expected);
    }
  });

  it('五種狀況各有自己的網址；不認得的值當成一般', () => {
    const current = (param: string) => { const s = casesPrototype(param, prototypeListRow).situations; return Array.isArray(s) ? s.find((g) => g.label === '切換要看的狀況')?.current : undefined; };
    for (const id of PROTOTYPE_SITUATIONS) expect(current(id)).toBe(id);
    expect(current('x')).toBe('normal');
    expect(casesPrototype('long', prototypeListRow).list?.tables?.[1].rows).toHaveLength(200);
    expect(casesPrototype('empty', prototypeListRow).list?.tables?.every((t) => t.rows.length === 0)).toBe(true);
    expect(casesPrototype('error', prototypeListRow).list?.status?.kind).toBe('error');
  });

  it('側欄的「案件」與每一列都留在原型裡，不連到正式的案件頁', () => {
    const view = casesPrototype(undefined, prototypeListRow);
    const selected = view.shell.menu.groups.flatMap((g) => g.items).find((item) => item.key === view.shell.selected);
    expect(selected?.href).toBe(CASES_PROTOTYPE_HREF);
    for (const row of view.list?.tables?.[1].rows ?? []) expect(row.href.startsWith(`${CASES_PROTOTYPE_HREF}/`)).toBe(true);
  });

  it('標示列另有一組「新增案件」對話框的狀況，和對話框原型的狀況一致；對話框沒打開時沒有選到任何一個', () => {
    // 第一組是「誰在看」（#1468），這一組用名稱找
    const group = (creating?: string) => (casesPrototype(undefined, prototypeListRow, creating).situations as readonly Situations[]).find((g) => g.label === '切換新增案件的狀況')!;
    const create = group();
    expect(create.label).toBe('切換新增案件的狀況');
    expect(create.options.map((o) => o.id)).toEqual([...CREATE_CASE_SITUATIONS]);
    expect(create.current).toBe('');
    expect(create.options[0].href).toBe(`${CASES_PROTOTYPE_HREF}/${NEW_CASE_ID}`);
    expect(create.options[2].href).toBe(`${CASES_PROTOTYPE_HREF}/${NEW_CASE_ID}?state=submitting`);
    expect(group('failed').current).toBe('failed');
    expect(group('x').current).toBe('normal');
  });
});
