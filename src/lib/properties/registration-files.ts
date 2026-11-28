import { buildObjectKey, type FileStore, type ObjectKey } from '../file-store';
import { EVIDENCE_EXTENSIONS, type EvidenceContentType } from '../practice-entities/rules';

// 收回登錄申請後，刪除這份申請在 FileStore 的謄本檔（MIL-221）。
// 謄本檔的 key 由組織 ID、送件 ID 與副檔名組成（ownership/flows.ts 的 submitTranscriptFlow），所以不必讀 object_key。
// 組織 ID 取自呼叫者自己的請求脈絡，送件 ID 取自呼叫者自己組織的送件，組不出別的組織的 key。

/** 一份送件的謄本檔 key。檔案類型不認得時回 null，不猜。 */
export function transcriptObjectKey(orgId: string, file: { submissionId: string; contentType: string }): ObjectKey | null {
  const extension = EVIDENCE_EXTENSIONS[file.contentType as EvidenceContentType];
  if (extension === undefined) return null;
  return buildObjectKey(orgId, 'transcripts', `${file.submissionId}.${extension}`);
}

/**
 * 刪除謄本檔。必須在收回的交易提交之後呼叫，交易回滾時檔案不能少。
 * 最佳努力：刪不掉只留 log，不改變回應。FileStore 的 delete 對不存在的檔案不丟錯，所以可以重試。
 * 送件列（只增不改）仍留在資料庫，原檔已刪，之後讀原檔會得到「檔案不存在」。
 */
export async function purgeTranscriptFiles(
  store: FileStore,
  orgId: string,
  files: ReadonlyArray<{ submissionId: string; contentType: string }>,
): Promise<void> {
  for (const file of files) {
    const key = transcriptObjectKey(orgId, file);
    if (key === null) continue;
    try {
      await store.delete(key);
    } catch (error) {
      console.error('[registration] 收回後謄本檔刪除失敗', file.submissionId, error);
    }
  }
}
