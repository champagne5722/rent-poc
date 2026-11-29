import { getInspection, findPhotoFile } from '../inspection-records';
import type { OrgTx } from '../pg/with-tx';
import { routeSignatures } from '../signature-routing';
import { buildCertificateContent, contentSha256 } from './content';
import { isCertifiableInspectionState } from './eligibility';
import { findCertificate, insertCertificate, markLapsed } from './repository';
import { loadCaseFacts, routingFactsForCase } from './send';
import type { InspectionCertificate } from './types';

// 點交證明的產出與作廢（MIL-138 段二決定 1、2、3、4）。送簽走簽署模組，見 send.ts 與 subscriber.ts。

export type GenerateFailure =
  /** 點交紀錄不存在，或不是這個案件的。 */
  | 'inspection_not_found'
  /** 點交紀錄還沒完成確認（或視為完成），不能產出。 */
  | 'not_certifiable'
  /** 這種案件沒有點交證明：租賃自管案件由雙方確認，委託管理案件沒有承租人。 */
  | 'not_applicable'
  /** 同一筆點交紀錄已有有效的證明（已產出、簽署中或已完成）。失效之後才能重新產出。 */
  | 'already_live'
  /** 有照片的檔案紀錄查不到，雜湊清單不完整，不得產出。 */
  | 'photo_hash_missing';

export type GenerateResult = { ok: true; certificate: InspectionCertificate } | { ok: false; reason: GenerateFailure };

/**
 * 從已確認的點交紀錄產出一列新的點交證明（決定 1：一筆紀錄可以有多筆證明列，每次產出一列新的）。
 * 內容是點交紀錄當下的快照（決定 2），產出之後不隨紀錄改變。入住與退租點交都能產出（決定 3）。
 * 租賃代管、包租與轉租案件適用，租賃自管案件沒有證明，委託管理案件沒有承租人。
 *
 * 呼叫端在 `authorize('inspection_certificate.issue')` 與主辦組織檢查之後呼叫。
 * 照片的 SHA-256 讀既有的 `findPhotoFile`，點交紀錄的內容讀既有的 `getInspection`，不改 inspection-records 模組。
 */
export async function generateCertificate(
  tx: OrgTx,
  input: { caseId: string; inspectionId: string; actorPartyId: string; now: string },
): Promise<GenerateResult> {
  const kase = await loadCaseFacts(tx, input.caseId);
  if (!kase) return { ok: false, reason: 'inspection_not_found' };
  const routing = routingFactsForCase(kase);
  // 規則表決定這個案件有沒有點交證明：自管案件回 not_required，委託管理案件沒有對應的分流事實
  if (!routing || routeSignatures(routing).kind !== 'sequence') return { ok: false, reason: 'not_applicable' };

  const view = await getInspection(tx, input.caseId, input.inspectionId, 'lessor');
  if (!view) return { ok: false, reason: 'inspection_not_found' };
  if (!isCertifiableInspectionState(view.record.state)) return { ok: false, reason: 'not_certifiable' };

  const photoHashes = new Map<string, string>();
  for (const photo of view.photos) {
    const file = await findPhotoFile(tx, input.caseId, input.inspectionId, photo.id, 'lessor');
    if (file) photoHashes.set(photo.id, file.sha256);
  }
  const built = buildCertificateContent({
    view,
    photoHashes,
    caseKind: kase.caseKind,
    caseTitle: kase.title,
    generatedAt: input.now,
  });
  if (!built.ok) return { ok: false, reason: 'photo_hash_missing' };

  const inserted = await insertCertificate(tx, {
    caseId: input.caseId,
    inspectionId: input.inspectionId,
    kind: view.record.kind,
    content: built.content,
    contentSha256: contentSha256(built.content),
    actorPartyId: input.actorPartyId,
  });
  return inserted.ok ? { ok: true, certificate: inserted.certificate } : { ok: false, reason: 'already_live' };
}

export type DiscardResult = { ok: true } | { ok: false; reason: 'not_found' | 'wrong_state' };

/**
 * 送簽前作廢。只有「已產出、尚未送簽」的證明能作廢，作廢之後得重新產出。
 * 已送簽的證明要用簽署模組撤回（`signing.voidTask`），撤回的結果由訂閱者把證明標成失效。
 */
export async function discardCertificate(tx: OrgTx, input: { caseId: string; certificateId: string }): Promise<DiscardResult> {
  const certificate = await findCertificate(tx, input.caseId, input.certificateId, 'lessor', true);
  if (!certificate) return { ok: false, reason: 'not_found' };
  if (certificate.state !== 'generated') return { ok: false, reason: 'wrong_state' };
  return (await markLapsed(tx, certificate.id, 'discarded', null)) ? { ok: true } : { ok: false, reason: 'wrong_state' };
}
