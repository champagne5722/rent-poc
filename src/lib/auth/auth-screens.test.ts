import { describe, expect, it } from 'vitest';
import { isAuthScreen, isConfirmLinkPage, isProxyConfirmLinkPage, isRequestLinkPage } from './auth-screens';

// 登入前的畫面不套任何殼層（MIL-103）。申請連結頁（MIL-206）屋主掃 QR code 進來時還沒登入，同樣不能套後台的側欄與頁首。

const CODE = 'a-_Z9'.repeat(8) + 'abc'; // 43 個字元

describe('申請連結頁', () => {
  it('碼是 43 個 base64url 字元的 /request/<碼> 是連結頁，也是登入前的畫面', () => {
    expect(CODE).toHaveLength(43);
    expect(isRequestLinkPage(`/request/${CODE}`)).toBe(true);
    expect(isAuthScreen(`/request/${CODE}`)).toBe(true);
  });

  // 格式不合的碼也算連結頁（MIL-263 段一）：頁面自己回「連結無效」，與查無此碼的畫面相同，不導到登入頁。
  it.each([
    '/request/short',
    `/request/${CODE}x`,
    `/request/${CODE.slice(0, 42)}!`,
    `/request/${CODE.slice(0, 42)}`,
    '/request/a',
    '/request/%E4%B8%AD%E6%96%87',
    '/request/..%2Fadmin',
  ])('%s 格式不合的碼也是連結頁，不套後台殼層', (pathname) => {
    expect(isRequestLinkPage(pathname)).toBe(true);
    expect(isAuthScreen(pathname)).toBe(true);
  });

  it.each([
    '/request',
    '/request/',
    `/request/${CODE}/`,
    `/request/${CODE}/extra`,
    '/request/short/extra',
    `/requests/${CODE}`,
    '/requests',
    '/requests/new',
  ])('%s 不是連結頁，仍套後台殼層', (pathname) => {
    expect(isRequestLinkPage(pathname)).toBe(false);
    expect(isAuthScreen(pathname)).toBe(false);
  });

  it('登入頁與 demo 驗證碼頁維持原樣', () => {
    expect(isAuthScreen('/login')).toBe(true);
    expect(isAuthScreen('/demo/otp')).toBe(true);
    expect(isAuthScreen('/properties')).toBe(false);
  });
});

// 紙本簽署的確認連結頁（MIL-248）：對方沒有帳號，打開連結時沒有登入，同樣不套後台殼層。
describe('確認連結頁', () => {
  it('碼是 43 個 base64url 字元的 /confirm/<碼> 是連結頁，也是登入前的畫面', () => {
    expect(isConfirmLinkPage(`/confirm/${CODE}`)).toBe(true);
    expect(isAuthScreen(`/confirm/${CODE}`)).toBe(true);
  });

  it.each(['/confirm/short', `/confirm/${CODE}x`, `/confirm/${CODE.slice(0, 42)}!`, '/confirm/a'])(
    '%s 格式不合的碼也是連結頁，不套後台殼層',
    (pathname) => {
      expect(isConfirmLinkPage(pathname)).toBe(true);
      expect(isAuthScreen(pathname)).toBe(true);
    },
  );

  it.each(['/confirm', '/confirm/', `/confirm/${CODE}/`, `/confirm/${CODE}/extra`, '/confirm/a/b', `/confirms/${CODE}`])(
    '%s 不是連結頁，仍套後台殼層',
    (pathname) => {
      expect(isConfirmLinkPage(pathname)).toBe(false);
      expect(isAuthScreen(pathname)).toBe(false);
    },
  );
});

// 代辦申請的確認連結頁（MIL-258）：屋主沒有帳號，打開連結時沒有登入，同樣不套後台殼層。
describe('代辦申請的確認連結頁', () => {
  it('碼是 43 個 base64url 字元的 /proxy-confirm/<碼> 是連結頁，也是登入前的畫面', () => {
    expect(isProxyConfirmLinkPage(`/proxy-confirm/${CODE}`)).toBe(true);
    expect(isAuthScreen(`/proxy-confirm/${CODE}`)).toBe(true);
  });

  it.each(['/proxy-confirm/short', `/proxy-confirm/${CODE}x`, `/proxy-confirm/${CODE.slice(0, 42)}!`, '/proxy-confirm/a'])(
    '%s 格式不合的碼也是連結頁，不套後台殼層',
    (pathname) => {
      expect(isProxyConfirmLinkPage(pathname)).toBe(true);
      expect(isAuthScreen(pathname)).toBe(true);
    },
  );

  it.each(['/proxy-confirm', '/proxy-confirm/', `/proxy-confirm/${CODE}/`, `/proxy-confirm/${CODE}/extra`, '/proxy-confirm/a/b', `/proxy-confirms/${CODE}`])(
    '%s 不是連結頁，仍套後台殼層',
    (pathname) => {
      expect(isProxyConfirmLinkPage(pathname)).toBe(false);
      expect(isAuthScreen(pathname)).toBe(false);
    },
  );
});
