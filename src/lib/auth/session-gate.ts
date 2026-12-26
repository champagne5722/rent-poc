import { isPublicPath } from '../demo-access';
import { isAuthScreen, LINK_CODE_SEGMENT } from './auth-screens';

// 全站的登入閘門（MIL-103）。proxy 只做樂觀檢查：沒有 session cookie 就擋下。
// 這不是授權。cookie 存在不代表 session 有效，真正的驗證在 requestContext() 與根 layout
// （Next 官方 authentication 指南的做法：proxy 做樂觀檢查，資料存取層才做完整檢查）。
// 各 route 的授權在 route 內的 authorize()（MIL-108），這一層只擋沒有登入的請求。

/** 不需要 session 的路徑：登入頁與登入 API、demo 驗證碼頁，加上 demo-access 已列的 health 與 webhook。 */
const EXEMPT_API = new Set(['/api/auth/otp', '/api/auth/verify', '/api/auth/logout']);

// 申請連結（MIL-206）：屋主掃 QR code 或點連結時還沒有登入。連結頁的資料 API 與頁面本身登入前就要能開。
// 碼的格式由 route 自己檢查（43 個 base64url 字元）。格式不合的碼也放行，讓它得到與查無此碼相同的 404（MIL-263 段一，見 auth-screens.ts 的 LINK_CODE_SEGMENT）。
// 只放行讀取連結頁的路徑；綁定（.../claim）要 session，仍被擋。
// 連結頁本身（/request/<碼>）算登入前的畫面，由 isAuthScreen 判斷，殼層與閘門用同一份規則。
const REQUEST_LINK_API = new RegExp(`^/api/mandate-requests/link/${LINK_CODE_SEGMENT}$`);

// 紙本簽署的確認連結（MIL-248）：對方沒有帳號。頁面資料、確認、否認與讀掃描檔四個 API 登入前就要能開。
// 碼的格式由 route 自己檢查，格式不合的碼也放行（同上）。其他路徑仍然需要 session。
// 連結頁本身（/confirm/<碼>）由 isAuthScreen 判斷。
const PAPER_CONFIRM_API = new RegExp(`^/api/paper-confirm/${LINK_CODE_SEGMENT}(/(confirm|decline|scan))?$`);

// 代辦申請的確認連結（MIL-258）：屋主沒有帳號。頁面資料、確認、否認與補填（contact，MIL-265，讀取與送出）四個 API 登入前就要能開。
// 碼的格式由 route 自己檢查，格式不合的碼也放行（同上）。其他路徑仍然需要 session。業者端的 /api/proxy-requests 需要 session。
// 連結頁本身（/proxy-confirm/<碼>）由 isAuthScreen 判斷。
const PROXY_CONFIRM_API = new RegExp(`^/api/proxy-confirm/${LINK_CODE_SEGMENT}(/(confirm|decline|contact))?$`);

// 附件二的合約交付連結（#1053，ADR-0100）：次承租人沒有帳號。頁面資料與下載兩個 API 登入前就要能開，碼的格式由 route 自己檢查（同上）。
// 連結頁本身（/sublease-consent/<碼>）由 isAuthScreen 判斷。業者端的 /api/cases/... 需要 session。
const SUBLEASE_CONSENT_API = new RegExp(`^/api/sublease-consent/${LINK_CODE_SEGMENT}(/file)?$`);

// 租屋前台（#570 定案）：小林找房與送出詢問不必登入。頁面在 /rent 底下，資料 API 在 /api/rent 底下。
// 前台的 API 只讀發布快照與經定義者函式送出詢問，讀不到組織的資料。
const FRONT_SITE = /^\/(api\/)?rent(\/|$)/;

export function isSessionExemptPath(pathname: string): boolean {
  return (
    isAuthScreen(pathname) ||
    EXEMPT_API.has(pathname) ||
    isPublicPath(pathname) ||
    REQUEST_LINK_API.test(pathname) ||
    PAPER_CONFIRM_API.test(pathname) ||
    PROXY_CONFIRM_API.test(pathname) ||
    SUBLEASE_CONSENT_API.test(pathname) ||
    FRONT_SITE.test(pathname)
  );
}

export type SessionGate = 'allow' | 'redirect_login' | 'unauthorized';

export function decideSessionGate(input: { pathname: string; hasSessionCookie: boolean }): SessionGate {
  if (isSessionExemptPath(input.pathname) || input.hasSessionCookie) return 'allow';
  return input.pathname.startsWith('/api/') ? 'unauthorized' : 'redirect_login';
}
