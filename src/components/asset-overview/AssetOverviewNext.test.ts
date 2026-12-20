// @vitest-environment node
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { DEMO_ASSET_ACCOUNTS } from '@/lib/demo-seed/mock-data/asset-list-rows';
import { demoAssetOverview } from '@/lib/demo-seed/mock-data/asset-overview';
import type { AccountEmail } from '@/lib/demo-seed/mock-data/codes';
import { assetOverviewView } from '@/lib/asset-overview/view';
import { NAV_LABEL } from '@/lib/nav/labels';
import AssetOverviewNext from './AssetOverviewNext';

// 資產總覽的畫面（#889）：用設計系統 v2 的「總覽」頁面範本。件數與連結在 derive.test.ts 與 asset-overview.test.ts，
// 這裡檢查畫面有沒有把它們寫出來，以及這個檔只選範本、不寫樣式。

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: () => undefined }) }));

const TODAY = '2026-12-17';
const html = (email: AccountEmail) => renderToStaticMarkup(createElement(AssetOverviewNext, { overview: demoAssetOverview(email, TODAY) }));
const text = (email: AccountEmail) => html(email).replace(/<[^>]+>/g, '|').replace(/\|+/g, '|');

describe('資產總覽', () => {
  it('頁首列只有頁面名稱，大標題在內容欄，都是選單名稱；沒有示範資料標示與示範帳號切換（#981）', () => {
    const h = html('lin@example.com');
    expect(h).toMatch(new RegExp(`<header[^>]*><span[^>]*>${NAV_LABEL.overview}</span></header>`));
    expect(h).toMatch(new RegExp(`<h1[^>]*>${NAV_LABEL.overview}</h1>`));
    expect(h.match(/<h1/g)).toHaveLength(1);
    expect(text('lin@example.com')).not.toContain('示範資料');
    expect(h).not.toContain('aria-label="示範帳號"');
  });

  it('統計區至多四格，只放件數：總數、不動產、動產、需要注意', () => {
    const view = assetOverviewView(demoAssetOverview('lin@example.com', TODAY));
    expect(view.stats).toEqual([
      { label: '資產總數', value: 10, unit: '件' },
      { label: '不動產', value: 3, unit: '件' },
      { label: '動產', value: 7, unit: '件' },
      { label: '需要注意', value: 3, unit: '件' },
    ]);
    const t = text('lin@example.com');
    expect(t).toMatch(/資產總數\|10\|件/);
    expect(t).toMatch(/\|不動產\|3\|件/);
    expect(t).toMatch(/\|動產\|7\|件/);
  });

  it('沒有篩選、檢視分頁、顯示選項與建立動作', () => {
    const h = html('lin@example.com');
    for (const marker of ['role="tablist"', 'role="combobox"', '<button', '<input', '篩選', '顯示']) expect(h, marker).not.toContain(marker);
  });

  it('說明哪些不計入', () => {
    expect(text('lin@example.com')).toContain('不計入：不再使用的動產 2 件、服務 2 項');
    expect(text('huang@example.com')).toContain('尚未成立的登錄申請 1 件');
    expect(text('c.admin@example.com')).not.toContain('不計入');
  });

  it('「需要注意」列出有風險與需要注意的不動產，寫健康度與原因，連到資產詳情', () => {
    const view = assetOverviewView(demoAssetOverview('lin@example.com', TODAY));
    const attention = view.sections.find((s) => s.id === 'attention');
    expect(attention?.rows.map((r) => r.badge?.label)).toEqual(['有風險', '需要注意', '需要注意']);
    expect(attention?.link).toEqual({ label: '在不動產查看', href: '/properties' });
    const t = text('lin@example.com');
    expect(t).toContain('有風險');
    expect(t).toContain('租賃單位空置超過 60 天（空置 77 天）');
    const h = html('lin@example.com');
    expect(h).toContain('href="/properties/RE-01"');
    expect(h).not.toContain('account=');
  });

  it('沒有需要注意的不動產時，那一段寫明沒有', () => {
    const quiet = DEMO_ASSET_ACCOUNTS.map((a) => assetOverviewView(demoAssetOverview(a.email, TODAY))).find(
      (v) => !v.empty && v.sections.find((s) => s.id === 'attention')?.rows.length === 0,
    );
    if (!quiet) return;
    expect(quiet.sections.find((s) => s.id === 'attention')?.emptyText).toBe('沒有需要注意的不動產。');
  });

  it('「進行中的流動」只列有進行中案件的資產，寫案件種類與狀態', () => {
    const view = assetOverviewView(demoAssetOverview('lin@example.com', TODAY));
    const flows = view.sections.find((s) => s.id === 'flows');
    expect(flows?.rows.length).toBeGreaterThan(0);
    for (const row of flows?.rows ?? []) expect(row.meta).not.toBe('沒有進行中的案件');
    expect(text('chen.ming@example.com')).toContain('出租中 1・招租中 3');
  });

  it('「依分類」有不動產與動產的小計，不動產連到列表', () => {
    const view = assetOverviewView(demoAssetOverview('lin@example.com', TODAY));
    expect(view.sections.find((s) => s.id === 'categories')?.rows).toEqual([
      { id: 'property', icon: 'property', title: '不動產', href: '/properties', trailing: '3 件' },
      { id: 'movable', icon: 'movable', title: '動產', href: null, trailing: '7 件' },
    ]);
  });

  it('每段至多五列', () => {
    for (const a of DEMO_ASSET_ACCOUNTS) {
      const rows = html(a.email).match(/data-slot="item"/g) ?? [];
      const sections = assetOverviewView(demoAssetOverview(a.email, TODAY)).sections;
      expect(rows.length, a.email).toBe(sections.reduce((n, s) => n + Math.min(s.rows.length, 5), 0));
    }
  });

  it('沒有估值、報酬率與投資建議', () => {
    for (const a of DEMO_ASSET_ACCOUNTS) {
      const t = text(a.email);
      for (const word of ['估值', '報酬率', '投資建議', '投資報酬', '收益', 'NT$', '市值']) expect(t, `${a.email} ${word}`).not.toContain(word);
    }
  });

  it('沒有資產時寫空狀態，不顯示統計區與區段', () => {
    const empty = { total: 0, sections: [], notCounted: { retired: 0, service: 0, notEstablished: 0 } };
    const h = renderToStaticMarkup(createElement(AssetOverviewNext, { overview: empty }));
    expect(h.replace(/<[^>]+>/g, '|')).toContain('目前沒有資產');
    expect(h).not.toContain('data-slot="overview-stat"');
    expect(h).not.toContain('<section');
  });

  it('寫明健康度目前的判斷範圍，示範站與正式站相同（#981）', () => {
    const t = text('lin@example.com');
    expect(t).toContain('健康度目前依租約到期、空置與修繕判斷；租金逾期、押金結算與當事人確認的資料還沒接上。');
  });

  it('頁面檔只選範本並傳資料：沒有 className、style 與原生元素', () => {
    for (const file of ['src/components/asset-overview/AssetOverviewNext.tsx', 'src/app/owner/(overview)/page.tsx', 'src/app/owner/(overview)/loading.tsx']) {
      const source = readFileSync(join(process.cwd(), file), 'utf8').replace(/\/\/.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, '');
      expect(source, `${file} 有 className`).not.toMatch(/className/);
      expect(source, `${file} 有 style`).not.toMatch(/\bstyle=/);
      expect(source, `${file} 有原生元素`).not.toMatch(/<[a-z][a-z0-9]*[\s>/]/);
    }
  });
});
