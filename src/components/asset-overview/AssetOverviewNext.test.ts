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
import type { OverviewCountRow, OverviewItemRow, OverviewRowData } from '@/components/reui/templates/OverviewTemplate';
import { assetOverviewView } from '@/lib/asset-overview/view';
import { NAV_LABEL } from '@/lib/nav/labels';
import AssetOverviewNext from './AssetOverviewNext';

// 資產總覽的畫面（#889、#828 內容第三版）：用設計系統 v2 的「總覽」頁面範本，從整個資產管理的角度看。
// 由上而下：四個數字（不動產、動產、服務、修繕中）、要處理、不動產、動產、服務、修繕中、合約。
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
const items = (rows: readonly OverviewRowData[]) => rows.filter((r): r is OverviewItemRow => r.kind !== 'count');
const counts = (rows: readonly OverviewRowData[]) => rows.filter((r): r is OverviewCountRow => r.kind === 'count').map((r) => `${r.label} ${r.value} ${r.unit}`);
const titlesOf = (h: string) => [...h.matchAll(/<h2[^>]*>([^<]+)<\/h2>/g)].map((m) => m[1]);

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

  it('最上方四個數字：不動產、動產、服務、修繕中；數字是 0 的格照樣顯示', () => {
    expect(view('lin@example.com').stats).toEqual([
      { label: '不動產', value: 3, unit: '件', href: '/properties' },
      { label: '動產', value: 7, unit: '件' },
      { label: '服務', value: 2, unit: '項' },
      { label: '修繕中', value: 1, unit: '件' },
    ]);
    expect(text('lin@example.com')).toMatch(/\|不動產\|3\|件\|動產\|7\|件\|服務\|2\|項\|修繕中\|1\|件\|/);
    expect(text('c.admin@example.com')).toMatch(/\|不動產\|5\|件\|動產\|0\|件\|服務\|0\|項\|修繕中\|0\|件\|/);
  });

  it('只有不動產那一格有連結：動產、服務與修繕沒有自己的網址', () => {
    const h = html('lin@example.com');
    expect(h.match(/<a[^>]*data-slot="overview-stat"/g)).toHaveLength(1);
    expect(h).toMatch(/<a[^>]*href="\/properties"[^>]*data-slot="overview-stat"|<a[^>]*data-slot="overview-stat"[^>]*href="\/properties"/);
  });

  it('區段的順序：要處理、不動產、動產、服務、修繕中、合約', () => {
    expect(titlesOf(html('lin@example.com'))).toEqual(['要處理', '不動產', '動產', '服務', '修繕中', '合約']);
    expect(titlesOf(htmlOf(EVERY_CASE_FACTS))).toEqual(['要處理', '不動產', '動產', '服務', '修繕中', '合約']);
  });

  it('沒有篩選、檢視分頁、顯示選項與建立動作', () => {
    const h = html('lin@example.com');
    for (const marker of ['role="tablist"', 'role="combobox"', '<button', '<input', '篩選', '顯示']) expect(h, marker).not.toContain(marker);
  });

  it('「要處理」三類資產混排：每列是資產名稱、類別、一個帶天數的事實，依嚴重程度排序', () => {
    const rows = items(section(view('lin@example.com'), 'todo').rows);
    expect(rows.map((r) => [r.details, r.fact])).toEqual([
      [['不動產'], { kind: 'vacant', days: 77, urgent: true }],
      [['動產'], { kind: 'repair-open', days: 19, urgent: false }],
      [['不動產'], { kind: 'vacant', days: 46, urgent: false }],
    ]);
    const t = text('lin@example.com');
    expect(t).toMatch(/\|要處理\|3\|/);
    for (const row of ['不動產|空置 77 天', '變頻冷氣 2.8kW，臺北市大安區和平東路二段（示範）18 號 5 樓|動產|報修 19 天還沒修好', '不動產|空置 46 天']) expect(t).toContain(`|${row}|`);
    const h = html('lin@example.com');
    expect(h).toContain('href="/properties/RE-17"');
    expect(h).not.toContain('account=');
  });

  it('「要處理」的登錄申請：待交謄本與未通過的帶申請到今天的天數', () => {
    const t = textOf(htmlOf(ONLY_REGISTRATIONS_FACTS));
    expect(t).toMatch(/\|要處理\|2\|[^|]*9 號\|不動產\|登錄申請已 9 天，未通過\|[^|]*7 號\|不動產\|登錄申請已 6 天，待交謄本\|/);
  });

  it('事實與次要欄位不會被截短，只有使用者的資料會', () => {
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

  it('「不動產」寫出租中、空置、委託業者管理、登錄申請各有幾件，連到完整的列表；是 0 的列照樣顯示', () => {
    const properties = section(view('chen.ming@example.com'), 'properties');
    expect(properties.link).toEqual({ label: '查看全部', href: '/properties' });
    expect(properties.count).toBe(3);
    expect(counts(properties.rows)).toEqual(['出租中 2 間', '空置 4 間', '委託業者管理 2 件', '登錄申請 0 件']);
    expect(text('huang@example.com')).toContain('|不動產|3|查看全部|出租中|1 間|空置|1 間|委託業者管理|0 件|登錄申請|1 件|');
  });

  it('「動產」寫放在與沒有放在租賃單位裡的件數，再依類別列件數；沒有連結', () => {
    const movables = section(view('lin@example.com'), 'movables');
    expect(movables.link).toBeUndefined();
    expect(counts(movables.rows)).toEqual(['放在租賃單位裡 5 件', '沒有放在租賃單位裡 2 件', '家電 5 件', '車輛 1 件', '珠寶 1 件']);
    expect(text('lin@example.com')).toContain('|動產|7|放在租賃單位裡|5 件|沒有放在租賃單位裡|2 件|家電|5 件|車輛|1 件|珠寶|1 件|');
  });

  it('「服務」依種類列項數', () => {
    const services = section(view('lin@example.com'), 'services');
    expect(services.link).toBeUndefined();
    expect(counts(services.rows)).toEqual(['第四台 1 項', '網路 1 項']);
  });

  it('類別與種類的名稱是組織自己的資料，標成使用者的資料；狀態的名稱是畫面的用詞', () => {
    const h = html('lin@example.com');
    expect(h).toMatch(/<div[^>]*data-copy="data"[^>]*>家電<\/div>/);
    expect(h).toMatch(/<div[^>]*>出租中<\/div>/);
    expect(h).not.toMatch(/<div[^>]*data-copy="data"[^>]*>出租中<\/div>/);
  });

  it('「修繕中」物件與動產一起列，報修最久的在前，寫報修幾天', () => {
    const rows = items(section(assetOverviewView(EVERY_CASE_FACTS), 'repairs').rows);
    expect(rows.map((r) => [r.details, r.trailing])).toEqual([[['動產'], '報修 20 天'], [['不動產'], '報修 16 天'], [['不動產'], '報修 3 天'], [['動產'], '今天報修']]);
    expect(text('lin@example.com')).toContain('|修繕中|1|變頻冷氣 2.8kW，臺北市大安區和平東路二段（示範）18 號 5 樓|動產|報修 19 天|');
    expect(text('chen.ming@example.com')).toMatch(/\|修繕中\|1\|[^|]*中正路[^|]*\|不動產\|報修 3 天\|/);
  });

  it('「合約」先寫生效中的份數，再列簽署中的（法定契約名稱、輪到誰簽、送簽幾天）與 90 天內到期的（到期日、剩幾天）', () => {
    const t = text('chen.ming@example.com');
    expect(t).toMatch(/\|合約\|7\|生效中\|6 份\|[^|]*民生東路[^|]* › 0002 套房\|住宅租賃契約書\|待承租人簽\|3 天前送簽\|[^|]*0001 套房\|住宅租賃契約書\|2027-01-31 到期\|剩 45 天\|/);
    const every = textOf(htmlOf(EVERY_CASE_FACTS));
    for (const s of ['租賃住宅委託管理契約書|待委託人簽', '住宅包租契約書|待包租業簽|2 天前送簽', '房屋委託租賃契約書|待受託人簽|1 天前送簽', '住宅轉租契約書|待包租業簽|4 天前送簽', '待執業人員簽|今天送簽']) {
      expect(every).toContain(`|${s}|`);
    }
    const rows = items(section(assetOverviewView(EVERY_CASE_FACTS), 'contracts').rows).filter((r) => r.id.startsWith('ending-'));
    expect(rows.map((r) => [r.details, r.trailing])).toEqual([
      [['住宅轉租契約書', '2026-12-20 到期'], '今天到期'],
      [['住宅租賃契約書', '2027-01-19 到期'], '剩 30 天'],
      [['住宅包租契約書', '2027-03-01 到期'], '剩 71 天'],
    ]);
  });

  it('沒有列的段整段不出現：沒有動產、服務、修繕與合約時只有要處理與不動產', () => {
    expect(titlesOf(html('e.partner1@example.com'))).toEqual(['要處理', '不動產', '動產']);
    expect(titlesOf(html('c.admin@example.com'))).toEqual(['要處理', '不動產', '合約']);
    const onlyMovable = htmlOf({ properties: [], activeContracts: 0, movables: [{ id: 'm', title: '書桌', category: '家具', kind: '書桌', nature: 'physical', inUnit: false, place: null, repairs: [] }] });
    expect(titlesOf(onlyMovable)).toEqual(['要處理', '動產']);
  });

  it('每一列都畫出來，沒有列數上限', () => {
    const h = htmlOf(EVERY_CASE_FACTS);
    const v = assetOverviewView(EVERY_CASE_FACTS);
    expect(h.match(/data-slot="item"/g)).toHaveLength(v.sections.reduce((n, s) => n + s.rows.length, 0));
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
