import { describe, expect, it } from 'vitest';
import { shouldGuardLinkClick } from './leave-guard';

// 離開本頁的連結要不要攔下來提醒（#1282）：只攔一般的左鍵點擊。
// 按修飾鍵或中鍵是要在新分頁或新視窗開，這一頁留著，指派不會遺失，不攔。

const click = (over: Partial<Parameters<typeof shouldGuardLinkClick>[0]> = {}) => ({ button: 0, metaKey: false, ctrlKey: false, shiftKey: false, altKey: false, ...over });

describe('shouldGuardLinkClick', () => {
  it('一般左鍵點擊：攔', () => expect(shouldGuardLinkClick(click())).toBe(true));
  it.each(['metaKey', 'ctrlKey', 'shiftKey', 'altKey'] as const)('按 %s：不攔', (key) => expect(shouldGuardLinkClick(click({ [key]: true }))).toBe(false));
  it('中鍵與右鍵：不攔', () => {
    expect(shouldGuardLinkClick(click({ button: 1 }))).toBe(false);
    expect(shouldGuardLinkClick(click({ button: 2 }))).toBe(false);
  });
});
