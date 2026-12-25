import { readFileSync } from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { SidebarProvider } from '@/components/reui/ui/sidebar';
import { MENU_ICON_NAMES } from '@/components/reui/showcase/ShellPreview';
import { demoShellView } from '@/lib/design-system/demo-shell';
import type { DemoState } from '@/lib/design-system/demo-state';
import { adminMenuFor } from '@/lib/nav';
import ShellTemplate from './ShellTemplate';

// 外框示範（#1132）的結構。側欄元件要讀外框提供的側欄狀態（AppShell 的 SidebarProvider），測試自己包一層。
const html = (over: Partial<Parameters<typeof ShellTemplate>[0]> = {}, state?: DemoState) =>
  renderToStaticMarkup(createElement(SidebarProvider, null, createElement(ShellTemplate, { ...demoShellView(state), theme: 'reui', ...over })));
/** 每一個示範的 HTML（到下一個示範之前）。 */
const previews = (out: string) => out.split('data-specimen="shell"').slice(1);

describe('外框示範的結構', () => {
  it('兩個示範都看得到側欄、頁首、內容區、右欄', () => {
    const parts = previews(html());
    expect(parts).toHaveLength(2);
    for (const part of parts) for (const slot of ['sidebar', 'shell-header', 'shell-content', 'shell-aside']) expect(part, slot).toContain(`data-slot="${slot}"`);
  });

  it('頁首依序是側欄開關、分隔線、麵包屑、主要按鈕', () => {
    for (const part of previews(html())) {
      const at = ['aria-label="收合或展開側欄"', 'data-slot="separator"', 'data-slot="breadcrumb"', 'data-variant="default"'].map((s) => part.indexOf(s, part.indexOf('data-slot="shell-header"')));
      expect(at.every((n) => n > 0)).toBe(true);
      expect([...at].sort((a, b) => a - b)).toEqual(at);
    }
  });

  it('側欄有組織名稱、選單的每一項與底部的設定', () => {
    const menu = adminMenuFor('practice');
    for (const part of previews(html())) {
      const side = part.slice(0, part.indexOf('data-slot="shell-header"'));
      for (const text of ['安心租賃管理', ...menu.top.map((i) => i.label), ...menu.groups.flatMap((g) => [g.title, ...g.items.map((i) => i.label)]), '設定']) expect(side).toContain(text);
      expect(side.match(/data-active="true"/g)).toHaveLength(1);
    }
  });

  it('只有第二個示範收合成圖示', () => {
    expect(html().match(/data-collapsible="icon"/g)).toHaveLength(1);
    expect(previews(html())[1]).toContain('data-collapsible="icon"');
  });

  it('整塊示範不能操作（inert），沒有第二層 SidebarProvider，也沒有第二個 main', () => {
    const out = html();
    expect(out.match(/inert=""/g)).toHaveLength(2);
    expect(out.match(/data-slot="sidebar-wrapper"/g)).toHaveLength(1);
    expect(out).not.toContain('<main');
    expect(readFileSync('src/components/reui/showcase/ShellPreview.tsx', 'utf8').replace(/\/\/.*$/gm, '')).not.toContain('SidebarProvider');
  });

  it('示範以外沒有主要按鈕', () => {
    expect(html().match(/data-variant="default"/g)).toHaveLength(2);
  });

  it('載入中是骨架、錯誤寫原因、空寫下一步；載入中與錯誤時主要按鈕停用', () => {
    expect(html({}, 'loading')).toContain('data-slot="skeleton"');
    expect(html({}, 'loading')).toMatch(/data-variant="default"[^>]*disabled=""|disabled=""[^>]*data-variant="default"/);
    expect(html({}, 'error')).toContain('data-slot="alert"');
    expect(html({}, 'empty')).toContain('data-slot="empty"');
    expect(html()).not.toMatch(/data-slot="(skeleton|alert|empty)"/);
  });

  it('示範不能操作，另有一句給報讀器的說明', () => {
    expect(html()).toMatch(/<p class="sr-only">側欄收合時的外框：側欄、頁首、內容區與右欄。<\/p>/);
  });

  it('沒有權限時只有原因', () => {
    const out = html({ notice: '只有平台營運者能開啟' });
    expect(out).toContain('只有平台營運者能開啟');
    expect(previews(out)).toHaveLength(0);
  });

  it('選單圖示和後台側欄同一組：每個選單項目都有圖示，圖示名稱與 AdminSidebar 的對照相同', () => {
    const source = readFileSync('src/components/shell/AdminSidebar.tsx', 'utf8');
    const block = source.slice(source.indexOf('const MENU_ICONS'), source.indexOf('};', source.indexOf('const MENU_ICONS')));
    const real = Object.fromEntries([...block.matchAll(/^\s+'?([\w-]+)'?: (\w+),$/gm)].map((m) => [m[1], m[2]]));
    expect(Object.keys(real).length).toBeGreaterThan(5);
    // 營運者的選單也要有圖示：設計系統展示站的總覽用真實的選單（#1633）
    for (const menu of [adminMenuFor('practice'), adminMenuFor('operator')]) {
      for (const item of [...menu.top, ...menu.groups.flatMap((g) => g.items)]) expect(MENU_ICON_NAMES[item.key], item.key).toBe(real[item.key]);
    }
  });
});
