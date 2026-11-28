import { cleanFileName, detectEvidenceType, EVIDENCE_EXTENSIONS, EVIDENCE_MAX_BYTES, type EvidenceContentType } from '../practice-entities/rules';

// 共有人同意書的純規則（MIL-227 資料段一）。沒有 I/O。
// 同意書是第三人（其他共有人）簽名的紙本文件，拍照或掃描後由屋主上傳，等平台營運者核對（資料段二）。
// 涵蓋的列的檢查有兩份實作：這裡的 coveredRowsProblem，與資料庫的 registry.co_owner_covered_rows_problem。
// 兩邊跑同一份案例表（cases.ts）。

/** consent_letter：同意書。management_agreement：共有人之間的管理約定（L5，只有明文授權簽約人出租這個租賃單位才算達標，由資料段二的營運者判斷）。 */
export const CONSENT_KINDS = ['consent_letter', 'management_agreement'] as const;
export type ConsentKind = (typeof CONSENT_KINDS)[number];

/** 這一段只會產生 pending_review 與 withdrawn。verified、rejected、ended 由資料段二寫入。 */
export const CONSENT_STATUSES = ['pending_review', 'verified', 'rejected', 'ended', 'withdrawn'] as const;
export type ConsentStatus = (typeof CONSENT_STATUSES)[number];

export const isConsentKind = (value: unknown): value is ConsentKind => (CONSENT_KINDS as readonly unknown[]).includes(value);

/** 同意書檔案的大小上限，與謄本送件相同。 */
export const CONSENT_FILE_MAX_BYTES = EVIDENCE_MAX_BYTES;
export const CONSENT_EXTENSIONS = EVIDENCE_EXTENSIONS;
/** 同意書在 FileStore 的 area。key 是 org/<org_id>/co-owner-consents/<同意書 ID>.<副檔名>。 */
export const CONSENT_FILE_AREA = 'co-owner-consents';

/** 告知型別（consent 模組的 NOTICE_TYPES）。 */
export const CONSENT_NOTICE = 'co_owner_consent_pii' as const;

/** 上傳說明與錯誤訊息用的固定文字（L4）。平台只要求書面的同意書，不收身分證影本。 */
export const NO_ID_COPY_NOTE = '請勿上傳身分證影本。';
export const FORM_REQUIREMENTS_NOTE =
  '同意書必須是書面，載明房屋、同意的事項與期間，並有同意人的簽名或蓋章。平台不要求印鑑證明。' + NO_ID_COPY_NOTE;

export type ConsentFileProblem = 'empty' | 'too_large' | 'bad_type';

export const CONSENT_FILE_MESSAGES: Record<ConsentFileProblem, string> = {
  empty: '請上傳同意書檔案。' + NO_ID_COPY_NOTE,
  too_large: `檔案不得超過 ${CONSENT_FILE_MAX_BYTES / 1024 / 1024} MB。`,
  bad_type: '同意書必須是 PDF、PNG 或 JPEG。' + NO_ID_COPY_NOTE,
};

export interface ConsentUpload {
  fileName: string;
  contentType: string;
  bytes: Uint8Array;
}

export interface CheckedConsentUpload {
  fileName: string;
  contentType: EvidenceContentType;
  bytes: Uint8Array;
}

/** 檔案類型看開頭的位元組，不信任瀏覽器宣告的 content type。 */
export function checkConsentFile(upload: ConsentUpload | null): { ok: true; value: CheckedConsentUpload } | { ok: false; problem: ConsentFileProblem } {
  if (!upload || upload.bytes.length === 0) return { ok: false, problem: 'empty' };
  if (upload.bytes.length > CONSENT_FILE_MAX_BYTES) return { ok: false, problem: 'too_large' };
  const contentType = detectEvidenceType(upload.bytes);
  if (!contentType) return { ok: false, problem: 'bad_type' };
  return { ok: true, value: { fileName: cleanFileName(upload.fileName), contentType, bytes: upload.bytes } };
}

// ---------------------------------------------------------------------------
// 涵蓋的列

export interface RosterRowRef {
  rowNo: number;
  holderMasked: string;
}

/** 使用者選的列：列號加上畫面上看到的遮罩姓名。姓名用來確認「選的是看到的那一個人」，所有權部換新時不會選錯人。 */
export type CoveredSelection = RosterRowRef;

/**
 * malformed：選的內容格式不對。none_selected：沒有選任何列。duplicate_row：同一列選兩次。signer_row：選了簽約人自己的列。
 * row_not_on_roster：列不在所有權部。name_mismatch：遮罩姓名與所有權部那一列不同（所有權部已更新，或選錯列）。
 * 優先順序依上面的順序。
 */
export type CoveredRowsProblem = 'malformed' | 'none_selected' | 'duplicate_row' | 'signer_row' | 'row_not_on_roster' | 'name_mismatch';

export const COVERED_ROWS_MESSAGES: Record<CoveredRowsProblem, string> = {
  malformed: '涵蓋的列格式不正確。',
  none_selected: '請選這份同意書涵蓋的共有人。',
  duplicate_row: '同一位共有人只能選一次。',
  signer_row: '不用選你自己那一列，你本來就同意。',
  row_not_on_roster: '選的列不在所有權部裡。',
  name_mismatch: '所有權部已經更新，請重新選擇涵蓋的共有人。',
};

/** 所有權部 + 簽約人那一列 + 使用者的選擇。沒有問題回 null。 */
export function coveredRowsProblem(
  rows: readonly RosterRowRef[],
  signerRowNo: number,
  selected: readonly unknown[] | null | undefined,
): CoveredRowsProblem | null {
  if (!Array.isArray(selected)) return 'malformed';
  const picks: CoveredSelection[] = [];
  for (const item of selected) {
    const rec = item as { rowNo?: unknown; holderMasked?: unknown } | null;
    if (typeof rec !== 'object' || rec === null || !Number.isInteger(rec.rowNo) || (rec.rowNo as number) < 1 || (rec.rowNo as number) > 1_000_000 || typeof rec.holderMasked !== 'string') {
      return 'malformed';
    }
    picks.push({ rowNo: rec.rowNo as number, holderMasked: rec.holderMasked });
  }
  if (picks.length === 0) return 'none_selected';
  if (new Set(picks.map((p) => p.rowNo)).size !== picks.length) return 'duplicate_row';
  if (picks.some((p) => p.rowNo === signerRowNo)) return 'signer_row';
  const byNo = new Map(rows.map((r) => [r.rowNo, r.holderMasked]));
  if (picks.some((p) => !byNo.has(p.rowNo))) return 'row_not_on_roster';
  if (picks.some((p) => byNo.get(p.rowNo) !== p.holderMasked)) return 'name_mismatch';
  return null;
}

/**
 * 把表單的 JSON 字串轉成選擇。格式不對回 null（呼叫端回 malformed）。
 * 形狀：[{"row_no":2,"holder_masked":"王○華"}]。
 */
export function parseCoveredSelection(raw: unknown): CoveredSelection[] | null {
  if (typeof raw !== 'string') return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!Array.isArray(parsed)) return null;
  const out: CoveredSelection[] = [];
  for (const item of parsed) {
    const rec = item as { row_no?: unknown; holder_masked?: unknown } | null;
    if (typeof rec !== 'object' || rec === null || typeof rec.row_no !== 'number' || typeof rec.holder_masked !== 'string') return null;
    out.push({ rowNo: rec.row_no, holderMasked: rec.holder_masked });
  }
  return out;
}
