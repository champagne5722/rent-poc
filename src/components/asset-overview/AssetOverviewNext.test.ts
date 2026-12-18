// @vitest-environment node
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { DEMO_ASSET_ACCOUNTS } from '@/lib/demo-seed/mock-data/asset-list-rows';
import { demoAssetOverview } from '@/lib/demo-seed/mock-data/asset-overview';
import type { AccountEmail } from '@/lib/demo-seed/mock-data/codes';
import { NAV_LABEL } from '@/lib/nav/labels';
import AssetOverviewNext from './AssetOverviewNext';

// 新版資產總覽的畫面（#889）。件數與連結在 derive.test.ts 與 asset-overview.test.ts，這裡檢查畫面有沒有把它們寫出來。

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: () => undefined }) }));

const TODAY = '2026-12-17';
const html = (email: AccountEmail) => renderToStaticMarkup(createElement(AssetOverviewNext, { overview: demoAssetOverview(email, TODAY), account: email, accounts: DEMO_ASSET_ACCOUNTS }));
const text = (email: AccountEmail) => html(email).replace(/<[^>]+>/g, '|').replace(/\|+/g, '|');

describe('新版資產總覽', () => {
  it('標題是選單名稱，標明示範資料，有示範帳號切換', () => {
    const h = html('lin@example.com');
    expect(h).toMatch(new RegExp(`<h1[^>]*>${NAV_LABEL.overview}</h1>`));
    expect(text('lin@example.com')).toContain('示範資料');
    expect(h).toContain('aria-label="示範帳號"');
  });

  it('最上方是總數，下面分不動產與動產兩段，各有小計', () => {
    const t = text('lin@example.com');
    expect(t).toMatch(/資產總數\|10\|件/);
    expect(t.indexOf('|不動產|')).toBeGreaterThan(-1);
    expect(t.indexOf('|不動產|')).toBeLessThan(t.indexOf('|動產|'));
    expect(t).toMatch(/\|不動產\|3\| 件/);
    expect(t).toMatch(/\|動產\|7\| 件/);
  });

  it('說明哪些不計入', () => {
    expect(text('lin@example.com')).toContain('不計入：不再使用的動產 2 件、服務 2 項');
    expect(text('huang@example.com')).toContain('尚未成立的登錄申請 1 件');
    expect(text('c.admin@example.com')).not.toContain('不計入');
  });

  it('每一列有健康度、原因與目前的流動', () => {
    const t = text('lin@example.com');
    expect(t).toContain('有風險');
    expect(t).toContain('租賃單位空置超過 60 天（空置 77 天）');
    expect(t).toContain('沒有進行中的案件');
    expect(text('chen.ming@example.com')).toContain('沒有逾期、空置、修繕或到期的問題');
    expect(text('chen.ming@example.com')).toContain('出租中 1・招租中 3');
  });

  it('可以開到詳情的列是連結，開到新版資產詳情', () => {
    const h = html('lin@example.com');
    expect(h).toContain('href="/properties/RE-01?ui=next&amp;account=lin%40example.com"');
  });

  it('服務類列出，標明不計入件數', () => {
    expect(text('lin@example.com')).toContain('服務類，不計入件數');
  });

  it('沒有位置的動產不是連結，並說明', () => {
    const t = text('lin@example.com');
    expect(t).toContain('沒有位置');
    expect(t).toContain('動產沒有自己的詳情頁');
  });

  it('沒有估值、報酬率與投資建議', () => {
    for (const a of DEMO_ASSET_ACCOUNTS) {
      const t = text(a.email);
      for (const word of ['估值', '報酬率', '投資建議', '投資報酬', '收益', 'NT$', '市值']) expect(t, `${a.email} ${word}`).not.toContain(word);
    }
  });

  it('沒有資產時寫空狀態', () => {
    const empty = { total: 0, sections: [], notCounted: { retired: 0, service: 0, notEstablished: 0 } };
    const t = renderToStaticMarkup(createElement(AssetOverviewNext, { overview: empty, account: 'lin@example.com', accounts: DEMO_ASSET_ACCOUNTS })).replace(/<[^>]+>/g, '|');
    expect(t).toContain('目前沒有資產');
  });

  it('讀資料庫時沒有示範資料標示與帳號切換，並寫明健康度目前的判斷範圍', () => {
    const real = renderToStaticMarkup(createElement(AssetOverviewNext, { overview: demoAssetOverview('lin@example.com', TODAY) }));
    const t = real.replace(/<[^>]+>/g, '|').replace(/\|+/g, '|');
    expect(real).toMatch(new RegExp(`<h1[^>]*>${NAV_LABEL.overview}</h1>`));
    expect(t).not.toContain('示範資料');
    expect(real).not.toContain('aria-label="示範帳號"');
    expect(t).toContain('健康度目前依租約到期、空置與修繕判斷；租金逾期、押金結算與當事人確認的資料還沒接上。');
    // 示範資料的畫面沒有這句：那是示範資料的狀況
    expect(text('lin@example.com')).not.toContain('還沒接上');
  });
});
