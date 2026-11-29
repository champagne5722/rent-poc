import { createHash } from 'node:crypto';
import type { StatutoryCaseKind } from '../cases';
import type { InspectionView } from '../inspection-records';
import {
  CERTIFICATE_CONTENT_VERSION,
  type CertificateContent,
  type CertificatePhotoEntry,
} from './types';

// 點交證明的內容快照、正規化 JSON 與雜湊（MIL-138 段二決定 2）。純函式，沒有 I/O。

/**
 * 正規化 JSON：物件的鍵依字母排序，沒有空白。同一份內容不論鍵的順序都得到同一個字串。
 * 資料庫的 jsonb 不保留鍵的順序，所以雜湊必須建立在正規化之後的字串上。
 */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    // undefined 與函式不應該出現在快照內，JSON.stringify 對它們回 undefined，這裡明確拒絕
    const text = JSON.stringify(value);
    if (text === undefined) throw new TypeError('點交證明的內容快照不得含有 undefined');
    return text;
  }
  if (Array.isArray(value)) return `[${value.map((v) => canonicalJson(v === undefined ? null : v)).join(',')}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(',')}}`;
}

export function contentSha256(content: CertificateContent): string {
  return createHash('sha256').update(canonicalJson(content), 'utf8').digest('hex');
}

/** 內容快照與存的雜湊是否相符。 */
export function isContentIntact(content: CertificateContent, storedSha256: string): boolean {
  try {
    return contentSha256(content) === storedSha256;
  } catch {
    return false;
  }
}

export interface BuildContentInput {
  /** 點交紀錄的完整視圖，用出租人的視角讀（含全部照片與補充紀錄）。 */
  view: InspectionView;
  /** 每張照片的 SHA-256，以照片 ID 為鍵。照片的檔案紀錄查不到時，產出必須失敗，不得略過那一張。 */
  photoHashes: ReadonlyMap<string, string>;
  caseKind: StatutoryCaseKind;
  caseTitle: string | null;
  /** 產出時間，ISO 8601。由呼叫端傳入，這裡不讀系統時間。 */
  generatedAt: string;
}

export type BuildContentResult = { ok: true; content: CertificateContent } | { ok: false; missingPhotoIds: string[] };

/**
 * 由點交紀錄組出內容快照。照片逐張列出 SHA-256，缺任何一張的雜湊就整份失敗：
 * 證明上的照片雜湊清單必須完整，不得悄悄少一張。
 */
export function buildCertificateContent(input: BuildContentInput): BuildContentResult {
  const { view, photoHashes } = input;
  const missingPhotoIds = view.photos.filter((p) => !photoHashes.has(p.id)).map((p) => p.id);
  if (missingPhotoIds.length > 0) return { ok: false, missingPhotoIds };

  const photos: CertificatePhotoEntry[] = view.photos.map((p) => ({
    id: p.id,
    supplementId: p.supplementId,
    rowNo: p.rowNo,
    caption: p.caption,
    fileName: p.fileName,
    contentType: p.contentType,
    byteSize: p.byteSize,
    sha256: photoHashes.get(p.id)!,
  }));

  const { record } = view;
  return {
    ok: true,
    content: {
      version: CERTIFICATE_CONTENT_VERSION,
      generatedAt: input.generatedAt,
      caseKind: input.caseKind,
      caseTitle: input.caseTitle,
      inspection: {
        id: record.id,
        kind: record.kind,
        state: record.state,
        inspectedOn: record.inspectedOn,
        submittedAt: record.submittedAt,
        confirmedAt: record.confirmedAt,
        deemedCompletedAt: record.deemedCompletedAt,
        note: record.note,
      },
      meters: { ...record.meters },
      rows: record.rows.map((r) => ({ ...r })),
      photos,
      supplements: view.supplements.map((s) => ({
        id: s.id,
        authorSide: s.authorSide,
        stance: s.stance,
        body: s.body,
        createdAt: s.createdAt,
      })),
      confirmations: view.confirmations.map((c) => ({ relation: c.relation, confirmedAt: c.confirmedAt })),
    },
  };
}
