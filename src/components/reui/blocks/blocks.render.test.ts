import { createElement, type ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import ListComposition from '@/components/design-system-settings/ListComposition';
import ShellComposition from '@/components/design-system-settings/ShellComposition';
import { sidebarFromPreview } from '@/components/reui/blocks/dashboard-01/dashboard-shell';
import DashboardListTemplate from '@/components/reui/templates/DashboardListTemplate';
import { demoListComposition } from '@/lib/design-system/demo-list';
import { demoShellView } from '@/lib/design-system/demo-shell';
import { adminMenuFor } from '@/lib/nav';

// 應用組合的 ReUI 版（#1222）：外框與資料列表改用 shadcn/ui 官方的 dashboard-01 與 Tasks 原始碼（src/components/reui/blocks）。
// 這裡驗結構與資料；點擊、捲動、尺寸與對齊由渲染後量測驗（e2e/flows/design-system-reui.e2e.ts）。

// ReUI 版整頁就是官方外框，自己有 SidebarProvider（後台外框在這兩頁讓出位置，src/lib/design-system/official-shell.ts）
const html = (el: ReactElement) => renderToStaticMarkup(el);
const list = (params: Record<string, string> = {}) => html(createElement(ListComposition, { params, theme: 'reui' }));
const shell = (state?: 'loading' | 'error' | 'empty') => html(createElement(ShellComposition, { theme: 'reui', state }));
/** 一個分頁的內容（tabs-content）。只有選中的分頁掛在畫面上。 */
const panels = (out: string) => out.split('data-slot="tabs-content"').slice(1);
/** 應收款項的分頁：把它排到第一個，預設就選中它。 */
const receivables = () => {
  const view = demoListComposition({ params: {} });
  const tables = view.tables ?? [];
  return panels(html(createElement(DashboardListTemplate, { ...view, tables: [tables[1], tables[0]], theme: 'reui', sidebar: sidebarFromPreview(demoShellView().previews[0]) })))[0];
};
const bodyRows = (panel: string) => panel.slice(panel.indexOf('<tbody')).split('data-slot="table-row"').slice(1);
const cells = (row: string, kind: string) => [...row.matchAll(new RegExp(`data-kind="${kind}"[^>]*>(.*?)</td>`, 'g'))].map((m) => m[1].replace(/<[^>]+>/g, ''));

describe('資料列表（dashboard-01 的 data-table 加 Tasks 的工具列）', () => {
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

  it('每列只有一個連結（物件名稱），沒有拖曳把手與列內選單', () => {
    const [contracts] = panels(list());
    for (const row of bodyRows(contracts)) expect(row.match(/<a\b/g)).toHaveLength(1);
    expect(contracts).not.toMatch(/拖曳|Drag|Open menu|Assign reviewer/);
  });

  it('一般模式沒有勾選欄；可勾選多筆時每列有勾選框，分頁列寫已選幾筆', () => {
    expect(panels(list())[0]).not.toContain('data-slot="checkbox"');
    const [multi] = panels(list({ select: 'multi' }));
    expect(multi.match(/data-slot="checkbox"/g)).toHaveLength(11);
    expect(multi).toContain('已選 0 筆，共 26 筆');
  });

  // 主要動作照 Tasks 的 Add Task：工具列右端、「顯示欄位」的右邊，size="sm"；頁首只有標題（使用者 2026-12-22）
  it('主要動作在工具列右端、顯示欄位之後；頁首沒有按鈕', () => {
    const out = list();
    const [contracts] = panels(out);
    const bar = contracts.slice(contracts.indexOf('data-slot="filter-bar"'), contracts.indexOf('<table'));
    expect(bar.indexOf('顯示欄位')).toBeGreaterThan(0);
    expect(bar).toMatch(/顯示欄位[\s\S]*<a[^>]*data-variant="default"[^>]*data-size="sm"[^>]*href="[^"]+"[^>]*>建立合約<\/a>/);
    const header = out.slice(out.indexOf('data-slot="shell-header"'), out.indexOf('</header>'));
    expect(header).toContain('<h1');
    expect(header).not.toContain('data-slot="button"');
    expect(out.match(/cn-button-variant-default/g)).toHaveLength(1);
  });

  it('整頁是官方外框：一個側欄、頁首與捲動區；尺寸與勾選方式的切換在內容最下面', () => {
    const out = list();
    expect(out.match(/data-slot="sidebar-wrapper"/g)).toHaveLength(1);
    expect(out).toMatch(/data-template="list"/);
    expect(out).not.toContain('inert');
    const bar = out.slice(out.indexOf('data-slot="showcase-bar"'));
    expect(out.indexOf('data-slot="showcase-bar"')).toBeGreaterThan(out.indexOf('data-slot="list-footer"'));
    for (const text of ['設計系統', '應用組合', 'Linear 尺寸', 'ReUI 預設', '一般', '可勾選多筆']) expect(bar).toContain(text);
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

describe('外框（dashboard-01 整頁）', () => {
  it('整頁就是一個官方外框：一個側欄（inset、offcanvas）、頁首、內容區與右欄，不是縮小的示範', () => {
    const out = shell();
    expect(out.match(/data-slot="sidebar-wrapper"/g)).toHaveLength(1);
    expect(out).toMatch(/data-variant="inset"/);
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
    expect(out).not.toMatch(/Acme|Dashboard|Lifecycle|Quick Create|Get Help|Documents/);
  });

  it('頁首依序是側欄開關、分隔線、標題（h1）、主要按鈕；沒有統計卡與圖表', () => {
    const out = shell();
    const header = out.slice(out.indexOf('data-slot="shell-header"'), out.indexOf('</header>'));
    const at = ['data-slot="sidebar-trigger"', 'data-slot="separator"', '<h1', 'data-variant="default"'].map((needle) => header.indexOf(needle));
    expect(at.every((n) => n > 0)).toBe(true);
    expect([...at].sort((a, b) => a - b)).toEqual(at);
    expect(header).toContain('王小明的租賃');
    expect(header).toContain('建立合約');
    expect(out).not.toMatch(/Total Revenue|Total Visitors|recharts/);
  });

  it('回設計系統的路與尺寸切換在內容最下面', () => {
    const out = shell();
    const bar = out.slice(out.indexOf('data-slot="showcase-bar"'));
    expect(out.indexOf('data-slot="showcase-bar"')).toBeGreaterThan(out.indexOf('data-slot="shell-aside"'));
    expect(bar).toMatch(/<a[^>]*href="\/settings\/design-system"[^>]*>設計系統<\/a>/);
    for (const text of ['Linear 尺寸', 'ReUI 預設']) expect(bar).toContain(text);
  });

  it('載入中與讀取失敗時主要按鈕停用', () => {
    for (const state of ['loading', 'error'] as const) expect(shell(state)).toMatch(/data-slot="shell-header"[\s\S]*?<button[^>]*data-variant="default"[^>]*\sdisabled=""/);
    expect(shell()).not.toMatch(/<button[^>]*data-variant="default"[^>]*\sdisabled=""/);
  });

  it('沒有權限時只有原因', () => {
    const out = html(createElement(ShellComposition, { theme: 'reui', forbidden: true }));
    expect(out).toContain('平台營運者');
    expect(out).not.toContain('data-slot="shell-content"');
  });
});
