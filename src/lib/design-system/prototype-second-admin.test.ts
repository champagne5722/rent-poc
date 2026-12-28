import { describe, expect, it } from 'vitest';
import { REMINDER, secondAdminParams, secondAdminView } from './prototype-second-admin';

// 只有一位管理員的提醒的原型（#1788、ADR-0128）：四種組織狀況各出現或不出現。

const reminderOf = (state: string, screen: string, data = 'normal') => secondAdminView(secondAdminParams({ state, screen, data })).reminder;

describe('只有一位管理員的提醒（原型資料）', () => {
  it.each([
    ['one', 'invite'],
    ['two', null],
    ['no-asset', null],
    ['invited', 'invited'],
  ] as const)('%s：兩個畫面相同', (state, expected) => {
    expect(reminderOf(state, 'members')).toBe(expected);
    expect(reminderOf(state, 'todo')).toBe(expected);
  });

  it('載入中與載入失敗不出現提醒', () => {
    for (const data of ['loading', 'error']) expect(reminderOf('one', 'members', data)).toBeNull();
  });

  it('「邀請管理員」連到成員頁的邀請表單', () => {
    expect(secondAdminView(secondAdminParams({ screen: 'todo' })).inviteHref).toContain('invite=1');
  });

  it('提醒的字不寫過世與死亡', () => {
    expect(Object.values(REMINDER).join('')).not.toMatch(/過世|死亡/);
  });
});
