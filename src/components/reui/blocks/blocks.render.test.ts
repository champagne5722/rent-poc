import { createElement, type ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import ListComposition from '@/components/design-system-settings/ListComposition';
import ShellComposition from '@/components/design-system-settings/ShellComposition';
import DashboardListTemplate from '@/components/reui/templates/DashboardListTemplate';
import { LIST_HEADING, demoListComposition } from '@/lib/design-system/demo-list';
import { demoShellView } from '@/lib/design-system/demo-shell';
import { adminMenuFor } from '@/lib/nav';

// 應用組合的 ReUI 版（#1222）：外框是 shadcn/ui 官方的 sidebar-07，資料列表照官方的 Tasks 範例（src/components/reui/blocks，ADR-0119）。
// 這裡驗結構與資料；點擊、捲動、尺寸與對齊由渲染後量測驗（e2e/flows/design-system-reui.e2e.ts）。

// ReUI 版整頁就是官方外框，自己有 SidebarProvider（後台外框在這兩頁讓出位置，src/lib/design-system/official-shell.ts）
const html = (el: ReactElement) => renderToStaticMarkup(el);
const list = (params: Record<string, string> = {}) => html(createElement(ListComposition, { params, theme: 'reui' }));
const shell = (state?: 'loading' | 'error' | 'empty') => html(createElement(ShellComposition, { theme: 'reui', state }));
/** 展示站才有的東西：使用者 2026-12-23 要這兩頁和官方一樣，不放在畫面上。 */
const SHOWCASE_ONLY = /mode-switch|應用組合|Linear 尺寸|ReUI 預設|可勾選多筆/;
/** 一個分頁的內容（tabs-content）。只有選中的分頁掛在畫面上。 */
const panels = (out: string) => out.split('data-slot="tabs-content"').slice(1);
/** 應收款項的分頁：把它排到第一個，預設就選中它。 */
const receivables = () => {
  const view = demoListComposition({ params: {} });
  const tables = view.tables ?? [];
  return panels(html(createElement(DashboardListTemplate, { ...view, tables: [tables[1], tables[0]], theme: 'reui', shell: demoShellView().previews[0] })))[0];
};
const bodyRows = (panel: string) => panel.slice(panel.indexOf('<tbody')).split('data-slot="table-row"').slice(1);
const cells = (row: string, kind: string) => [...row.matchAll(new RegExp(`data-kind="${kind}"[^>]*>(.*?)</td>`, 'g'))].map((m) => m[1].replace(/<[^>]+>/g, ''));

describe('資料列表（官方 Tasks 範例，加 Dashboard 範例的分頁籤）', () => {
  it('只掛選中的分頁（量測與報讀器只看到一張表）', () => {
    expect(panels(list()).filter((p) => p.includes('<table'))).toHaveLength(1);
  });

  it('分頁籤是合約與應收款項，各帶筆數', () => {
    const out = list();
    expect(out).toMatch(/data-slot="tabs-trigger"[^>]*>合約 <span[^>]*data-slot="badge"[^>]*>26<\/span>/);
    expect(out).toMatch(/data-slot="tabs-trigger"[^>]*>應收款項 <span[^>]*data-slot="badge"[^>]*>200<\/span>/);
  });

  it('工具列：搜尋框與複選篩選（合約有狀態與合約類型兩個，應收款項有入帳狀態一個）', () => {
    const [contracts] = panels(list());
    expect(contracts).toMatch(/<input[^>]*placeholder="物件或對象"/);
    expect(contracts.match(/data-facet="/g)).toHaveLength(2);
    expect(receivables()).toMatch(/<input[^>]*placeholder="物件或承租人"/);
    expect(receivables().match(/data-facet="/g)).toHaveLength(1);
  });

  it('合約預設依更新日期由新到舊，一頁 10 筆', () => {
    const [contracts] = panels(list());
    const rows = bodyRows(contracts);
    expect(rows).toHaveLength(10);
    expect(cells(rows[0], 'title')).toEqual(['信義路三段 120 號 5 樓']);
    const dates = rows.flatMap((r) => cells(r, 'date'));
    expect(dates).toEqual([...dates].sort().reverse());
  });

  it('應收款項先排逾期，同一個入帳狀態裡到期日由早到晚（第二順序）', () => {
    const rows = bodyRows(receivables()).map((r) => [cells(r, 'status')[0], cells(r, 'date')[0]] as const);
    expect(rows.slice(0, 5)).toEqual([
      ['逾期', '2026-11-20'],
      ['逾期', '2026-12-05'],
      ['逾期', '2026-12-10'],
      ['逾期', '2026-12-20'],
      ['部分入帳', '2026-11-10'],
    ]);
  });

  it('分頁列：每頁筆數、第幾頁、四個換頁按鈕，文字是中文', () => {
    const [contracts] = panels(list());
    expect(contracts).toContain('每頁筆數');
    expect(contracts).toMatch(/第 1 頁，共 3 頁/);
    for (const name of ['第一頁', '上一頁', '下一頁', '最後一頁']) expect(contracts).toContain(name);
  });

  it('每列只有一個連結（物件名稱），列尾有「⋯」；沒有拖曳把手與官方範例的英文', () => {
    const [contracts] = panels(list());
    for (const row of bodyRows(contracts)) {
      expect(row.match(/<a\b/g)).toHaveLength(1);
      expect(row).toMatch(/<button[^>]*aria-haspopup="menu"[\s\S]*的操作<\/span>/);
    }
    expect(contracts).not.toMatch(/拖曳|Drag|Open menu|Assign reviewer/);
  });

  it('不用切換，每列與表頭都有勾選框，分頁列寫已選幾筆', () => {
    const [contracts] = panels(list());
    expect(contracts.match(/data-slot="checkbox"/g)).toHaveLength(11);
    expect(contracts).toContain('已選 0 筆，共 26 筆');
  });

  it('表格上方有標題（h1）與一行說明；頁首的麵包屑寫選單名稱', () => {
    const out = list();
    const heading = out.slice(out.indexOf('data-slot="page-heading"'), out.indexOf('data-slot="tabs-list"'));
    expect(heading).toMatch(new RegExp(`<h1[^>]*>${LIST_HEADING.title}</h1><p[^>]*>${LIST_HEADING.description}</p>`));
    expect(out).toMatch(/data-slot="shell-header"[\s\S]*首頁<\/a>[\s\S]*data-slot="breadcrumb-page"[^>]*>案件<\/span>/);
  });

  // 主要動作照 Tasks 的 Add Task：工具列右端、「顯示欄位」的右邊；頁首只有側欄開關與麵包屑（使用者 2026-12-22）
  it('主要動作在工具列右端、顯示欄位之後；頁首沒有按鈕', () => {
    const out = list();
    const [contracts] = panels(out);
    const bar = contracts.slice(contracts.indexOf('data-slot="filter-bar"'), contracts.indexOf('<table'));
    expect(bar.indexOf('顯示欄位')).toBeGreaterThan(0);
    expect(bar).toMatch(/顯示欄位[\s\S]*<a[^>]*data-variant="default"[^>]*data-size="default"[^>]*href="[^"]+"[^>]*>建立合約<\/a>/);
    const header = out.slice(out.indexOf('data-slot="shell-header"'), out.indexOf('</header>'));
    expect(header).toContain('data-slot="sidebar-trigger"');
    expect(header).not.toContain('data-slot="button"');
    expect(out.match(/<(a|button)[^>]*data-variant="default"[^>]*data-size="default"/g)).toHaveLength(1);
  });

  it('整頁是官方外框：一個側欄、頁首與捲動區；沒有展示站的切換', () => {
    const out = list();
    expect(out.match(/data-slot="sidebar-wrapper"/g)).toHaveLength(1);
    expect(out).toMatch(/data-template="list"/);
    expect(out).not.toContain('inert');
    expect(out).not.toMatch(SHOWCASE_ONLY);
  });

  it('載入中是骨架，讀取失敗寫原因與重新載入，沒有資料寫原因；兩種時搜尋與篩選停用', () => {
    const loading = list({ state: 'loading' });
    expect(loading).toContain('data-slot="skeleton"');
    const error = list({ state: 'error' });
    expect(error).toMatch(/role="alert"[\s\S]*資料讀取失敗/);
    expect(error).toMatch(/<a href="[^"]*"[^>]*>重新載入<\/a>/);
    for (const out of [loading, error]) expect(panels(out)[0]).toMatch(/<input[^>]*\sdisabled=""/);
    expect(list({ state: 'empty' })).toContain('還沒有合約。');
  });
});

describe('外框（官方的 sidebar-07 整頁）', () => {
  it('整頁就是一個官方外框：一個側欄（貼齊、可收成圖示）、頁首、內容區與右欄，不是縮小的示範', () => {
    const out = shell();
    expect(out.match(/data-slot="sidebar-wrapper"/g)).toHaveLength(1);
    expect(out).toMatch(/data-variant="sidebar"/);
    expect(out).toMatch(/data-collapsible="(offcanvas)?"/);
    expect(out).not.toContain('inert');
    expect(out).not.toContain('data-specimen');
    for (const slot of ['shell-header', 'shell-content', 'shell-aside']) expect(out.match(new RegExp(`data-slot="${slot}"`, 'g'))).toHaveLength(1);
    expect(out).toMatch(/data-template="shell"/);
  });

  it('側欄用後台真實的選單，沒有官方範例的英文項目', () => {
    const out = shell();
    const menu = adminMenuFor('practice');
    for (const item of [...menu.top, ...menu.groups.flatMap((g) => g.items)]) expect(out).toContain(`<span>${item.label}</span>`);
    for (const group of menu.groups) expect(out).toContain(group.title);
    expect(out).not.toMatch(/Acme|Playground|Models|Documentation|Design Engineering|More/);
  });

  it('頁首依序是側欄開關、分隔線、麵包屑；內容的標題（h1）與主要按鈕在同一列；沒有官方範例的佔位內容', () => {
    const out = shell();
    const header = out.slice(out.indexOf('data-slot="shell-header"'), out.indexOf('</header>'));
    const at = ['data-slot="sidebar-trigger"', 'data-slot="separator"', 'data-slot="breadcrumb"'].map((needle) => header.indexOf(needle));
    expect(at.every((n) => n > 0)).toBe(true);
    expect([...at].sort((a, b) => a - b)).toEqual(at);
    const heading = out.slice(out.indexOf('data-slot="page-heading"'), out.indexOf('data-slot="shell-content"'));
    expect(heading).toMatch(/<h1[^>]*>王小明的租賃/);
    expect(heading).toContain('建立合約');
    expect(out).not.toMatch(/Building Your Application|Data Fetching|aspect-video/);
  });

  it('沒有展示站的切換', () => {
    expect(shell()).not.toMatch(SHOWCASE_ONLY);
  });

  it('載入中與讀取失敗時主要按鈕停用', () => {
    for (const state of ['loading', 'error'] as const) expect(shell(state)).toMatch(/data-slot="page-heading"[\s\S]*?<button[^>]*data-variant="default"[^>]*\sdisabled=""/);
    expect(shell()).not.toMatch(/<button[^>]*data-variant="default"[^>]*\sdisabled=""/);
  });

  it('沒有權限時只有原因', () => {
    const out = html(createElement(ShellComposition, { theme: 'reui', forbidden: true }));
    expect(out).toContain('平台營運者');
    expect(out).not.toContain('data-slot="shell-content"');
  });
});
