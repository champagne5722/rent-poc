import { generateRequestCode, hashRequestCode, isWellFormedRequestCode } from '../mandate-requests/code';
import type { ControlTx } from '../pg/with-tx';

// 附件二的合約交付連結（#1053，ADR-0100 決議 7）。碼的做法與申請連結、紙本確認連結共用同一組函式：
// 32 位元組隨機，資料庫只存 SHA-256，明碼只在產生的當下出現一次。

export { generateRequestCode as generateDeliveryCode, hashRequestCode as hashDeliveryCode, isWellFormedRequestCode as isWellFormedDeliveryCode };

/** 連結的站內路徑。業者端用它組完整網址，交付信用 deliveryLinkUrl。 */
export const deliveryLinkPath = (code: string): string => `/sublease-consent/${code}`;

export const deliveryLinkUrl = (origin: string, code: string): string => `${origin.replace(/\/+$/, '')}${deliveryLinkPath(code)}`;

export interface OpenedConsentLink {
  practiceName: string;
  propertyAddress: string;
}

export interface ConsentFileLocation {
  objectKey: string;
  sha256: string;
  fileName: string;
  contentType: string;
}

interface OpenRow {
  practice_name: string;
  property_address: string;
  object_key: string;
  sha256: string;
  file_name: string | null;
  content_type: string | null;
}

// 每一列都有檔案位置（資料庫函式只回讀得到檔案紀錄的連結）。檔案位置只給伺服器讀檔，不得放進回應。
async function open(tx: ControlTx, code: string, download: boolean): Promise<OpenRow | null> {
  const { rows } = await tx.query<OpenRow>('SELECT * FROM org.open_sublease_consent_link($1, $2)', [hashRequestCode(code), download]);
  return rows[0] ?? null;
}

/** 連結頁的資料。只回業者名稱與租賃標的地址。無效回 null。 */
export async function viewConsentLink(tx: ControlTx, code: string): Promise<OpenedConsentLink | null> {
  const row = await open(tx, code, false);
  return row && { practiceName: row.practice_name, propertyAddress: row.property_address };
}

/** 下載的第一步：取得檔案位置。不算下載，也不寫稽核事件。無效回 null。 */
export async function locateConsentFile(tx: ControlTx, code: string): Promise<ConsentFileLocation | null> {
  const row = await open(tx, code, false);
  return row && { objectKey: row.object_key, sha256: row.sha256, fileName: row.file_name ?? '轉租同意確認書.pdf', contentType: row.content_type ?? 'application/pdf' };
}

/** 下載的第二步：檔案讀到而且內容相符之後，算一次下載並寫稽核事件。連結這時已經無效（過期、作廢、達到上限）回 false，不得給檔案。 */
export async function recordConsentDownload(tx: ControlTx, code: string): Promise<boolean> {
  return (await open(tx, code, true)) !== null;
}
