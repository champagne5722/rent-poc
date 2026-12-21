// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { INITIAL_CORRECT_EMAIL, canSendCorrection, correctEmailReducer } from './correct-email-flow';

// 更正 Email 的兩步（#1051）：先輸入，再確認，確認後才送出。專案沒有 DOM 測試環境，步驟寫成純函式的狀態轉換。

const run = (...actions: Parameters<typeof correctEmailReducer>[1][]) => actions.reduce(correctEmailReducer, INITIAL_CORRECT_EMAIL);

describe('兩步確認', () => {
  it('輸入後進到確認；還沒輸入不能進', () => {
    expect(run({ type: 'next' }).step).toBe('edit');
    expect(run({ type: 'type', email: '   ' }, { type: 'next' }).step).toBe('edit');
    expect(run({ type: 'type', email: 'new@example.com' }, { type: 'next' }).step).toBe('confirm');
  });

  it('連按「更正」不會跳過確認：第一步按再多次，都還沒送出', () => {
    const s = run({ type: 'type', email: 'new@example.com' }, { type: 'next' }, { type: 'next' }, { type: 'next' });
    expect(s.step).toBe('confirm');
    expect(s.busy).toBe(false);
    expect(canSendCorrection(run({ type: 'type', email: 'new@example.com' }, { type: 'submit' }))).toBe(false);
  });

  it('送出只在確認那一步，而且送出中不能再送', () => {
    const confirm = run({ type: 'type', email: 'new@example.com' }, { type: 'next' });
    expect(canSendCorrection(confirm)).toBe(true);
    const sending = correctEmailReducer(confirm, { type: 'submit' });
    expect(sending.busy).toBe(true);
    expect(canSendCorrection(sending)).toBe(false);
    expect(correctEmailReducer(sending, { type: 'back' }).step).toBe('confirm');
  });

  it('返回修改：回到輸入，保留已輸入的 Email', () => {
    const s = run({ type: 'type', email: 'new@example.com' }, { type: 'next' }, { type: 'back' });
    expect(s).toMatchObject({ step: 'edit', email: 'new@example.com' });
  });
});

describe('錯誤', () => {
  it('送出失敗：回到可再送的狀態並顯示原因，仍在確認這一步', () => {
    const s = run({ type: 'type', email: 'new@example.com' }, { type: 'next' }, { type: 'submit' }, { type: 'fail', message: '這個 email 已經是案件的有效成員' });
    expect(s).toMatchObject({ step: 'confirm', busy: false, error: '這個 email 已經是案件的有效成員' });
    expect(canSendCorrection(s)).toBe(true);
  });

  it('改了 Email 之後舊的錯誤就清掉（aria-invalid 跟著錯誤狀態）', () => {
    const failed = run({ type: 'type', email: 'a@b.co' }, { type: 'next' }, { type: 'submit' }, { type: 'fail', message: '新的 email 與目前相同' }, { type: 'back' });
    expect(failed.error).not.toBeNull();
    const retyped = correctEmailReducer(failed, { type: 'type', email: 'c@d.co' });
    expect(retyped.error).toBeNull();
    expect(retyped.email).toBe('c@d.co');
  });

  it('送出中不能改 Email', () => {
    const sending = run({ type: 'type', email: 'a@b.co' }, { type: 'next' }, { type: 'submit' });
    expect(correctEmailReducer(sending, { type: 'type', email: 'x@y.co' }).email).toBe('a@b.co');
  });
});
