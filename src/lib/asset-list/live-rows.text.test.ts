import { describe, expect, it } from 'vitest';
import { buildLiveAssetRows } from './live-rows';
import { ADDRESS, FIXTURE_OPERATOR_ORG, fixtureInput, fixtureRows, movableRowOf, propertyRowOf } from './test-fixtures';

// 資產列表的列上的文字與動作（#1242）。原本由示範資產列的測試（asset-list-rows.test.ts）守住的產品規則，
// 現在由真實資料的列（buildLiveAssetRows）守住；事實是 test-fixtures.ts 的虛構資料，期望值由事實手算。

const rows = fixtureRows();
const property = (address: string) => propertyRowOf(rows, address);

describe('不動產的列', () => {
  it('狀況寫健康度；內容寫租賃單位數與型態坪數；基本資料寫地址與型態坪數', () => {
    expect(property(ADDRESS.roosevelt).stateText).toBe('有風險');
    expect(property(ADDRESS.heping).stateText).toBe('需要注意');
    expect(property(ADDRESS.muzha).stateText).toBe('正常');
    expect(property(ADDRESS.minsheng).content).toBe('4 個租賃單位・分租 32 坪');
    expect(property(ADDRESS.heping).content).toBe('1 個租賃單位・套房 12 坪');
    expect(property(ADDRESS.heping).basics).toEqual([
      { label: '地址', value: ADDRESS.heping },
      { label: '型態與坪數', value: '套房 12 坪' },
    ]);
  });

  it('進行中的案件寫種類與狀態；同種有好幾件時寫件數與各狀態；沒有時寫沒有進行中的案件', () => {
    expect(property(ADDRESS.heping).currentFlow).toBe('租賃案件（生效中）');
    expect(property(ADDRESS.minsheng).currentFlow).toBe('租賃案件 4 件（草稿、簽署中、生效中、結算中）・委託管理案件（生效中）・委託租賃案件（生效中）');
    expect(property(ADDRESS.roosevelt).currentFlow).toBe('沒有進行中的案件');
  });

  it('持有：分別共有列出每位所有權人與應有部分，公同共有寫公同共有', () => {
    const common = property(ADDRESS.minsheng).holding;
    expect(common.text).toBe('分別共有');
    expect(common.lines.map((l) => l.value)).toEqual(['陳○明 1/2', '陳○華 1/2']);
    const joint = property(ADDRESS.muzha).holding;
    expect(joint.text).toBe('公同共有');
    expect(joint.lines).toEqual([
      { label: '共有人', value: '黃○芳（潛在應有部分 1/2）' },
      { label: '共有人', value: '黃○偉（潛在應有部分 1/2）' },
    ]);
  });

  it('業者的「目前的流動」只含自己主辦的案件；屋主主辦的租賃案件不列', () => {
    const input = fixtureInput({ viewer: { orgId: FIXTURE_OPERATOR_ORG, capabilities: ['rental_management'] }, properties: fixtureInput().properties.filter((p) => p.id === 'P-MINSHENG').map((p) => ({ ...p, owned: false, holders: null })) });
    const [row] = buildLiveAssetRows(input);
    expect((row as typeof row & { currentFlow: string }).currentFlow).toBe('委託管理案件（生效中）・委託租賃案件（生效中）');
  });

  it('流動狀況的統計與租賃單位上的狀況一致', () => {
    const row = property(ADDRESS.minsheng);
    expect(row.flowCounts).toEqual({ renting: 1, letting: 3, awaiting_sublease: 0, idle: 0 });
    expect(row.units.map((u) => [u.label, u.flow])).toEqual([['0001 套房', 'renting'], ['0002 套房', 'letting'], ['0003 雅房', 'letting'], ['0004 雅房', 'letting']]);
    expect(property(ADDRESS.roosevelt).flowCounts).toEqual({ renting: 0, letting: 0, awaiting_sublease: 0, idle: 1 });
  });

  it('每個單位底下列放在那裡的使用中動產，不再使用的不列', () => {
    expect(property(ADDRESS.heping).units[0]!.movables.map((m) => m.name).sort()).toEqual(['冷氣（變頻冷氣 2.8kW）', '洗衣機（直立式 12kg）', '網路（光纖 300M）'].sort());
  });

  it('審核中的登錄申請標尚未成立，沒有動作與租賃單位', () => {
    expect(property(ADDRESS.xinhai)).toMatchObject({ established: false, health: 'not_established', stateText: '尚未成立', actions: [], units: [], content: '' });
  });
});

describe('發起流動：選單上的字是「新增」加案件種類', () => {
  it('屋主的物件依租賃、委託管理、委託租賃的順序；沒有出售', () => {
    const labels = property(ADDRESS.heping).actions.map((a) => a.label);
    expect(labels).toEqual(['新增租賃案件', '新增委託管理案件', '新增委託租賃案件']);
  });

  it('每個單位都已有委託管理時不列委託管理；委託租賃只涵蓋三個單位，0001 還能新增，所以仍列', () => {
    expect(property(ADDRESS.minsheng).actions.map((a) => a.kind)).toEqual(['lease', 'letting_mandate']);
  });

  it('動產沒有動作，也沒有流動狀況的統計', () => {
    const ac = movableRowOf(rows, 'M-AC');
    expect(ac).not.toHaveProperty('actions');
    expect(ac).not.toHaveProperty('flowCounts');
  });
});

describe('動產的列', () => {
  it('位置分組寫「物件地址 › 租賃單位」，整戶只寫地址；沒有位置寫沒有位置', () => {
    expect(movableRowOf(rows, 'M-AC').location).toBe(ADDRESS.heping);
    expect(movableRowOf(rows, 'M-SHELF').location).toBe('沒有位置');
  });

  it('狀況：使用中、不再使用或歸屬待確認；內容寫類別、種類與數量，服務沒有數量', () => {
    expect(movableRowOf(rows, 'M-AC')).toMatchObject({ stateText: '使用中', content: '家電／冷氣 ×2', view: 'movable' });
    expect(movableRowOf(rows, 'M-OLD-AC').stateText).toBe('不再使用');
    expect(movableRowOf(rows, 'M-UNCLAIMED').stateText).toBe('歸屬待確認');
    expect(movableRowOf(rows, 'M-NET')).toMatchObject({ view: 'service', content: '服務／網路' });
  });

  it('歸屬待確認的動產，持有文字寫歸屬待確認', () => {
    expect(movableRowOf(rows, 'M-UNCLAIMED').holding).toMatchObject({ form: 'unknown', text: '歸屬待確認' });
    expect(movableRowOf(rows, 'M-UNCLAIMED').facts.find((f) => f.label === '持有')!.value).toBe('歸屬待確認');
  });

  it('位置說明顯示在摘要的位置：沒有放在單位的動產寫位置說明', () => {
    expect(movableRowOf(rows, 'M-SHELF').facts.find((f) => f.label === '位置')!.value).toBe('倉庫');
  });

  it('摘要的持有：單獨所有帶所有權人', () => {
    expect(movableRowOf(rows, 'M-AC').facts.find((f) => f.label === '持有')!.value).toBe('單獨所有：林○萱');
  });

  it('不再使用的動產寫日期與原因', () => {
    expect(movableRowOf(rows, 'M-OLD-AC').facts.find((f) => f.label === '使用狀態')!.value).toBe('不再使用：2026-08-31，汰換');
    expect(movableRowOf(rows, 'M-GIVEN').facts.find((f) => f.label === '使用狀態')!.value).toBe('不再使用：2026-09-01，移出');
  });
});
