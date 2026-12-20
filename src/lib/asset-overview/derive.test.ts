import { describe, expect, it } from 'vitest';
import type { AccountEmail } from '../demo-seed/mock-data/codes';
import { DEMO_ASSET_ACCOUNTS, demoAssetRows } from '../demo-seed/mock-data/asset-list-rows';
import type { PropertyAssetRow } from '../asset-list/row';
import { deriveAssetOverview } from './derive';

// 資產總覽的清冊（#889）。件數規則：總數＝各分類小計加總；未成立的登錄申請、不再使用的動產、服務類不計入。
// 期望值取自示範資料規格 4.4 與 4.3（asset-list-rows.test.ts 同一份規格），不由被測的函式算出。

const TODAY = '2026-12-17';
const overviewOf = (email: string) => deriveAssetOverview(demoAssetRows(email as AccountEmail, TODAY), () => null);
const section = (email: string, category: 'property' | 'movable') => overviewOf(email).sections.find((s) => s.category === category)!;

describe('件數', () => {
  it('lin：不動產 3、動產 7，總數 10；不再使用 2 件與服務 2 項不計入', () => {
    const o = overviewOf('lin@example.com');
    expect(o.sections.map((s) => [s.category, s.count])).toEqual([['property', 3], ['movable', 7]]);
    expect(o.total).toBe(10);
    expect(o.notCounted).toEqual({ retired: 2, service: 2, notEstablished: 0 });
  });

  it('huang：審核中的登錄申請列出但不計入，標尚未成立', () => {
    const s = section('huang@example.com', 'property');
    expect(s.count).toBe(2);
    expect(s.rows).toHaveLength(3);
    expect(s.rows.find((r) => r.title.length > 0 && r.healthLabel === '尚未成立')).toBeTruthy();
    expect(overviewOf('huang@example.com').notCounted.notEstablished).toBe(1);
  });

  it('八個示範帳號：總數都等於小計加總，小計都等於列出的、計入的列數', () => {
    for (const a of DEMO_ASSET_ACCOUNTS) {
      const o = overviewOf(a.email);
      expect(o.total).toBe(o.sections.reduce((n, s) => n + s.count, 0));
      for (const s of o.sections) expect(s.rows.filter((r) => r.counted).length).toBe(s.count);
    }
  });

  it('不再使用的動產與服務類都列出，不計入，排在計入的後面（#889）', () => {
    const rows = section('lin@example.com', 'movable').rows;
    const ids = rows.map((r) => r.id);
    for (const listed of ['MV-02', 'MV-07']) expect(ids).toContain(listed);
    expect(rows).toHaveLength(11);
    expect(rows.filter((r) => !r.counted).map((r) => r.id).sort()).toEqual(['MV-02', 'MV-05', 'MV-06', 'MV-07']);
    expect(rows.slice(-4).every((r) => !r.counted)).toBe(true);
    // 不計入的原因分開寫：服務類與不再使用
    expect(rows.filter((r) => r.notCountedReason === 'retired').map((r) => r.id).sort()).toEqual(['MV-02', 'MV-07']);
    expect(rows.filter((r) => r.notCountedReason === 'service').map((r) => r.id).sort()).toEqual(['MV-05', 'MV-06']);
    expect(rows.filter((r) => r.counted).every((r) => r.notCountedReason === null)).toBe(true);
    expect(rows.find((r) => r.id === 'MV-02')).toMatchObject({ health: null, healthLabel: '不再使用' });
  });

  it('沒有動產的帳號仍有動產分類，小計 0', () => {
    const o = overviewOf('c.admin@example.com');
    expect(o.sections.map((s) => s.count)).toEqual([5, 0]);
    expect(o.total).toBe(5);
  });
});

describe('健康度與原因（規格 4.3）', () => {
  const row = (email: string, id: string) => section(email, 'property').rows.find((r) => r.id === id)!;

  it('等級與原因符合預期表', () => {
    expect(row('lin@example.com', 'RE-17')).toMatchObject({ health: 'at_risk', healthLabel: '有風險', reasons: ['租賃單位空置超過 60 天（空置 77 天）'] });
    expect(row('lin@example.com', 'RE-02')).toMatchObject({ health: 'attention', reasons: ['租賃單位空置 30 到 60 天（空置 46 天）'] });
    expect(row('lin@example.com', 'RE-01')).toMatchObject({ health: 'attention', reasons: ['修繕開了超過 14 天還沒完成'] });
    expect(row('chen.ming@example.com', 'RE-03').reasons).toEqual(['租約 60 天內到期，還沒有續約或新的案件']);
    expect(row('chen.ming@example.com', 'RE-04').reasons).toEqual(['確認當事人卡住超過 7 天']);
  });

  it('正常也寫原因，不留空白', () => {
    expect(row('chen.ming@example.com', 'RE-05')).toMatchObject({ health: 'on_track', reasons: ['沒有逾期、空置、修繕或到期的問題'] });
  });

  it('每一列都有原因', () => {
    for (const a of DEMO_ASSET_ACCOUNTS) for (const r of section(a.email, 'property').rows) expect(r.reasons.length, `${a.email} ${r.id}`).toBeGreaterThan(0);
  });

  it('不動產依有風險、需要注意、正常排序', () => {
    expect(section('lin@example.com', 'property').rows.map((r) => r.health)).toEqual(['at_risk', 'attention', 'attention']);
  });

  it('列的流動與流動狀況沿用資產列表的列', () => {
    const rows = demoAssetRows('chen.ming@example.com', TODAY);
    const src = rows.find((r) => r.id === 'RE-03') as PropertyAssetRow;
    const r = row('chen.ming@example.com', 'RE-03');
    expect(r.currentFlow).toBe(src.currentFlow);
    expect(r.flowSummary).toBe('出租中 1・招租中 3');
  });
});

describe('動產', () => {
  it('歸屬待確認寫在狀況，沒有健康度燈號', () => {
    const r = section('e.partner1@example.com', 'movable').rows[0]!;
    expect(r).toMatchObject({ id: 'MV-61', health: null, healthLabel: '歸屬待確認' });
  });

  it('沒有流動時寫沒有進行中的案件', () => {
    expect(section('lin@example.com', 'movable').rows.every((r) => r.currentFlow === '沒有進行中的案件')).toBe(true);
  });
});

describe('連結', () => {
  it('連結由呼叫端給；給 null 的列沒有連結', () => {
    const o = deriveAssetOverview(demoAssetRows('lin@example.com', TODAY), (r) => (r.view === 'property' ? `/properties/${r.id}` : null));
    expect(o.sections[0]!.rows.every((r) => r.href === `/properties/${r.id}`)).toBe(true);
    expect(o.sections[1]!.rows.every((r) => r.href === null)).toBe(true);
  });
});
