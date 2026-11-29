// 確認連結的碼（MIL-248）。沿用申請連結（MIL-206）的做法：32 位元組（256 位元）隨機，base64url 編碼成 43 個字元，
// 資料庫只存 SHA-256 的 16 進位字串，明碼只在產生連結的那次回應出現一次。
// 與申請連結用同一組函式，兩種連結的碼格式相同，但表與路由列不共用。
export {
  generateRequestCode as generateConfirmationCode,
  hashRequestCode as hashConfirmationCode,
  isWellFormedRequestCode as isWellFormedConfirmationCode,
} from '../mandate-requests/code';

/** 確認連結的站內路徑。畫面用它組完整網址。 */
export function confirmationLinkPath(code: string): string {
  return `/confirm/${code}`;
}
