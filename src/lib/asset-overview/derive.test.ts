import { describe, expect, it } from 'vitest';
import { buildLiveAssetRows } from '../asset-list/live-rows';
import { ADDRESS, fixtureInput, fixtureRows, propertyRowOf } from '../asset-list/test-fixtures';
import { deriveAssetOverview } from './derive';

// 資產總覽的清冊（#889）。件數規則：總數＝各分類小計加總；未成立的登錄申請、不再使用的動產、服務類不計入。
// 輸入是 lib/asset-list/test-fixtures.ts 的虛構事實經 buildLiveAssetRows 產生的列（#1242）。
// 期望值由事實手算：不動產 4 筆成立加 1 筆登錄申請；動產使用中的實體 4 筆、不再使用 2 筆、服務 2 筆。

const overview = () => deriveAssetOverview(fixtureRows(), () => null);
const section = (category: 'property' | 'movable') => overview().sections.find((s) => s.category === category)!;

describe('件數', () => {
  it('不動產 4、動產 4，總數 8；不再使用 2 件與服務 2 項不計入，登錄申請 1 件不計入', () => {
    const o = overview();
    expect(o.sections.map((s) => [s.category, s.count])).toEqual([['property', 4], ['movable', 4]]);
    expect(o.total).toBe(8);
    expect(o.notCounted).toEqual({ retired: 2, service: 2, notEstablished: 1 });
  });

  it('審核中的登錄申請列出但不計入，標尚未成立', () => {
    const s = section('property');
    expect(s.count).toBe(4);
    expect(s.rows).toHaveLength(5);
    expect(s.rows.find((r) => !r.counted)).toMatchObject({ title: ADDRESS.xinhai, healthLabel: '尚未成立', health: 'not_established' });
  });

  it('總數等於小計加總，小計等於列出的、計入的列數', () => {
    const o = overview();
    expect(o.total).toBe(o.sections.reduce((n, s) => n + s.count, 0));
    for (const s of o.sections) expect(s.rows.filter((r) => r.counted).length).toBe(s.count);
  });

  it('不再使用的動產與服務類都列出，不計入，排在計入的後面（#889）', () => {
    const rows = section('movable').rows;
    expect(rows).toHaveLength(8);
    expect(rows.filter((r) => !r.counted).map((r) => r.id).sort()).toEqual(['M-CABLE', 'M-GIVEN', 'M-NET', 'M-OLD-AC']);
    expect(rows.slice(-4).every((r) => !r.counted)).toBe(true);
    // 不計入的原因分開寫：服務類與不再使用
    expect(rows.filter((r) => r.notCountedReason === 'retired').map((r) => r.id).sort()).toEqual(['M-GIVEN', 'M-OLD-AC']);
    expect(rows.filter((r) => r.notCountedReason === 'service').map((r) => r.id).sort()).toEqual(['M-CABLE', 'M-NET']);
    expect(rows.filter((r) => r.counted).every((r) => r.notCountedReason === null)).toBe(true);
    expect(rows.find((r) => r.id === 'M-OLD-AC')).toMatchObject({ health: null, healthLabel: '不再使用' });
  });

  it('沒有動產的帳號仍有動產分類，小計 0', () => {
    const o = deriveAssetOverview(buildLiveAssetRows(fixtureInput({ movables: [] })), () => null);
    expect(o.sections.map((s) => s.count)).toEqual([4, 0]);
    expect(o.total).toBe(4);
  });

  it('沒有任何資產時兩個分類都是 0', () => {
    const o = deriveAssetOverview([], () => null);
    expect(o.total).toBe(0);
    expect(o.sections.map((s) => [s.category, s.count, s.rows])).toEqual([['property', 0, []], ['movable', 0, []]]);
  });
});

describe('健康度與原因', () => {
  const row = (address: string) => section('property').rows.find((r) => r.title === address)!;

  it('等級與原因符合預期', () => {
    expect(row(ADDRESS.roosevelt)).toMatchObject({ health: 'at_risk', healthLabel: '有風險', reasons: ['租賃單位空置超過 60 天（空置 77 天）'] });
    expect(row(ADDRESS.heping)).toMatchObject({ health: 'attention', reasons: ['修繕開了超過 14 天還沒完成'] });
    expect(row(ADDRESS.minsheng)).toMatchObject({ health: 'attention', reasons: ['租約 60 天內到期，還沒有續約或新的案件'] });
  });

  it('正常也寫原因，不留空白', () => {
    expect(row(ADDRESS.muzha)).toMatchObject({ health: 'on_track', reasons: ['沒有逾期、空置、修繕或到期的問題'] });
  });

  it('沒有進行中的案件的物件寫沒有業務的原因', () => {
    const o = deriveAssetOverview(buildLiveAssetRows(fixtureInput({ cases: [], openRepairs: new Map() })), () => null);
    const r = o.sections[0]!.rows.find((x) => x.title === ADDRESS.muzha)!;
    expect(r.health).toBe('no_business');
    expect(r.reasons.length).toBeGreaterThan(0);
  });

  it('原因是空陣列時補文字：正常與沒有業務各補一句，不留空白', () => {
    const base = { view: 'property' as const, established: true, currentFlow: '沒有進行中的案件', flowCounts: { renting: 0, letting: 0, awaiting_sublease: 0, idle: 0 }, healthReasons: [] };
    const o = deriveAssetOverview(
      [
        { ...base, id: 'A', title: 'A', health: 'on_track' as const },
        { ...base, id: 'B', title: 'B', health: 'no_business' as const },
      ],
      () => null,
    );
    const [a, b] = o.sections[0]!.rows;
    expect(a!.reasons).toEqual(['沒有逾期、空置、修繕或到期的問題']);
    expect(b!.reasons).toHaveLength(1);
    expect(b!.reasons[0]).not.toBe(a!.reasons[0]);
  });

  it('每一列都有原因', () => {
    for (const r of section('property').rows) expect(r.reasons.length, r.title).toBeGreaterThan(0);
  });

  it('不動產依有風險、需要注意、正常、尚未成立排序', () => {
    expect(section('property').rows.map((r) => r.health)).toEqual(['at_risk', 'attention', 'attention', 'on_track', 'not_established']);
  });

  it('列的流動與流動狀況沿用資產列表的列', () => {
    const src = propertyRowOf(fixtureRows(), ADDRESS.minsheng);
    const r = row(ADDRESS.minsheng);
    expect(r.currentFlow).toBe(src.currentFlow);
    expect(r.flowSummary).toBe('出租中 1・招租中 3');
  });
});

describe('動產', () => {
  it('歸屬待確認寫在狀況，沒有健康度燈號', () => {
    expect(section('movable').rows.find((r) => r.id === 'M-UNCLAIMED')).toMatchObject({ health: null, healthLabel: '歸屬待確認' });
  });

  it('沒有流動時寫沒有進行中的案件', () => {
    expect(section('movable').rows.every((r) => r.currentFlow === '沒有進行中的案件')).toBe(true);
  });
});

describe('連結', () => {
  it('連結由呼叫端給；給 null 的列沒有連結', () => {
    const o = deriveAssetOverview(fixtureRows(), (r) => (r.view === 'property' ? `/properties/${r.id}` : null));
    expect(o.sections[0]!.rows.every((r) => r.href === `/properties/${r.id}`)).toBe(true);
    expect(o.sections[1]!.rows.every((r) => r.href === null)).toBe(true);
  });
});
