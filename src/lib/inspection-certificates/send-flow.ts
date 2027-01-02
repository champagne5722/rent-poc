import { authorize } from '../authorize';
import { caseNotFound } from '../case-store/route';
import { jsonError, jsonOk } from '../http';
import { readInOrgTx } from '../org-route';
import { getPracticeRegistry } from '../practice-registry';
import { lockCase } from '../case-store/case-lock';
import type { OrgTx } from '../pg/with-tx';
import { SigningRefusal } from '../signing-module/subscriber';
import { findCertificate, findCertificateById } from './repository';
import {
  certificateSendKey,
  evaluateCertificateSend,
  loadCertificateSendFacts,
  type CertificatePractitionerInput,
  type CertificateSendEvaluation,
  type CertificateSendFacts,
} from './send';
import { certificateNotFound } from './route-support';
import type { InspectionCertificate } from './types';

// 點交證明送簽 route 共用的準備流程（MIL-138 段二）：送簽前檢查與送簽用同一份。
// 與合約的送簽 route 同一個形狀：交易內讀事實，交易外查登錄資料、跑檢查，通過才進簽署模組。

export type PreparedCertificateSend =
  | { ok: true; certificate: InspectionCertificate; facts: CertificateSendFacts; evaluation: CertificateSendEvaluation }
  | { ok: false; response: Response };

/** 解析 body 裡的專任管理人員人選。沒有帶（null）代表沿用合約上的指派。形狀不對回 400。 */
export function parsePractitionerInput(body: unknown): { ok: true; value: CertificatePractitionerInput | null } | { ok: false; response: Response } {
  if (typeof body !== 'object' || body === null || !('practitioner' in body) || (body as { practitioner: unknown }).practitioner == null) {
    return { ok: true, value: null };
  }
  const p = (body as { practitioner: unknown }).practitioner;
  const text = (v: unknown) => (typeof v === 'string' && v.trim() !== '' && v.length <= 200 ? v : null);
  if (typeof p !== 'object' || p === null) return { ok: false, response: jsonError(400, 'practitioner 必須是物件') };
  const { entityId, practitionerId, partySignerId } = p as Record<string, unknown>;
  if (!text(entityId) || !text(practitionerId)) {
    return { ok: false, response: jsonError(400, 'practitioner 必須有 entityId 與 practitionerId') };
  }
  if (partySignerId != null && !text(partySignerId)) return { ok: false, response: jsonError(400, 'partySignerId 必須是文字或 null') };
  return {
    ok: true,
    value: { entityId: entityId as string, practitionerId: practitionerId as string, partySignerId: partySignerId == null ? null : (partySignerId as string) },
  };
}

export type LoadedCertificateForIssue =
  | { ok: true; certificate: InspectionCertificate; facts: CertificateSendFacts }
  | { ok: false; response: Response };

/**
 * 權限（inspection_certificate.issue，主辦組織）與讀事實。送簽前檢查、送簽與專任管理人員候選清單共用。
 * 證明不屬於這筆點交紀錄、不存在與別的組織的，都回同一個 404。
 */
export async function loadCertificateForIssue(ids: { caseId: string; inspectionId: string; certificateId: string }): Promise<LoadedCertificateForIssue> {
  const read = await readInOrgTx(async (tx) => {
    const grant = await authorize(tx, 'inspection_certificate.issue', { type: 'case', id: ids.caseId });
    if (grant.via !== 'host_org') return { kind: 'not_host' as const };
    const certificate = await findCertificate(tx, ids.caseId, ids.certificateId, 'lessor');
    if (!certificate || certificate.inspectionId !== ids.inspectionId) return { kind: 'not_found' as const };
    const loaded = await loadCertificateSendFacts(tx, certificate);
    return { kind: 'loaded' as const, certificate, loaded };
  });
  if (!read.ok) return { ok: false, response: read.response };
  const { value } = read;
  if (value.kind === 'not_host') return { ok: false, response: caseNotFound() };
  if (value.kind === 'not_found') return { ok: false, response: certificateNotFound() };
  const { certificate, loaded } = value;
  if (!loaded.ok) return { ok: false, response: loadFailureResponse(loaded.reason) };
  return { ok: true, certificate, facts: loaded.facts };
}

/** 讀事實之後，在交易外查登錄、跑送簽前檢查。 */
export async function prepareCertificateSend(
  ids: { caseId: string; inspectionId: string; certificateId: string },
  input: CertificatePractitionerInput | null,
): Promise<PreparedCertificateSend> {
  const loaded = await loadCertificateForIssue(ids);
  if (!loaded.ok) return loaded;
  const { certificate, facts } = loaded;
  const evaluation = await evaluateCertificateSend(facts, input, getPracticeRegistry(), new Date().toISOString());
  return { ok: true, certificate, facts, evaluation };
}

function loadFailureResponse(reason: 'not_found' | 'wrong_state' | 'not_applicable' | 'no_contract' | 'no_lessee'): Response {
  switch (reason) {
    case 'not_found':
      return caseNotFound();
    case 'wrong_state':
      return jsonError(409, '點交證明的狀態不允許這個操作', 'wrong_state');
    case 'not_applicable':
      return jsonError(409, '這個案件沒有點交證明', 'not_applicable');
    case 'no_contract':
      return jsonError(409, '案件沒有可用的現行合約，不能送簽點交證明', 'no_contract');
    case 'no_lessee':
      return jsonError(409, '案件沒有有效的承租人，不能送簽點交證明', 'no_lessee');
  }
}

/** 送簽前檢查不通過時的回應：與合約的送簽相同，400 加原因清單。 */
export function sendBlockedResponse(evaluation: Extract<CertificateSendEvaluation, { ok: false }>): Response {
  return jsonOk({ error: `無法送簽：${evaluation.reasons.map((r) => r.message).join('。')}`, reasons: evaluation.reasons }, { status: 400 });
}

/** 讀完送簽資料之後，簽署人的資料被改過（改姓名、更正 Email、加入或拿掉承租人）。不送，請使用者重新確認。 */
export class CertificateMembersChanged extends SigningRefusal {
  readonly code = 'members_changed';
  constructor() {
    super(409, '承租人或共同承租人的資料在送簽前有變動，沒有送出。請重新整理，確認簽署人之後再送簽');
  }
}

/**
 * 簽署模組的 verifyInTx（#1783）：送出的簽署人和文件內容必須和讀取當時相同。建立簽署任務之前、寫回結果之前各核對一次。
 * 先鎖案件：改姓名、更正 Email、加入共同承租人也先鎖案件，兩邊排隊，核對之後、提交之前沒有人能改。
 * 提交之後到簽署服務回來之前，由資料庫擋下這些改動（migration 0611 第 4 段）。
 * `key` 是讀取當時的 certificateSendKey。
 */
export async function verifyCertificateSend(tx: OrgTx, certificateId: string, key: string): Promise<void> {
  const certificate = await findCertificateById(tx, certificateId);
  if (!certificate) throw new CertificateMembersChanged();
  await lockCase(tx, certificate.caseId);
  const loaded = await loadCertificateSendFacts(tx, certificate);
  if (!loaded.ok || certificateSendKey(loaded.facts) !== key) throw new CertificateMembersChanged();
}
