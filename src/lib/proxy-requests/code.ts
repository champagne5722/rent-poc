// 代辦申請確認連結的碼（MIL-258）。沿用申請連結（MIL-206）的做法：32 位元組（256 位元）隨機，
// base64url 編碼成 43 個字元，資料庫只存 SHA-256 的 16 進位字串，明碼只在產生連結的那次回應出現一次。
// 與一般申請連結用同一組函式，兩種碼的格式相同。區分靠資料庫：代辦申請的碼在一般的連結頁與綁定函式查不到，
// 一般申請的碼在代辦入口查不到（migration 0090_proxy_requests）。
export {
  generateRequestCode as generateProxyCode,
  hashRequestCode as hashProxyCode,
  isWellFormedRequestCode as isWellFormedProxyCode,
} from '../mandate-requests/code';

/** 確認連結的站內路徑。畫面用它組完整網址。 */
export function proxyConfirmLinkPath(code: string): string {
  return `/proxy-confirm/${code}`;
}
