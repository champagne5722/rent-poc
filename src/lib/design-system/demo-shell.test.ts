import { describe, expect, it } from 'vitest';
import { adminMenuFor } from '@/lib/nav';
import { statusPresentation } from '@/lib/status-presentation';
import { demoShellView } from './demo-shell';

// 應用組合「外框」（#1132）：示範資料與動線。畫面由 ShellTemplate.render.test.ts 驗。
describe('外框示範', () => {
  const v = demoShellView();

  it('頁首是「設計系統 › 應用組合 › 外框」', () => {
    expect(v.title).toBe('外框');
    expect(v.crumb).toEqual({ label: '設計系統', href: '/settings/design-system', trail: [{ label: '應用組合', href: '/settings/design-system#single-compositions' }] });
  });

  it('同時有側欄展開與收合兩種，由上而下', () => {
    expect(v.previews.map((p) => [p.title, p.collapsed])).toEqual([['側欄展開', false], ['側欄收合', true]]);
  });

  it('選單就是租賃管理業者在後台看到的那一份，不另抄', () => {
    for (const p of v.previews) expect(p.menu).toEqual(adminMenuFor('practice'));
  });

  it('選中的項目在選單裡，狀態的名稱與顏色取自狀態呈現表', () => {
    const [p] = v.previews;
    const all = [...p.menu.top, ...p.menu.groups.flatMap((g) => g.items), ...p.menu.bottom];
    expect(all.map((i) => i.key)).toContain(p.selected);
    expect(p.status).toEqual(statusPresentation('case', 'active'));
  });

  it('兩個示範用同一份內容，只差側欄', () => {
    const strip = (p: (typeof v.previews)[number]) => ({ ...p, id: '', title: '', description: '', collapsed: false });
    expect(strip(v.previews[1])).toEqual(strip(v.previews[0]));
  });

  it('state 傳到每一個示範，給報讀器的說明也寫出來；載入中與錯誤時主要動作停用', () => {
    expect(demoShellView('error').previews[0].description).toContain('讀取失敗');
    for (const state of ['loading', 'error'] as const) for (const p of demoShellView(state).previews) expect([p.state, p.action.disabled]).toEqual([state, true]);
    for (const p of demoShellView('empty').previews) expect([p.state, p.action.disabled]).toEqual(['empty', false]);
    for (const p of v.previews) expect([p.state, p.action.disabled]).toEqual([undefined, false]);
  });
});
