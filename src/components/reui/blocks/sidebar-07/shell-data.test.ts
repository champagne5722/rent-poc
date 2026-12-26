import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { adminMenuFor } from '@/lib/nav';
import { MENU_ICON_NAMES } from './shell-data';

describe('官方外框的選單圖示', () => {
  it('和後台側欄同一組：每個選單項目都有圖示，圖示名稱與 AdminSidebar 的對照相同', () => {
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
