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
  object_key: string | null;
  sha256: string | null;
  file_name: string | null;
  content_type: string | null;
}

async function open(tx: ControlTx, code: string, download: boolean): Promise<OpenRow | null> {
  const { rows } = await tx.query<OpenRow>('SELECT * FROM org.open_sublease_consent_link($1, $2)', [hashRequestCode(code), download]);
  return rows[0] ?? null;
}

/** 連結頁的資料。只回業者名稱與租賃標的地址。無效回 null。 */
export async function viewConsentLink(tx: ControlTx, code: string): Promise<OpenedConsentLink | null> {
  const row = await open(tx, code, false);
  return row && { practiceName: row.practice_name, propertyAddress: row.property_address };
}

/** 下載：算一次下載並寫稽核事件，回檔案位置。無效回 null，什麼都不寫。提交之後才讀檔。 */
export async function openConsentFile(tx: ControlTx, code: string): Promise<ConsentFileLocation | null> {
  const row = await open(tx, code, true);
  if (!row?.object_key || !row.sha256) return null;
  return { objectKey: row.object_key, sha256: row.sha256, fileName: row.file_name ?? '轉租同意確認書.pdf', contentType: row.content_type ?? 'application/pdf' };
}
