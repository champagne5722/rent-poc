import { describe, expect, it } from 'vitest';
import { countsOf, todosOf } from '../../asset-overview/facts';
import { DEMO_ASSET_ACCOUNTS, demoAssetRows } from './asset-list-rows';
import type { AccountEmail } from './codes';
import { demoAssetOverview } from './asset-overview';
import { demoAssetDetail } from './asset-detail';

// 資產總覽的示範資料（#889、#828）：每件不動產的事實，與「點一列開到哪裡」。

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
  it('林小姐：出租中 1 間、空置 2 間、修繕中 1 件；三件要處理的事都帶天數', () => {
    const facts = overview('lin@example.com');
    expect(countsOf(facts)).toEqual({ rented: 1, vacant: 2, endingLeases: 0, openRepairs: 1 });
    expect(facts.movables).toBe(7);
    expect(todosOf(facts).map((t) => [t.property.id, t.fact])).toEqual([
      ['RE-17', { kind: 'vacant', days: 77, urgent: true }],
      ['RE-01', { kind: 'repair-open', days: 19, urgent: false }],
      ['RE-02', { kind: 'vacant', days: 46, urgent: false }],
    ]);
  });

  it('簽署中的契約：種類、輪到誰簽、送簽幾天；示範資料沒有合約歷程的是 null', () => {
    expect(propertyOf('lin@example.com', 'RE-17').signings).toEqual([{ unitLabel: null, contract: 'letting_mandate', turn: 'party_a', sentDaysAgo: null }]);
    expect(propertyOf('chen.ming@example.com', 'RE-03').signings).toEqual([{ unitLabel: '0002 套房', contract: 'lease', turn: 'party_b', sentDaysAgo: 3 }]);
  });

  it('到期日跟著今天平移，剩餘天數不變', () => {
    const lease = (today: string) => demoAssetOverview('chen.ming@example.com', today as never).properties.find((p) => p.id === 'RE-03')!.leases[0];
    expect(lease('2026-12-17')).toEqual({ unitLabel: '0001 套房', endsOn: '2027-01-31', daysLeft: 45, renewing: false });
    expect(lease('2026-12-20')).toEqual({ unitLabel: '0001 套房', endsOn: '2027-02-03', daysLeft: 45, renewing: false });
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
    for (const { email } of DEMO_ASSET_ACCOUNTS) for (const p of overview(email).properties) expect(`${p.address}${p.units.map((u) => u.label).join('')}`).not.toMatch(/RE-\d|MV-\d/);
  });
});
