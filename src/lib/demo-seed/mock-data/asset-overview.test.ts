import { describe, expect, it } from 'vitest';
import { countsOf, openRepairsOf, todosOf } from '../../asset-overview/facts';
import { DEMO_ASSET_ACCOUNTS, demoAssetRows } from './asset-list-rows';
import type { AccountEmail } from './codes';
import { demoAssetOverview } from './asset-overview';
import { demoAssetDetail } from './asset-detail';

// 資產總覽的示範資料（#889、#828）：三類資產的事實，與「點一列開到哪裡」。

const TODAY = '2026-12-17';
const overview = (email: string) => demoAssetOverview(email as AccountEmail, TODAY);
const propertyOf = (email: string, id: string) => overview(email).properties.find((p) => p.id === id)!;

describe('點一列開到資產詳情', () => {
  it('成立的不動產開到新版詳情，連結不帶示範帳號（#981）', () => {
    expect(propertyOf('lin@example.com', 'RE-01').href).toBe('/properties/RE-01');
  });

  it('還沒成立的登錄申請沒有詳情，寫目前的步驟', () => {
    expect(propertyOf('huang@example.com', 'RA-19')).toMatchObject({ href: null, registration: 'under_review', units: [] });
  });

  it('每個連結的目的地，這個帳號都打得開（詳情不是找不到）', () => {
    for (const { email } of DEMO_ASSET_ACCOUNTS) {
      for (const p of overview(email).properties) {
        if (!p.href) continue;
        const id = decodeURIComponent(p.href.split('?')[0]!.split('/')[2]!);
        expect(demoAssetDetail(email, id, TODAY), `${email} ${p.id}`).not.toBeNull();
      }
    }
  });
});

describe('每件不動產的事實', () => {
  it('林小姐：不動產 3 件、動產 7 件、服務 2 項、修繕中 1 件；三件要處理的事都帶天數，冷氣的修繕列在動產', () => {
    const facts = overview('lin@example.com');
    expect(countsOf(facts)).toMatchObject({ properties: 3, movables: 7, services: 2, openRepairs: 1, rented: 1, vacant: 2, entrusted: 0, registrations: 0, movablesInUnit: 5, movablesNotInUnit: 2 });
    expect(countsOf(facts).movableCategories).toEqual([{ name: '家電', count: 5 }, { name: '車輛', count: 1 }, { name: '珠寶', count: 1 }]);
    expect(countsOf(facts).serviceKinds).toEqual([{ name: '第四台', count: 1 }, { name: '網路', count: 1 }]);
    expect(facts.activeContracts).toBe(1);
    expect(todosOf(facts).map((t) => [t.subject.id, t.subject.category, t.fact])).toEqual([
      ['RE-17', 'property', { kind: 'vacant', days: 77, urgent: true }],
      ['MV-03', 'movable', { kind: 'repair-open', days: 19, urgent: false }],
      ['RE-02', 'property', { kind: 'vacant', days: 46, urgent: false }],
    ]);
    expect(todosOf(facts)[1].subject.title).toBe('變頻冷氣 2.8kW，臺北市大安區和平東路二段（示範）18 號 5 樓');
  });

  it('動產與服務的筆數與資產列表的「動產」「服務」檢視相同（使用中的）', () => {
    for (const { email } of DEMO_ASSET_ACCOUNTS) {
      const rows = demoAssetRows(email, TODAY);
      const listed = (view: 'movable' | 'service') => rows.filter((r) => r.view === view && r.usage === 'in_use').length;
      expect([countsOf(overview(email)).movables, countsOf(overview(email)).services], email).toEqual([listed('movable'), listed('service')]);
    }
  });

  it('委託業者管理：陳家有 2 件物件有生效中的委託管理或包租案件', () => {
    expect(overview('chen.ming@example.com').properties.filter((p) => p.entrusted).map((p) => p.id)).toHaveLength(2);
  });

  it('修繕歸到哪一件資產：連到自己動產的列在動產，其餘列在物件；業者主辦的案件裡屋主讀得到摘要的也算', () => {
    expect(openRepairsOf(overview('lin@example.com')).map((r) => [r.subject.category, r.openDays])).toEqual([['movable', 19]]);
    expect(openRepairsOf(overview('chen.ming@example.com')).map((r) => [r.subject.category, r.openDays])).toEqual([['property', 3]]);
    expect(openRepairsOf(overview('d.admin@example.com')).map((r) => [r.subject.category, r.openDays])).toEqual([['movable', 5]]);
  });

  it('簽署中的契約：種類、輪到誰簽、送簽幾天；示範資料沒有合約歷程的是 null', () => {
    expect(propertyOf('lin@example.com', 'RE-17').signings).toEqual([{ unitLabel: null, contract: 'letting_mandate', turn: 'party_a', sentDaysAgo: null }]);
    expect(propertyOf('chen.ming@example.com', 'RE-03').signings).toEqual([{ unitLabel: '0002 套房', contract: 'lease', turn: 'party_b', sentDaysAgo: 3 }]);
  });

  it('到期日跟著今天平移，剩餘天數不變', () => {
    const lease = (today: string) => demoAssetOverview('chen.ming@example.com', today as never).properties.find((p) => p.id === 'RE-03')!.leases[0];
    expect(lease('2026-12-17')).toEqual({ unitLabel: '0001 套房', contract: 'lease', endsOn: '2027-01-31', daysLeft: 45, renewing: false });
    expect(lease('2026-12-20')).toEqual({ unitLabel: '0001 套房', contract: 'lease', endsOn: '2027-02-03', daysLeft: 45, renewing: false });
  });

  it('修繕只算這個組織看得到的紀錄', () => {
    // RE-07 的報修只有代管業者看得到，屋主王先生的總覽沒有
    for (const { email } of DEMO_ASSET_ACCOUNTS) for (const p of overview(email).properties) for (const r of p.repairs) expect(r.openDays).toBeGreaterThanOrEqual(0);
    expect(overview('d.admin@example.com').properties.flatMap((p) => p.repairs)).toHaveLength(1);
  });

  it('看得到的不動產與資產列表相同', () => {
    for (const { email } of DEMO_ASSET_ACCOUNTS) {
      const listed = demoAssetRows(email, TODAY).filter((r) => r.view === 'property').map((r) => r.id).sort();
      expect(overview(email).properties.map((p) => p.id).sort(), email).toEqual(listed);
    }
  });

  it('文字不出現示範資料的內部代號', () => {
    for (const { email } of DEMO_ASSET_ACCOUNTS) {
      for (const p of overview(email).properties) expect(`${p.address}${p.units.map((u) => u.label).join('')}`).not.toMatch(/RE-\d|MV-\d/);
      for (const m of overview(email).movables) expect(`${m.title}${m.place ?? ''}${m.category}${m.kind}`).not.toMatch(/RE-\d|MV-\d/);
    }
  });
});
