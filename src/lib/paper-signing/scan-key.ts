import { buildObjectKey, type ObjectKey } from '../file-store/object-key';

// 紙本簽署掃描檔的物件鍵規則與限制（MIL-248 定義，MIL-249 上傳時寫入）。上傳與讀取用同一份常數。
// 檔案放在 signed-document 用途的 FileStore（getFileStore('signed-document')），保存至少五年（施行細則第 28 條第 2 項）。
// 資料庫 org.paper_signings 的 CHECK 保證 scan_key 以 org/<org_id>/paper-scans/<紙本簽署登記 id>/ 開頭。

/** key 的 area 段。 */
export const PAPER_SCAN_AREA = 'paper-scans';
export const PAPER_SCAN_FILE_NAME = 'scan.pdf';
/** 掃描檔只收 PDF。 */
export const PAPER_SCAN_CONTENT_TYPE = 'application/pdf';
/** 大小上限 10 MB，與 org.paper_signings 的 CHECK 同值。 */
export const PAPER_SCAN_MAX_BYTES = 10 * 1024 * 1024;

/**
 * 掃描檔的物件鍵：org/<org_id>/paper-scans/<紙本簽署登記 id>/scan.pdf。
 * paperSigningId 必須是上傳前先產生的 ULID，同一個值寫進 org.paper_signings 的 id。
 */
export function paperScanKey(orgId: string, paperSigningId: string): ObjectKey {
  return buildObjectKey(orgId, PAPER_SCAN_AREA, paperSigningId, PAPER_SCAN_FILE_NAME);
}
