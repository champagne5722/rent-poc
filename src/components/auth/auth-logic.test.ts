import { describe, expect, it } from 'vitest';
import { codeError, createSingleFlight, emailError, sendCodeOutcome, verifyOutcome } from './auth-logic';

// 登入畫面的規則（#1520）：不碰畫面，只決定「這一步要顯示什麼、要去哪裡」。API 的網址與欄位不在這裡。

describe('emailError', () => {
  it('沒填：請輸入 email；格式不對：請輸入正確的 email；正確：沒有錯誤', () => {
    expect(emailError('')).toBe('請輸入 email');
    expect(emailError('   ')).toBe('請輸入 email');
    expect(emailError('abc')).toBe('請輸入正確的 email');
    expect(emailError('a@b')).toBe('請輸入正確的 email');
    expect(emailError(' a@example.com ')).toBeNull();
  });
});

describe('codeError', () => {
  it('不足位數時回報位數，填滿是沒有錯誤', () => {
    expect(codeError('12345', 6)).toBe('請輸入 6 碼驗證碼');
    expect(codeError('', 6)).toBe('請輸入 6 碼驗證碼');
    expect(codeError('123456', 6)).toBeNull();
  });
  it('最近寄出的是 8 碼時，先前寄出的 6 碼也能送出，其他位數不行', () => {
    expect(codeError('12345678', 8)).toBeNull();
    expect(codeError('123456', 8)).toBeNull();
    expect(codeError('1234567', 8)).toBe('請輸入 8 碼驗證碼');
  });
});

describe('sendCodeOutcome', () => {
  it('成功：進入輸入驗證碼的步驟', () => {
    expect(sendCodeOutcome({ ok: true, status: 200, body: {} })).toEqual({ kind: 'sent', codeLength: 6 });
    expect(sendCodeOutcome({ ok: true, status: 200, body: { data: { codeLength: 8 } } })).toEqual({ kind: 'sent', codeLength: 8 });
  });
  it('失敗：用伺服器回的訊息；沒有訊息用預設句', () => {
    expect(sendCodeOutcome({ ok: false, status: 400, body: { error: '格式錯誤' } })).toEqual({ kind: 'error', message: '格式錯誤' });
    expect(sendCodeOutcome({ ok: false, status: 500, body: {} })).toEqual({ kind: 'error', message: '驗證碼寄送失敗，請稍後再試' });
  });
  it('寄送太頻繁（429）：依伺服器回的秒數倒數，並帶位數讓畫面能直接輸入已寄出的那一組', () => {
    expect(sendCodeOutcome({ ok: false, status: 429, body: { error: '太頻繁', retryAfterSec: 42, codeLength: 8 } })).toEqual({ kind: 'error', message: '太頻繁', retryAfterSec: 42, codeLength: 8 });
    expect(sendCodeOutcome({ ok: false, status: 400, body: { error: 'x', retryAfterSec: 42 } })).toEqual({ kind: 'error', message: 'x' });
  });
});

describe('verifyOutcome', () => {
  const ok = (redirectTo?: unknown) => ({ ok: true, status: 200, body: { data: { redirectTo } } }) as never;
  it('網址有明確的 next 時回到那裡', () => {
    expect(verifyOutcome(ok('/cases'), '/contracts')).toEqual({ kind: 'redirect', to: '/contracts' });
  });
  it('沒有 next 時依伺服器回的落點；回應沒有落點時回根目錄', () => {
    expect(verifyOutcome(ok('/cases'), '/')).toEqual({ kind: 'redirect', to: '/cases' });
    expect(verifyOutcome(ok('/login?notice=no-identity'), '/')).toEqual({ kind: 'redirect', to: '/login?notice=no-identity' });
    expect(verifyOutcome(ok(undefined), '/')).toEqual({ kind: 'redirect', to: '/' });
  });
  it('失敗：顯示伺服器的訊息，沒有訊息用預設句', () => {
    expect(verifyOutcome({ ok: false, status: 400, body: { error: '驗證碼錯誤' } }, '/')).toEqual({ kind: 'error', message: '驗證碼錯誤' });
    expect(verifyOutcome({ ok: false, status: 400, body: {} }, '/')).toEqual({ kind: 'error', message: '登入失敗，請重新輸入' });
  });
});

describe('createSingleFlight', () => {
  it('同一時間只執行一次：進行中再呼叫會被略過，結束後可以再執行', async () => {
    const flight = createSingleFlight();
    let runs = 0;
    let release: () => void = () => undefined;
    const slow = () => new Promise<void>((resolve) => { release = resolve; });
    const first = flight(async () => { runs += 1; await slow(); });
    const second = flight(async () => { runs += 1; });
    expect(await second).toBe(false);
    release();
    expect(await first).toBe(true);
    expect(await flight(async () => { runs += 1; })).toBe(true);
    expect(runs).toBe(2);
  });
  it('執行丟出例外時也會放開', async () => {
    const flight = createSingleFlight();
    await expect(flight(async () => { throw new Error('x'); })).rejects.toThrow('x');
    expect(await flight(async () => undefined)).toBe(true);
  });
});
