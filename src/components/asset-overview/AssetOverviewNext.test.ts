// @vitest-environment node
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { EMPTY_ASSET_OVERVIEW } from '@/lib/asset-overview/facts';
import { EVERY_CASE_FACTS, ONLY_REGISTRATIONS_FACTS } from '@/lib/asset-overview/facts.fixture';
import { DEMO_ASSET_ACCOUNTS } from '@/lib/demo-seed/mock-data/asset-list-rows';
import { demoAssetOverview } from '@/lib/demo-seed/mock-data/asset-overview';
import type { AccountEmail } from '@/lib/demo-seed/mock-data/codes';
import { assetOverviewView, PROPERTY_ROW_LIMIT } from '@/lib/asset-overview/view';
import { NAV_LABEL } from '@/lib/nav/labels';
import AssetOverviewNext from './AssetOverviewNext';

// 資產總覽的畫面（#889、#828 內容第二版）：用設計系統 v2 的「總覽」頁面範本。
// 每一段回答屋主的一個問題：四個數字、要處理、簽署中、90 天內到期的租賃合約、不動產與動產。
// 事實與排序在 lib/asset-overview/facts.test.ts；畫面上的用詞有沒有登記在 lib/ui-copy/registry.guard.test.ts。
// 這裡檢查畫面把事實寫成什麼樣子，以及這個檔只選範本、不寫樣式。

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: () => undefined }) }));

const TODAY = '2026-12-17';
const htmlOf = (overview: Parameters<typeof AssetOverviewNext>[0]['overview'], canHoldAssets?: boolean) => renderToStaticMarkup(createElement(AssetOverviewNext, { overview, canHoldAssets }));
const html = (email: AccountEmail) => htmlOf(demoAssetOverview(email, TODAY));
const textOf = (h: string) => h.replace(/<[^>]+>/g, '|').replace(/\|+/g, '|');
const text = (email: AccountEmail) => textOf(html(email));
const view = (email: AccountEmail) => assetOverviewView(demoAssetOverview(email, TODAY));
const section = (v: ReturnType<typeof assetOverviewView>, id: string) => v.sections.find((s) => s.id === id)!;

describe('資產總覽', () => {
  it('頁首列只有頁面名稱，大標題在內容欄，都是選單名稱；大標題下沒有說明文字；沒有示範資料標示與示範帳號切換（#981）', () => {
    const h = html('lin@example.com');
    expect(h).toMatch(new RegExp(`<header[^>]*><span[^>]*>${NAV_LABEL.overview}</span></header>`));
    // 大標題之後直接是統計區，中間沒有說明段落
    expect(h).toMatch(new RegExp(`<h1[^>]*>${NAV_LABEL.overview}</h1><div`));
    expect(h.match(/<h1/g)).toHaveLength(1);
    expect(text('lin@example.com')).not.toContain('示範資料');
    expect(h).not.toContain('aria-label="示範帳號"');
  });

  it('最上方四個數字：出租中、空置、90 天內到期的租賃合約、修繕中', () => {
    expect(view('lin@example.com').stats).toEqual([
      { label: '出租中', value: 1, unit: '間', href: '/properties' },
      { label: '空置', value: 2, unit: '間', href: '/properties' },
      { label: '90 天內到期的租賃合約', value: 0, unit: '份' },
      { label: '修繕中', value: 1, unit: '件' },
    ]);
    const t = text('lin@example.com');
    expect(t).toMatch(/\|出租中\|1\|間\|空置\|2\|間\|90 天內到期的租賃合約\|0\|份\|修繕中\|1\|件\|/);
  });

  it('有到期的合約時，那一格連到畫面上的那一段；沒有對應列表的格子沒有連結', () => {
    const v = view('chen.ming@example.com');
    expect(v.stats[2]).toEqual({ label: '90 天內到期的租賃合約', value: 1, unit: '份', href: '#overview-ending' });
    expect(html('chen.ming@example.com')).toContain('<h2 id="overview-ending"');
    expect(v.stats[3]?.href).toBeUndefined();
  });

  it('沒有篩選、檢視分頁、顯示選項與建立動作', () => {
    const h = html('lin@example.com');
    for (const marker of ['role="tablist"', 'role="combobox"', '<button', '<input', '篩選', '顯示']) expect(h, marker).not.toContain(marker);
  });

  it('「要處理」每列是一件不動產加一個帶數字的事實，依嚴重程度排序，連到資產詳情', () => {
    const rows = section(view('lin@example.com'), 'todo').rows;
    expect(rows.map((r) => r.fact)).toEqual([
      { kind: 'vacant', days: 77, urgent: true },
      { kind: 'repair-open', days: 19, urgent: false },
      { kind: 'vacant', days: 46, urgent: false },
    ]);
    const t = text('lin@example.com');
    expect(t).toMatch(/\|要處理\|3\|/);
    for (const fact of ['空置 77 天', '報修 19 天還沒修好', '空置 46 天']) expect(t).toContain(`|${fact}|`);
    const h = html('lin@example.com');
    expect(h).toContain('href="/properties/RE-17"');
    expect(h).not.toContain('account=');
  });

  it('事實與次要欄位不會被截短，只有地址會', () => {
    const h = htmlOf(EVERY_CASE_FACTS);
    // 截短（truncate）只出現在使用者的資料與統計名稱，事實標籤與次要欄位是 shrink-0
    for (const m of h.matchAll(/<(?:span|div)[^>]*class="([^"]*\btruncate\b[^"]*)"[^>]*>/g)) expect(m[0]).toMatch(/data-copy="data"|text-xs|data-slot="page-name"/);
    expect(h).toMatch(/<span[^>]*class="[^"]*shrink-0[^"]*"[^>]*>(?:<span[^>]*><\/span>)?空置 77 天/);
  });

  it('沒有要處理的事時，那一段寫明沒有', () => {
    const v = view('huang@example.com');
    expect(section(v, 'todo')).toMatchObject({ rows: [], emptyText: '沒有要處理的事', count: 0 });
    expect(text('huang@example.com')).toContain('|要處理|0|沒有要處理的事|');
  });

  it('「簽署中」寫哪一件不動產、法定契約名稱、輪到誰簽、送簽幾天', () => {
    const t = text('chen.ming@example.com');
    expect(t).toMatch(/\|簽署中\|1\|[^|]*民生東路[^|]* › 0002 套房\|住宅租賃契約書\|待承租人簽\|3 天前送簽\|/);
    const every = textOf(htmlOf(EVERY_CASE_FACTS));
    for (const s of ['租賃住宅委託管理契約書|待委託人簽', '住宅包租契約書|待包租業簽|2 天前送簽', '房屋委託租賃契約書|待受託人簽|1 天前送簽', '住宅轉租契約書|待包租業簽|4 天前送簽', '待執業人員簽|今天送簽']) {
      expect(every).toContain(`|${s}|`);
    }
  });

  it('「90 天內到期的租賃合約」寫到期日與剩幾天，由近到遠', () => {
    expect(text('chen.ming@example.com')).toMatch(/\|90 天內到期的租賃合約\|1\|[^|]*0001 套房\|2027-01-31 到期\|剩 45 天\|/);
    const rows = section(assetOverviewView(EVERY_CASE_FACTS), 'ending').rows;
    expect(rows.map((r) => [r.details, r.trailing])).toEqual([[['2026-12-20 到期'], '今天到期'], [['2027-01-19 到期'], '剩 30 天'], [['2027-03-01 到期'], '剩 71 天']]);
  });

  it('沒有簽署中的契約、沒有快到期的合約、沒有動產時，那一段整段不出現', () => {
    const h = html('c.admin@example.com');
    const titles = [...h.matchAll(/<h2[^>]*>([^<]+)<\/h2>/g)].map((m) => m[1]);
    expect(titles).toEqual(['要處理', '不動產']);
  });

  it('「不動產」寫每件的出租狀況，連到完整的列表；登錄申請寫目前的步驟', () => {
    const v = view('chen.ming@example.com');
    const properties = section(v, 'properties');
    expect(properties.link).toEqual({ label: '查看全部', href: '/properties' });
    expect(properties.rows.map((r) => r.details)).toEqual(expect.arrayContaining([['空置'], ['出租中'], ['出租中 1 間', '空置 3 間', '簽署中']]));
    expect(text('huang@example.com')).toContain('|登錄申請|平台核對中|');
    const only = textOf(htmlOf(ONLY_REGISTRATIONS_FACTS));
    for (const step of ['待交謄本', '平台核對中', '未通過']) expect(only).toContain(`|登錄申請|${step}|`);
  });

  it(`「不動產」至多列 ${PROPERTY_ROW_LIMIT} 件，其餘寫件數；其他段全部列出`, () => {
    const h = htmlOf(EVERY_CASE_FACTS);
    const v = assetOverviewView(EVERY_CASE_FACTS);
    expect(section(v, 'properties').rows).toHaveLength(7);
    expect(textOf(h)).toContain('|另有 2 件|');
    const shown = v.sections.reduce((n, s) => n + (s.rowLimit === undefined ? s.rows.length : Math.min(s.rows.length, s.rowLimit)), 0);
    expect(h.match(/data-slot="item"/g)).toHaveLength(shown);
    for (const s of v.sections) if (s.rowLimit !== undefined) expect(s.link, `${s.id} 有列數上限就必須有去處`).toBeDefined();
  });

  it('「動產」只有件數的一列，沒有連結', () => {
    expect(section(view('lin@example.com'), 'movables').rows).toEqual([{ id: 'movables', icon: 'movable', title: '使用中', titleIsTerm: true, trailing: '7 件' }]);
    expect(text('lin@example.com')).toMatch(/\|動產\|使用中\|7 件\|$/);
  });

  it('列表的列都在 role="list" 的容器裡', () => {
    const h = htmlOf(EVERY_CASE_FACTS);
    const lists = h.match(/<div role="list"[^>]*>(?:<div role="listitem">)/g) ?? [];
    expect(lists.length).toBe(assetOverviewView(EVERY_CASE_FACTS).sections.filter((s) => s.rows.length > 0).length);
    // 每個 listitem 的前一個標籤不是 list 的開頭，就是另一個 listitem 的結尾
    expect(h.split('<div role="listitem">').slice(0, -1).every((before) => /<div role="list"[^>]*>$|<\/(?:a|div)><\/div>$/.test(before))).toBe(true);
  });

  it('捲動區能用鍵盤聚焦，名稱是頁面名稱', () => {
    expect(html('lin@example.com')).toMatch(new RegExp(`<div role="region" aria-label="${NAV_LABEL.overview}" tabindex="0" data-scroll-region="workspace"`));
  });

  it('沒有承租人姓名、估值、報酬率與投資建議', () => {
    for (const a of DEMO_ASSET_ACCOUNTS) {
      const t = text(a.email);
      for (const word of ['估值', '報酬率', '投資建議', '投資報酬', '收益', 'NT$', '市值', '先生', '小姐', '○']) expect(t, `${a.email} ${word}`).not.toContain(word);
    }
  });

  it('沒有上一版的說明與內部用詞', () => {
    for (const a of DEMO_ASSET_ACCOUNTS) {
      const t = text(a.email);
      for (const word of ['流動', '健康度', '由資料算出', '還沒接上', '不計入', '需要注意', '有風險']) expect(t, `${a.email} ${word}`).not.toContain(word);
    }
  });

  it('沒有資產時寫空狀態與去處，不顯示統計區與區段；不是屋主或業者時只寫原因', () => {
    const h = htmlOf(EMPTY_ASSET_OVERVIEW);
    expect(textOf(h)).toContain('|還沒有資產|到不動產登錄你的物件。|前往不動產|');
    expect(h).toContain('href="/properties"');
    expect(h).not.toContain('data-slot="overview-stat"');
    expect(h).not.toContain('<section');
    const other = htmlOf(EMPTY_ASSET_OVERVIEW, false);
    expect(textOf(other)).toContain('|還沒有資產|用屋主或業者的帳號登入，才看得到資產。|');
    expect(other).not.toContain('href="/properties"');
  });

  it('頁面檔只選範本並傳資料：沒有 className、style 與原生元素', () => {
    for (const file of ['src/components/asset-overview/AssetOverviewNext.tsx', 'src/app/owner/(overview)/page.tsx', 'src/app/owner/(overview)/loading.tsx']) {
      const source = readFileSync(join(process.cwd(), file), 'utf8').replace(/\/\/.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, '');
      expect(source, `${file} 有 className`).not.toMatch(/className/);
      expect(source, `${file} 有 style`).not.toMatch(/\bstyle=/);
      expect(source, `${file} 有原生元素`).not.toMatch(/<[a-z][a-z0-9]*[\s>/]/);
    }
  });

  it('範本不寫死內容欄與區段的尺寸，讀主題變數', () => {
    const theme = readFileSync(join(process.cwd(), 'src/components/reui/theme-linear.css'), 'utf8');
    for (const file of ['OverviewTemplate.tsx', 'OverviewSkeleton.tsx', 'PageFrame.tsx']) {
      const source = readFileSync(join(process.cwd(), 'src/components/reui/templates', file), 'utf8').replace(/\/\/.*$/gm, '');
      for (const hardcoded of ['max-w-240', 'px-8', 'pt-12', 'pb-8', 'min-h-7', 'mt-8', 'py-3.5']) expect(source, `${file} 寫死了 ${hardcoded}`).not.toMatch(new RegExp(`(?<![\\w-])${hardcoded.replace('.', '\\.')}(?![\\w-])`));
      for (const variable of source.match(/\(--[a-z-]+\)/g) ?? []) {
        const name = variable.slice(1, -1);
        if (name.startsWith('--content-') || name.startsWith('--section-') || name.startsWith('--stat-') || name.startsWith('--control-') || name.startsWith('--shell-')) expect(theme, `${file} 用了主題沒有定義的 ${name}`).toContain(`${name}:`);
      }
    }
  });
});
