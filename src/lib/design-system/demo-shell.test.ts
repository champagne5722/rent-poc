import { describe, expect, it } from 'vitest';
import { adminMenuFor } from '@/lib/nav';
import { statusPresentation } from '@/lib/status-presentation';
import { demoShellView } from './demo-shell';

// 應用組合「外框」（#1132）：示範資料。畫面由 blocks.render.test.ts 驗。
describe('外框示範', () => {
  const { title, data } = demoShellView();

  it('標題是「外框」，選單就是租賃管理業者在後台看到的那一份，不另抄', () => {
    expect(title).toBe('外框');
    expect(data.menu).toEqual(adminMenuFor('practice'));
  });

  it('選中的項目在選單裡，狀態的名稱與顏色取自狀態呈現表', () => {
    const all = [...data.menu.top, ...data.menu.groups.flatMap((g) => g.items), ...data.menu.bottom];
    expect(all.map((i) => i.key)).toContain(data.selected);
    expect(data.status).toEqual(statusPresentation('case', 'active'));
  });

  it('state 傳到示範，給報讀器的說明也寫出來；載入中與錯誤時主要動作停用', () => {
    expect(demoShellView('error').data.description).toContain('讀取失敗');
    const seen = ([undefined, 'loading', 'error', 'empty'] as const).map((state) => [demoShellView(state).data.state, demoShellView(state).data.action.disabled]);
    expect(seen).toEqual([[undefined, false], ['loading', true], ['error', true], ['empty', false]]);
  });
});
