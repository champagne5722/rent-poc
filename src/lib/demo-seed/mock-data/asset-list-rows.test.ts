import { describe, expect, it } from 'vitest';
import type { AssetListRow, MovableAssetRow, PropertyAssetRow } from '../../asset-list/row';
import type { FlowStatus } from '../../asset-list/flow';
import type { UnitCode } from './codes';
import { PROPERTIES } from './properties';
import { SPEC_BASE_DATE, type SpecDate } from './dates';
import { DEMO_ASSET_ACCOUNTS, demoAssetRows, demoUnitFlow, resolveDemoAssetAccount } from './asset-list-rows';

// 新版資產列表的列（#873）。看得到的資產照示範資料規格 4.4；健康度照 4.3；流動狀況由 asset-list/flow.ts 推導。

const rowsOf = (email: string, today: SpecDate = SPEC_BASE_DATE) => demoAssetRows(email as never, today);
const properties = (email: string) => rowsOf(email).filter((r): r is PropertyAssetRow => r.view === 'property');
const movables = (email: string) => rowsOf(email).filter((r): r is MovableAssetRow => r.view !== 'property');
const idsOf = (rows: readonly AssetListRow[]) => rows.map((r) => r.id).sort();
const byId = (email: string, id: string) => rowsOf(email).find((r) => r.id === id)!;

describe('示範帳號', () => {
  it('是規格 4.4 的八個帳號，不認得的用第一個', () => {
    expect(DEMO_ASSET_ACCOUNTS.map((a) => a.email)).toEqual([
      'lin@example.com', 'chen.ming@example.com', 'haoju.admin@example.com', 'chang@example.com',
      'huang@example.com', 'e.partner1@example.com', 'd.admin@example.com', 'c.admin@example.com',
    ]);
    expect(resolveDemoAssetAccount('nobody')).toBe('lin@example.com');
    expect(resolveDemoAssetAccount('c.admin@example.com')).toBe('c.admin@example.com');
    expect(resolveDemoAssetAccount(undefined)).toBe('lin@example.com');
  });
});

describe('資產列表看到哪些資產（規格 4.4）', () => {
  it('lin：不動產 3 筆；動產 11 筆，服務 2 筆不計入動產', () => {
    expect(idsOf(properties('lin@example.com'))).toEqual(['RE-01', 'RE-02', 'RE-17']);
    const m = movables('lin@example.com');
    expect(m).toHaveLength(11);
    expect(idsOf(m.filter((r) => r.view === 'service'))).toEqual(['MV-05', 'MV-06']);
    expect(m.filter((r) => r.view === 'movable')).toHaveLength(9);
  });

  it('lin：動產預設只看使用中，不再使用的是 MV-02 與 MV-07；MV-08、MV-09 沒有位置', () => {
    const m = movables('lin@example.com');
    expect(idsOf(m.filter((r) => r.usage === 'retired'))).toEqual(['MV-02', 'MV-07']);
    expect(m.filter((r) => r.view === 'movable' && r.usage === 'in_use')).toHaveLength(7);
    expect(byId('lin@example.com', 'MV-08')).toMatchObject({ location: '沒有位置' });
    expect(byId('lin@example.com', 'MV-09')).toMatchObject({ location: '沒有位置' });
  });

  it('chen.ming：不動產 3 筆；動產含停用種類的 MV-29 與登錄錯誤的 MV-26', () => {
    expect(idsOf(properties('chen.ming@example.com'))).toEqual(['RE-03', 'RE-04', 'RE-05']);
    const m = movables('chen.ming@example.com');
    expect(idsOf(m)).toEqual(['MV-20', 'MV-21', 'MV-22', 'MV-23', 'MV-24', 'MV-25', 'MV-26', 'MV-27', 'MV-28', 'MV-29', 'MV-30']);
    expect(m.find((r) => r.id === 'MV-29')).toMatchObject({ usage: 'in_use' });
    expect(m.find((r) => r.id === 'MV-26')).toMatchObject({ usage: 'retired' });
  });

  it('haoju.admin：不動產 5 筆，RE-10 有 5 個租賃單位', () => {
    expect(idsOf(properties('haoju.admin@example.com'))).toEqual(['RE-10', 'RE-11', 'RE-12', 'RE-13', 'RE-18']);
    expect((byId('haoju.admin@example.com', 'RE-10') as PropertyAssetRow).units).toHaveLength(5);
  });

  it('chang：RE-09 與 RE-16；RE-09 的持有寫信託受託人與關係人', () => {
    expect(idsOf(properties('chang@example.com'))).toEqual(['RE-09', 'RE-16']);
    const holding = (byId('chang@example.com', 'RE-09') as PropertyAssetRow).holding;
    expect(holding.form).toBe('trust');
    expect(holding.text).toContain('示範信託商業銀行股份有限公司');
    expect(holding.text).toContain('張○德');
    expect(holding.lines.map((l) => l.label)).toEqual(expect.arrayContaining(['受託人', '關係人']));
  });

  it('huang：不動產 2 筆加 1 筆審核中的登錄申請，標尚未成立，沒有動作', () => {
    const p = properties('huang@example.com');
    expect(idsOf(p)).toEqual(['RA-19', 'RE-06', 'RE-15']);
    const pending = p.find((r) => r.id === 'RA-19')!;
    expect(pending).toMatchObject({ established: false, health: 'not_established', stateText: '尚未成立', actions: [], units: [] });
    expect(p.filter((r) => r.established)).toHaveLength(2);
  });

  it('e.partner1：動產 MV-61 標示歸屬待確認', () => {
    const m = movables('e.partner1@example.com');
    expect(idsOf(m)).toEqual(['MV-61']);
    expect(m[0]).toMatchObject({ stateText: '歸屬待確認', holding: { form: 'unknown', text: '歸屬待確認' } });
  });

  it('d.admin：受託的 RE-03（含 4 房）與受託招租的 RE-17；自己的動產 MV-40、MV-41', () => {
    expect(idsOf(properties('d.admin@example.com'))).toEqual(['RE-03', 'RE-17']);
    expect((byId('d.admin@example.com', 'RE-03') as PropertyAssetRow).units).toHaveLength(4);
    expect(idsOf(movables('d.admin@example.com'))).toEqual(['MV-40', 'MV-41']);
  });

  it('c.admin：只有受託招租的 RE-06、RE-05、RE-08、RE-15、RE-16，沒有動產', () => {
    expect(idsOf(properties('c.admin@example.com'))).toEqual(['RE-05', 'RE-06', 'RE-08', 'RE-15', 'RE-16']);
    expect(movables('c.admin@example.com')).toEqual([]);
  });
});

describe('流動狀況（決定 6）：逐件比對示範資料的每個租賃單位', () => {
  const EXPECTED: Record<UnitCode, FlowStatus> = {
    'RE-01/0000': 'renting', 'RE-02/0000': 'letting',
    'RE-03/0001': 'renting', 'RE-03/0002': 'letting', 'RE-03/0003': 'letting', 'RE-03/0004': 'letting',
    'RE-04/0000': 'letting', 'RE-05/0000': 'renting', 'RE-06/0000': 'renting', 'RE-07/0000': 'renting', 'RE-08/0000': 'renting',
    'RE-09/0000': 'idle',
    'RE-10/0001': 'renting', 'RE-10/0002': 'renting', 'RE-10/0003': 'renting', 'RE-10/0004': 'renting', 'RE-10/0005': 'renting',
    'RE-11/0000': 'idle', 'RE-12/0000': 'idle', 'RE-13/0000': 'idle', 'RE-14/0000': 'idle', 'RE-15/0000': 'idle', 'RE-16/0000': 'idle',
    'RE-17/0000': 'letting', 'RE-18/0000': 'idle',
  };

  it('25 個租賃單位都有預期值，結果逐一相同', () => {
    const units = PROPERTIES.flatMap((p) => p.units.map((u) => u.code as UnitCode));
    expect(Object.keys(EXPECTED).sort()).toEqual([...units].sort());
    for (const unit of units) expect(demoUnitFlow(unit), unit).toBe(EXPECTED[unit]);
  });

  it('物件的流動狀況欄：依租賃單位統計', () => {
    expect((byId('chen.ming@example.com', 'RE-03') as PropertyAssetRow).flowCounts).toEqual({ renting: 1, letting: 3, idle: 0 });
    expect((byId('haoju.admin@example.com', 'RE-10') as PropertyAssetRow).flowCounts).toEqual({ renting: 5, letting: 0, idle: 0 });
    expect((byId('lin@example.com', 'RE-02') as PropertyAssetRow).flowCounts).toEqual({ renting: 0, letting: 1, idle: 0 });
  });

  it('每個租賃單位的狀況寫在摘要的單位上；動產沒有流動狀況', () => {
    const re03 = byId('chen.ming@example.com', 'RE-03') as PropertyAssetRow;
    expect(re03.units.map((u) => [u.label, u.flow])).toEqual([['0001 套房', 'renting'], ['0002 套房', 'letting'], ['0003 雅房', 'letting'], ['0004 雅房', 'letting']]);
    expect(byId('lin@example.com', 'MV-01')).not.toHaveProperty('flowCounts');
  });
});

describe('健康度（決定 7，規格 4.3）', () => {
  const level = (email: string, id: string) => (byId(email, id) as PropertyAssetRow).health;

  it('結果符合規格 4.3 的預期表', () => {
    expect(level('wang@example.com', 'RE-07')).toBe('at_risk');
    expect(level('lin@example.com', 'RE-17')).toBe('at_risk');
    expect(level('lin@example.com', 'RE-02')).toBe('attention');
    expect(level('chen.ming@example.com', 'RE-03')).toBe('attention');
    expect(level('chen.ming@example.com', 'RE-04')).toBe('attention');
    expect(level('lin@example.com', 'RE-01')).toBe('attention');
    expect(level('chen.ming@example.com', 'RE-05')).toBe('on_track');
    expect(level('huang@example.com', 'RE-06')).toBe('on_track');
    expect(level('haoju.admin@example.com', 'RE-10')).toBe('on_track');
  });

  it('摘要寫出原因的白話：天數、哪一種', () => {
    const reasons = (email: string, id: string) => (byId(email, id) as PropertyAssetRow).healthReasons.join('；');
    expect(reasons('lin@example.com', 'RE-17')).toBe('租賃單位空置超過 60 天（空置 77 天）');
    expect(reasons('lin@example.com', 'RE-02')).toBe('租賃單位空置 30 到 60 天（空置 46 天）');
    expect(reasons('chen.ming@example.com', 'RE-04')).toBe('確認當事人卡住超過 7 天');
    expect(reasons('chen.ming@example.com', 'RE-03')).toBe('租約 60 天內到期，還沒有續約或新的案件');
    expect(reasons('lin@example.com', 'RE-01')).toBe('修繕開了超過 14 天還沒完成');
    expect(reasons('chen.ming@example.com', 'RE-05')).toBe('');
  });

  it('租金逾期寫成白話', () => {
    expect((rowsOf('wang@example.com').find((r) => r.id === 'RE-07') as PropertyAssetRow).healthReasons).toContain('有租金逾期沒有入帳');
  });
});

describe('持有（決定 5）', () => {
  const text = (email: string, id: string) => byId(email, id).holding.text;
  it('單獨所有、分別共有、公同共有加依據、外部所有權人、歸屬待確認', () => {
    expect(text('lin@example.com', 'RE-01')).toBe('單獨所有');
    expect(text('chen.ming@example.com', 'RE-03')).toBe('分別共有');
    expect(text('chen.ming@example.com', 'RE-04')).toBe('公同共有（繼承）');
    expect(text('lin@example.com', 'MV-04')).toBe('外部所有權人：示範家電租賃有限公司');
    expect(text('e.partner1@example.com', 'MV-61')).toBe('歸屬待確認');
  });

  it('動產摘要的持有：單獨所有帶所有權人，外部所有權人帶名稱', () => {
    const value = (id: string) => (byId('lin@example.com', id) as MovableAssetRow).facts.find((f) => f.label === '持有')!.value;
    expect(value('MV-01')).toBe('單獨所有：林○萱');
    expect(value('MV-04')).toBe('外部所有權人：示範家電租賃有限公司');
  });

  it('公同共有的摘要列出共有人與依據；分別共有列出應有部分', () => {
    const lines = (email: string, id: string) => byId(email, id).holding.lines.map((l) => `${l.label}：${l.value}`).join('\n');
    expect(lines('chen.ming@example.com', 'RE-04')).toContain('依據：繼承');
    expect(lines('chen.ming@example.com', 'RE-03')).toContain('陳○明 1/2');
  });
});

describe('目前的流動、狀況、內容', () => {
  it('進行中的案件寫種類與狀態；沒有時寫沒有進行中的案件', () => {
    expect(byId('lin@example.com', 'RE-01').currentFlow).toBe('租賃案件（生效中）');
    expect(byId('lin@example.com', 'RE-02').currentFlow).toBe('租賃案件（草稿）');
    expect(byId('haoju.admin@example.com', 'RE-18').currentFlow).toBe('沒有進行中的案件');
    expect(byId('lin@example.com', 'MV-01').currentFlow).toBe('沒有進行中的案件');
  });

  it('同一種案件有好幾件時寫件數與各狀態', () => {
    expect(byId('chen.ming@example.com', 'RE-03').currentFlow).toBe('租賃案件 4 件（草稿、簽署中、生效中、結算中）・委託管理案件（生效中）・委託租賃案件（生效中）');
  });

  it('別組織的案件不出現在業者的列上：c.admin 看 RE-05 只有自己的委託租賃', () => {
    expect(byId('c.admin@example.com', 'RE-05').currentFlow).toBe('委託租賃案件（生效中）');
  });

  it('狀況：不動產寫健康度，動產寫使用中、不再使用或歸屬待確認', () => {
    expect(byId('lin@example.com', 'RE-17').stateText).toBe('有風險');
    expect(byId('lin@example.com', 'MV-01').stateText).toBe('使用中');
    expect(byId('lin@example.com', 'MV-02').stateText).toBe('不再使用');
  });

  it('內容：租賃單位數與型態坪數；動產寫類別、種類與數量，服務沒有數量', () => {
    expect(byId('chen.ming@example.com', 'RE-03').content).toBe('4 個租賃單位・分租 32 坪');
    expect(byId('lin@example.com', 'RE-01').content).toBe('1 個租賃單位・套房 12 坪');
    expect(byId('lin@example.com', 'MV-01').content).toBe('家電／冷氣 ×2');
    expect(byId('lin@example.com', 'MV-05').content).toBe('服務／網路');
  });
});

describe('動產的位置與摘要', () => {
  it('位置分組寫「物件地址 › 租賃單位」，整戶只寫地址', () => {
    expect((byId('lin@example.com', 'MV-01') as MovableAssetRow).location).toBe('臺北市大安區和平東路二段（示範）18 號 5 樓');
    expect((byId('chen.ming@example.com', 'MV-20') as MovableAssetRow).location).toBe('臺北市中山區民生東路三段（示範）52 號 4 樓 › 0001 套房');
  });

  it('位置說明裡的物件代號換成地址', () => {
    const facts = (byId('chen.ming@example.com', 'MV-24') as MovableAssetRow).facts;
    expect(facts.find((f) => f.label === '位置')!.value).toBe('臺北市中山區民生東路三段（示範）52 號 4 樓 公共陽台');
  });

  it('不再使用的動產寫日期與原因', () => {
    const facts = (byId('lin@example.com', 'MV-07') as MovableAssetRow).facts;
    expect(facts.find((f) => f.label === '使用狀態')!.value).toBe('不再使用：2026-09-01，移出（送人）');
    const mv02 = (byId('lin@example.com', 'MV-02') as MovableAssetRow).facts;
    expect(mv02.find((f) => f.label === '使用狀態')!.value).toBe('不再使用：2026-08-31，汰換');
  });

  it('日期平移到今天', () => {
    const facts = (rowsOf('lin@example.com', '2027-01-16' as SpecDate).find((r) => r.id === 'MV-07') as MovableAssetRow).facts;
    expect(facts.find((f) => f.label === '使用狀態')!.value).toBe('不再使用：2026-10-01，移出（送人）');
  });
});

describe('摘要的租賃單位與動產', () => {
  it('每個單位底下列放在那裡的使用中動產', () => {
    const re01 = byId('lin@example.com', 'RE-01') as PropertyAssetRow;
    expect(re01.units[0]!.movables.map((m) => m.name).sort()).toEqual(['分離式冷氣 2.8kW', '直立式 12kg', '光纖 300M', '有線電視基本頻道', '變頻冷氣 2.8kW'].sort());
  });

  it('每個單位寫出租方式與案件', () => {
    const re03 = byId('d.admin@example.com', 'RE-03') as PropertyAssetRow;
    const u1 = re03.units[0]!;
    expect(u1.cases.map((c) => `${c.caseName}：${c.stateLabel}`)).toEqual(expect.arrayContaining(['租賃案件：生效中', '委託管理案件：生效中']));
    expect(re03.units[0]!.rentalMode).toBe('純代管');
  });

  it('屋主看到物件上所有主辦的案件，業者只看到自己主辦的', () => {
    const owner = byId('chen.ming@example.com', 'RE-05') as PropertyAssetRow;
    expect(owner.units[0]!.cases.map((c) => c.caseName).sort()).toEqual(['委託租賃案件', '委託管理案件', '租賃案件']);
    const broker = byId('c.admin@example.com', 'RE-05') as PropertyAssetRow;
    expect(broker.units[0]!.cases.map((c) => c.caseName)).toEqual(['委託租賃案件']);
  });
});

describe('發起流動（決定 10）', () => {
  const kinds = (email: string, id: string) => (byId(email, id) as PropertyAssetRow).actions.map((a) => a.kind);
  it('屋主：沒有進行中的專屬期間案件的才列', () => {
    expect(kinds('lin@example.com', 'RE-01')).toEqual(['lease', 'management', 'letting_mandate']);
    expect(kinds('lin@example.com', 'RE-17')).toEqual(['lease', 'management']);
    // 四個租賃單位都已有委託管理（含一件跨四個單位的），所以不列；委託租賃只有 0004 有，其餘單位還能新增
    expect(kinds('chen.ming@example.com', 'RE-03')).toEqual(['lease', 'letting_mandate']);
  });

  it('代管業者新增租賃', () => {
    expect(kinds('d.admin@example.com', 'RE-03')).toEqual(['lease']);
  });

  // 伺服端的代管租賃案件看代管業別（practiceFactsFor），只有經紀業別的業者不列租賃（#1249）。
  // c.admin 只有經紀業別，RE-05 的單位已有進行中的委託租賃案件（R-05c），也沒有可新增的委託租賃
  it('只有經紀業別的業者不列租賃', () => {
    expect(kinds('c.admin@example.com', 'RE-05')).toEqual([]);
  });

  it('包租業者在自己包租中的物件新增轉租', () => {
    expect(kinds('b.admin@example.com', 'RE-10')).toEqual(['sublease']);
    expect(kinds('b.admin@example.com', 'RE-11')).toEqual([]);
  });

  it('選單上的字是「新增」加案件種類；沒有出售', () => {
    const labels = (byId('lin@example.com', 'RE-01') as PropertyAssetRow).actions.map((a) => a.label);
    expect(labels).toEqual(['新增租賃案件', '新增委託管理案件', '新增委託租賃案件']);
  });

  it('動產沒有動作', () => {
    expect(byId('lin@example.com', 'MV-01')).not.toHaveProperty('actions');
  });
});

describe('文字', () => {
  it('列與摘要的文字不出現示範資料的內部代號', () => {
    const emails = [...DEMO_ASSET_ACCOUNTS.map((a) => a.email), 'wang@example.com', 'b.admin@example.com', 'a.admin@example.com'];
    for (const email of emails) {
      for (const r of rowsOf(email)) {
        expect(JSON.stringify({ ...r, id: '' }), `${email} ${r.id}`).not.toMatch(/\b(?:RE-\d{2}|RA-\d{2}|MV-\d{2}|[LMPSR]-\d{2}[a-z]?|OW-[A-Z]+|PT-[A-Z-]+)\b/);
      }
    }
  });

  it('日期平移到今天，流動與健康度不變', () => {
    const base = rowsOf('chen.ming@example.com');
    const moved = rowsOf('chen.ming@example.com', '2027-03-01' as SpecDate);
    const pick = (rows: AssetListRow[]) => rows.map((r) => [r.id, r.currentFlow, r.stateText]);
    expect(pick(moved)).toEqual(pick(base));
  });
});
