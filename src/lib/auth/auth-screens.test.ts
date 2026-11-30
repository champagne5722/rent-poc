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

  it.each([
    '/request',
    '/request/',
    '/request/short',
    `/request/${CODE}x`,
    `/request/${CODE}/`,
    `/request/${CODE}/extra`,
    `/requests/${CODE}`,
    '/requests',
    '/requests/new',
    `/request/${CODE.slice(0, 42)}!`,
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

  it.each(['/confirm', '/confirm/', '/confirm/short', `/confirm/${CODE}x`, `/confirm/${CODE}/`, `/confirm/${CODE}/extra`, `/confirms/${CODE}`])(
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

  it.each(['/proxy-confirm', '/proxy-confirm/', '/proxy-confirm/short', `/proxy-confirm/${CODE}x`, `/proxy-confirm/${CODE}/`, `/proxy-confirm/${CODE}/extra`, `/proxy-confirms/${CODE}`])(
    '%s 不是連結頁，仍套後台殼層',
    (pathname) => {
      expect(isProxyConfirmLinkPage(pathname)).toBe(false);
      expect(isAuthScreen(pathname)).toBe(false);
    },
  );
});
