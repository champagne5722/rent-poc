// 登入前就要看得到的畫面（MIL-103）。不套任何殼層，也不需要 session。
// 這個檔案不得 import node 內建模組：AppShell 是 client component，會一起打包進瀏覽器。

export const AUTH_SCREEN_PATHS: readonly string[] = ['/login', '/demo/otp'];

/**
 * 連結碼在路徑裡的樣子：前綴後面剛好一段，不含斜線。所有免登入的連結頁與它們的資料 API 共用這一份判斷（MIL-263 段一）。
 * 這裡不檢查碼的格式。格式不合的碼與查無此碼必須得到相同的畫面與相同的 API 回應，
 * 所以格式不合的碼也走到公開的路徑，由頁面與 route 自己的「連結無效」分支回應（碼合不合格式，route 先檢查，壞碼不會進資料庫）。
 * 如果壞碼被登入閘門攔下，沒有登入的人會看到導向登入頁或 401，分得出碼的格式，也看不到「連結無效」。
 * 免登入的前綴有 `/request/`、`/confirm/`、`/proxy-confirm/`、`/sublease-consent/`，新增前綴時補在這裡。
 * 這些前綴底下不得再加需要登入的頁面或 API 的單段路徑，否則會變成免登入。
 */
export const LINK_CODE_SEGMENT = '[^/]+';

/**
 * 申請連結頁（MIL-206）：屋主掃 QR code 或點連結時還沒有登入，頁面不能套用登入後的側欄與頁首。
 * 碼的格式由頁面自己檢查（43 個 base64url 字元），格式不合的碼也算連結頁，畫面與查無此碼相同。
 */
const REQUEST_LINK_PAGE = new RegExp(`^/request/${LINK_CODE_SEGMENT}$`);

export function isRequestLinkPage(pathname: string): boolean {
  return REQUEST_LINK_PAGE.test(pathname);
}

/**
 * 紙本簽署的確認連結頁（MIL-248 資料段，畫面在 MIL-250）：對方沒有帳號，打開連結時沒有登入，
 * 頁面不能套後台殼層。碼的格式同申請連結，格式不合的碼也算連結頁。
 */
const CONFIRM_LINK_PAGE = new RegExp(`^/confirm/${LINK_CODE_SEGMENT}$`);

export function isConfirmLinkPage(pathname: string): boolean {
  return CONFIRM_LINK_PAGE.test(pathname);
}

/**
 * 代辦申請的確認連結頁（MIL-258 資料段，畫面在畫面段乙）：屋主沒有帳號，打開連結時沒有登入，
 * 頁面不能套後台殼層。碼的格式同申請連結，格式不合的碼也算連結頁。
 */
const PROXY_CONFIRM_LINK_PAGE = new RegExp(`^/proxy-confirm/${LINK_CODE_SEGMENT}$`);

export function isProxyConfirmLinkPage(pathname: string): boolean {
  return PROXY_CONFIRM_LINK_PAGE.test(pathname);
}

/**
 * 附件二的合約交付連結頁（#1053，ADR-0100）：次承租人沒有帳號，打開連結時沒有登入，
 * 頁面不能套後台殼層。碼的格式同申請連結，格式不合的碼也算連結頁。
 */
const SUBLEASE_CONSENT_LINK_PAGE = new RegExp(`^/sublease-consent/${LINK_CODE_SEGMENT}$`);

export function isSubleaseConsentLinkPage(pathname: string): boolean {
  return SUBLEASE_CONSENT_LINK_PAGE.test(pathname);
}

export function isAuthScreen(pathname: string): boolean {
  return (
    AUTH_SCREEN_PATHS.includes(pathname) ||
    isRequestLinkPage(pathname) ||
    isConfirmLinkPage(pathname) ||
    isProxyConfirmLinkPage(pathname) ||
    isSubleaseConsentLinkPage(pathname)
  );
}
