import { describe, expect, it } from 'vitest';
import { decideSessionGate, isSessionExemptPath } from './session-gate';

describe('decideSessionGate（proxy 的樂觀檢查：只看 cookie 在不在）', () => {
  it.each(['/', '/properties', '/contracts/new', '/owner', '/owner/cases/abc', '/api/properties', '/api/contracts/abc'])(
    '%s 沒有 cookie 時擋下',
    (pathname) => {
      expect(decideSessionGate({ pathname, hasSessionCookie: false })).not.toBe('allow');
    },
  );

  it('頁面導向登入，API 回 401', () => {
    expect(decideSessionGate({ pathname: '/properties', hasSessionCookie: false })).toBe('redirect_login');
    expect(decideSessionGate({ pathname: '/api/properties', hasSessionCookie: false })).toBe('unauthorized');
  });

  it('有 cookie 就放行，真正的驗證在 requestContext()', () => {
    expect(decideSessionGate({ pathname: '/properties', hasSessionCookie: true })).toBe('allow');
    expect(decideSessionGate({ pathname: '/api/properties', hasSessionCookie: true })).toBe('allow');
  });

  it.each([
    '/login',
    '/api/auth/otp',
    '/api/auth/verify',
    '/api/auth/logout',
    '/demo/otp',
    '/api/health',
    '/api/webhooks/dottedsign',
    '/api/internal/jobs/drain-outbox',
    '/api/internal/jobs/scan-timers',
    `/api/mandate-requests/link/${'A'.repeat(43)}`,
    `/request/${'a-_Z9'.repeat(8)}abc`,
    `/confirm/${'a-_Z9'.repeat(8)}abc`,
    `/api/paper-confirm/${'A'.repeat(43)}`,
    `/api/paper-confirm/${'A'.repeat(43)}/confirm`,
    `/api/paper-confirm/${'A'.repeat(43)}/decline`,
    `/api/paper-confirm/${'A'.repeat(43)}/scan`,
    `/proxy-confirm/${'a-_Z9'.repeat(8)}abc`,
    `/api/proxy-confirm/${'A'.repeat(43)}`,
    `/api/proxy-confirm/${'A'.repeat(43)}/confirm`,
    `/api/proxy-confirm/${'A'.repeat(43)}/decline`,
    `/api/proxy-confirm/${'A'.repeat(43)}/contact`,
    `/sublease-consent/${'a-_Z9'.repeat(8)}abc`,
    `/api/sublease-consent/${'A'.repeat(43)}`,
    `/api/sublease-consent/${'A'.repeat(43)}/file`,
    '/sublease-consent/short',
    '/api/sublease-consent/short',
    // 格式不合的碼也放行，讓它得到與查無此碼相同的回應（MIL-263 段一）
    '/request/short',
    '/confirm/short',
    '/proxy-confirm/short',
    `/request/${'A'.repeat(44)}`,
    `/confirm/${'A'.repeat(42)}!`,
    '/proxy-confirm/%E4%B8%AD',
    '/api/mandate-requests/link/short',
    '/api/paper-confirm/short',
    '/api/paper-confirm/short/confirm',
    '/api/paper-confirm/short/decline',
    '/api/paper-confirm/short/scan',
    `/api/paper-confirm/${'A'.repeat(44)}`,
    '/api/proxy-confirm/short',
    '/api/proxy-confirm/short/confirm',
    '/api/proxy-confirm/short/decline',
    '/api/proxy-confirm/short/contact',
    `/api/proxy-confirm/${'A'.repeat(42)}!/contact`,
    `/api/proxy-confirm/${'A'.repeat(42)}!/confirm`,
  ])('%s 不需要 session', (pathname) => {
    expect(isSessionExemptPath(pathname)).toBe(true);
    expect(decideSessionGate({ pathname, hasSessionCookie: false })).toBe('allow');
  });

  it.each(['/sublease-consent', '/sublease-consent/a/b', '/api/sublease-consent', '/api/sublease-consent/', '/api/sublease-consent/short/other', '/api/sublease-consent/short/file/x', '/api/cases/x/sublease-consent-delivery', '/login/extra', '/api/auth/me', '/api/auth/otp/x', '/demo', '/demo/other', '/demo/mail', '/api/demo/notify', '/loginx', '/api/webhooks/other', '/api/internal/jobs', '/api/internal/other', `/api/mandate-requests/link/${'A'.repeat(43)}/claim`, '/api/mandate-requests/link/short/claim', '/api/mandate-requests/link', '/api/mandate-requests/link/', '/api/mandate-requests', `/request/${'A'.repeat(43)}/x`, '/request/short/x', '/request', '/request/', `/confirm/${'A'.repeat(43)}/x`, '/confirm/a/b', '/confirm', '/api/paper-confirm', '/api/paper-confirm/', '/api/paper-confirm/short/other', `/api/paper-confirm/${'A'.repeat(43)}/other`, `/api/paper-confirm/${'A'.repeat(43)}/scan/x`, '/api/proxy-requests', `/api/proxy-requests/${'A'.repeat(26)}/link`, '/api/proxy-confirm', '/api/proxy-confirm/', '/api/proxy-confirm/short/scan', `/api/proxy-confirm/${'A'.repeat(43)}/contact/x`, '/api/proxy-confirm/short/contact/x', `/api/proxy-confirm/${'A'.repeat(43)}/scan`, `/api/proxy-confirm/${'A'.repeat(43)}/confirm/x`, `/proxy-confirm/${'A'.repeat(43)}/x`, '/proxy-confirm/a/b', '/proxy-confirm'])(
    '%s 不在白名單：需要 session',
    (pathname) => {
      expect(isSessionExemptPath(pathname)).toBe(false);
    },
  );
});

describe('租屋前台（#570 定案）免登入', () => {
  it.each(['/rent', '/rent/', '/rent/listings/01M9MHFEV9T5H287W5T6ZETSRM', '/api/rent/listings', '/api/rent/listings/x/inquiries'])('%s 放行', (pathname) => {
    expect(isSessionExemptPath(pathname)).toBe(true);
  });
  it.each(['/rentals', '/api/rentals', '/api/listings', '/api/inquiries', '/rentx'])('%s 不放行', (pathname) => {
    expect(isSessionExemptPath(pathname)).toBe(false);
  });
});
