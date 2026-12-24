// @vitest-environment node
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { buildLiveAssetRows } from '@/lib/asset-list/live-rows';
import { ADDRESS, fixtureInput, fixtureRows } from '@/lib/asset-list/test-fixtures';
import { deriveAssetOverview } from '@/lib/asset-overview/derive';
import type { AssetListRow } from '@/lib/asset-list/row';
import { NAV_LABEL } from '@/lib/nav/labels';
import AssetOverviewNext from './AssetOverviewNext';

// 新版資產總覽的畫面（#889）。件數與連結在 derive.test.ts 與 load.test.ts，這裡檢查畫面有沒有把它們寫出來。

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: () => undefined }) }));

// 畫面的輸入：虛構事實產生的資產列（lib/asset-list/test-fixtures.ts）加上「點一列開到哪裡」（成立的不動產開到詳情；
// 放在租賃單位的動產開到它放的物件，沒有位置的沒有連結）。頁面讀資料庫，連結由 lib/asset-overview/load.ts 決定；這裡只檢查畫面把它們寫出來。
const overviewOf = (rows: AssetListRow[] = fixtureRows()) => {
  const hrefOf = (row: AssetListRow): string | null => {
    if (row.view === 'property') return row.established ? `/properties/${row.id}` : null;
    const property = row.location !== '沒有位置' ? rows.find((r) => r.view === 'property' && row.location.startsWith(r.title)) : undefined;
    return property ? `/properties/${property.id}` : null;
  };
  return deriveAssetOverview(rows, hrefOf);
};
const html = (rows?: AssetListRow[]) => renderToStaticMarkup(createElement(AssetOverviewNext, { overview: overviewOf(rows) }));
const text = (rows?: AssetListRow[]) => html(rows).replace(/<[^>]+>/g, '|').replace(/\|+/g, '|');

describe('新版資產總覽', () => {
  it('標題是選單名稱，頁首沒有示範資料標示與示範帳號切換（#981）', () => {
    const h = html();
    expect(h).toMatch(new RegExp(`<h1[^>]*>${NAV_LABEL.overview}</h1>`));
    expect(text()).not.toContain('示範資料');
    expect(h).not.toContain('aria-label="示範帳號"');
  });

  it('最上方是總數，下面分不動產與動產兩段，各有小計', () => {
    const t = text();
    expect(t).toMatch(/資產總數\|8\|件/);
    expect(t.indexOf('|不動產|')).toBeGreaterThan(-1);
    expect(t.indexOf('|不動產|')).toBeLessThan(t.indexOf('|動產|'));
    expect(t).toMatch(/\|不動產\|4\| 件/);
    expect(t).toMatch(/\|動產\|4\| 件/);
  });

  it('說明哪些不計入', () => {
    expect(text()).toContain('不計入：尚未成立的登錄申請 1 件、不再使用的動產 2 件、服務 2 項');
    const established = fixtureInput().properties.filter((p) => p.stage === 'property');
    expect(text(buildLiveAssetRows(fixtureInput({ properties: established })))).toContain('不計入：不再使用的動產 2 件、服務 2 項');
    expect(text(buildLiveAssetRows(fixtureInput({ properties: established, movables: [] })))).not.toContain('不計入');
  });

  it('每一列有健康度、原因與目前的流動', () => {
    const t = text();
    expect(t).toContain('有風險');
    expect(t).toContain('租賃單位空置超過 60 天（空置 77 天）');
    expect(t).toContain('沒有進行中的案件');
    expect(t).toContain('沒有逾期、空置、修繕或到期的問題');
    expect(t).toContain('出租中 1・招租中 3');
  });

  it('可以開到詳情的列是連結，開到新版資產詳情', () => {
    const h = html();
    expect(h).toContain('href="/properties/P-HEPING"');
    expect(h).not.toContain('account=');
  });

  it('服務類與不再使用的動產列出，各自標明不計入件數（#889）', () => {
    const t = text();
    expect(t).toContain('服務類，不計入件數');
    expect(t).toContain('不再使用，不計入件數');
    // 小計與總數不變：不再使用的列出，但不加進件數
    expect(t).toMatch(/資產總數\|8\|件/);
    expect(t).toMatch(/\|動產\|4\| 件/);
  });

  it('沒有位置的動產不是連結，並說明', () => {
    const t = text();
    expect(t).toContain('沒有位置');
    expect(t).toContain('動產沒有自己的詳情頁');
  });

  it('沒有估值、報酬率與投資建議', () => {
    const t = text();
    for (const word of ['估值', '報酬率', '投資建議', '投資報酬', '收益', 'NT$', '市值']) expect(t, word).not.toContain(word);
  });

  it('沒有資產時寫空狀態', () => {
    const empty = { total: 0, sections: [], notCounted: { retired: 0, service: 0, notEstablished: 0 } };
    const t = renderToStaticMarkup(createElement(AssetOverviewNext, { overview: empty })).replace(/<[^>]+>/g, '|');
    expect(t).toContain('目前沒有資產');
  });

  it('寫明健康度目前的判斷範圍，示範站與正式站相同（#981）', () => {
    const t = text();
    expect(t).toContain('健康度目前依租約到期、空置與修繕判斷；租金逾期、押金結算與當事人確認的資料還沒接上。');
  });

  it('列的文字不出現資料的編號', () => {
    expect(text()).not.toMatch(/\b(?:P|U|K|M)-[A-Z0-9]+\b/);
    expect(text()).toContain(ADDRESS.heping);
  });
});

// 待轉租（#1323）：總覽的每個物件寫各流動狀況的件數；包租業者的物件有待轉租單位時寫「待轉租 N」，屋主的總覽沒有。
describe('待轉租的畫面（#1323）', () => {
  const OPERATOR = 'ORG-OPERATOR-1323';
  const OWNER = 'ORG-OWNER-1323';
  const rowsFor = (viewerOrg: string) =>
    buildLiveAssetRows({
      viewer: { orgId: viewerOrg, capabilities: [] },
      today: '2026-12-17',
      properties: [
        {
          id: 'P-1323',
          address: '臺北市大安區測試路 1 號',
          stage: 'property',
          failed: false,
          type: '分租',
          size: 30,
          owned: viewerOrg === OWNER,
          units: [
            { rentalUnitId: 'U-A', label: '0001 套房' },
            { rentalUnitId: 'U-B', label: '0002 套房' },
          ],
          holders: viewerOrg === OWNER ? [] : null,
        },
      ],
      movables: [],
      cases: [
        { id: 'M-1323', hostOrgId: OPERATOR, hostOrgName: '範例包租公司', kind: 'master_lease', state: 'active', businessType: null, termStart: '2026-01-01', termEnd: '2028-12-31', unitIds: ['U-A', 'U-B'] },
        { id: 'S-1323', hostOrgId: OPERATOR, hostOrgName: '範例包租公司', kind: 'sublease', state: 'active', businessType: null, termStart: '2026-06-01', termEnd: '2027-05-31', unitIds: ['U-A'] },
      ],
      publishedUnitIds: new Set(),
    });

  it('包租業者的總覽：出租中 1・待轉租 1', () => {
    expect(text(rowsFor(OPERATOR))).toContain('出租中 1・待轉租 1');
  });

  it('屋主的總覽：出租中 2，沒有待轉租', () => {
    const t = text(rowsFor(OWNER));
    expect(t).toContain('出租中 2');
    expect(t).not.toContain('待轉租');
  });
});
