import { describe, expect, it } from 'vitest';
import { BUILD_ORDER, BUILD_STEP_KEYS, caseBuildStep, orderCasesForCreation, resolveBuildOrder, type BuildStep } from './build-order';
import { CASES, type CaseRec } from './cases';

const cases: readonly CaseRec[] = CASES;

describe('建立順序', () => {
  it('每個步驟恰好出現一次，和步驟清單一一對應', () => {
    expect(BUILD_ORDER.map((s) => s.key)).toEqual([...BUILD_STEP_KEYS]);
    expect(new Set(BUILD_ORDER.map((s) => s.key)).size).toBe(BUILD_ORDER.length);
  });

  it('清單本身的順序已滿足依賴：每一步只依賴排在它前面的步驟', () => {
    const seen = new Set<string>();
    for (const step of BUILD_ORDER) {
      for (const need of step.needs) expect(seen.has(need), `${step.key} 依賴 ${need}，但它排在後面`).toBe(true);
      seen.add(step.key);
    }
  });

  it('resolveBuildOrder 的結果和清單順序一致，沒有環', () => {
    expect(resolveBuildOrder()).toEqual([...BUILD_STEP_KEYS]);
  });

  it('依賴有環時丟出例外', () => {
    const cyclic: BuildStep[] = [
      { key: 'accounts', needs: ['organizations'] },
      { key: 'organizations', needs: ['accounts'] },
    ];
    expect(() => resolveBuildOrder(cyclic)).toThrow(/有環/);
  });

  it('依賴指向不存在的步驟時丟出例外', () => {
    expect(() => resolveBuildOrder([{ key: 'accounts', needs: ['organizations'] }])).toThrow(/缺少步驟/);
  });

  const index = (key: (typeof BUILD_STEP_KEYS)[number]) => BUILD_STEP_KEYS.indexOf(key);

  it('資料之間的引用方向和步驟先後一致', () => {
    // 物件先核對才成立，租賃單位才建得出來
    expect(index('ownership_review')).toBeLessThan(index('rental_units'));
    // 動產掛在租賃單位上，持有關係要先有
    expect(index('rental_units')).toBeLessThan(index('movables'));
    expect(index('holdings')).toBeLessThan(index('movables'));
    // 經紀業者刊登的資格讀委託租賃案件
    expect(index('cases_upstream')).toBeLessThan(index('listings'));
    // 從詢問擬約的租賃案件在詢問之後
    expect(index('inquiries')).toBeLessThan(index('cases_downstream'));
    // 合約必須先寫內容，再改狀態（#461 確認第 9 點）
    expect(index('contracts_content')).toBeLessThan(index('contracts_state'));
    // 送簽才會自動下架
    expect(index('contracts_state')).toBeLessThan(index('listing_auto_delist'));
    // 帳務在點交之後
    expect(index('handovers')).toBeLessThan(index('ledger'));
  });

  it('案件資料的引用都落在較早的步驟或同一步驟內較早建立', () => {
    const order = orderCasesForCreation();
    const pos = new Map(order.map((code, i) => [code, i] as const));
    for (const c of cases) {
      for (const link of c.links) {
        const pre = cases.find((x) => x.code === link.prerequisite);
        expect(pre, `${c.code} 的前提 ${link.prerequisite} 不存在`).toBeDefined();
        if (pre && caseBuildStep(pre.kind) === caseBuildStep(c.kind)) {
          expect(pos.get(pre.code)!).toBeLessThan(pos.get(c.code)!);
        } else if (pre) {
          expect(index(caseBuildStep(pre.kind))).toBeLessThan(index(caseBuildStep(c.kind)));
        }
      }
    }
  });

  it('orderCasesForCreation 回傳全部案件各一次，前提案件排在被擋住的案件前', () => {
    const order = orderCasesForCreation();
    expect(order).toHaveLength(cases.length);
    expect(new Set(order).size).toBe(cases.length);
    expect(order.indexOf('M-05b')).toBeLessThan(order.indexOf('L-05b'));
    expect(order.indexOf('R-06b')).toBeLessThan(order.indexOf('L-05b'));
    expect(order.indexOf('P-05')).toBeLessThan(order.indexOf('S-05'));
    expect(order.indexOf('P-06')).toBeLessThan(order.indexOf('S-06a'));
  });

  it('案件前提關係有環時丟出例外', () => {
    const looped = [
      { ...cases[0]!, code: 'L-01', links: [{ kind: 'managed_under', prerequisite: 'L-02' }] },
      { ...cases[0]!, code: 'L-02', links: [{ kind: 'managed_under', prerequisite: 'L-01' }] },
    ] as unknown as CaseRec[];
    expect(() => orderCasesForCreation(looped)).toThrow(/有環/);
  });

  it('案件的前提在上游步驟時，被擋住的案件不在更早的步驟', () => {
    for (const c of cases) {
      for (const link of c.links) {
        const pre = cases.find((x) => x.code === link.prerequisite)!;
        expect(index(caseBuildStep(pre.kind))).toBeLessThanOrEqual(index(caseBuildStep(c.kind)));
      }
    }
  });
});
