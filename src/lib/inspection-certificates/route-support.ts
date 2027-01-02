import type { ActionId } from '../access';
import { authorize, authorizeIgnoringState, Forbidden, forbiddenResponse } from '../authorize';
import { withCaseMemberTx, type CaseMemberTx } from '../case-store';
import { caseNotFound } from '../case-store/route';
import { requestContext } from '../current-request-context';
import { sha256Hex, parseObjectKey, getFileStore } from '../file-store';
import { jsonError, jsonOk } from '../http';
import { inOrgTxAs } from '../org-route';
import { isUlid } from '../pg/ulid';
import type { OrgTx } from '../pg/with-tx';
import type { RequestContext } from '../request-context';
import { certificateViewer, findCertificate, toCertificateView, type CertificateAudience } from './repository';
import type { InspectionCertificate, InspectionCertificateView } from './types';
import type { DiscardResult, GenerateFailure } from './service';
import { loadCaseFacts } from './send';
import { findSignedCertificatePdf } from './signed-file';

// 點交證明 route 共用的小工具（MIL-138 段二）。出租方的 route 在主辦組織的脈絡內寫入，
// 承租人與別的組織的屋主走 withCaseMemberTx 讀取。寫法照 src/lib/inspection-records/route-support.ts。

export const certificateNotFound = () => jsonError(404, '點交證明不存在');

export type CertificateRouteCtx = { params: Promise<{ id: string; inspectionId: string; certId: string }> };
export type CertificateListRouteCtx = { params: Promise<{ id: string; inspectionId: string }> };

/** 路徑上的 ID。任何一個格式不是 ULID 回 null，呼叫端回案件不存在，與不存在的 ID 同一個回應（P0-02 AC1）。 */
export async function certificateIdsOf(
  params: Promise<{ id: string; inspectionId?: string; certId?: string }>,
): Promise<{ caseId: string; inspectionId: string; certificateId: string } | null> {
  const { id, inspectionId = '', certId = '' } = await params;
  if (!isUlid(id)) return null;
  if (inspectionId !== '' && !isUlid(inspectionId)) return null;
  if (certId !== '' && !isUlid(certId)) return null;
  return { caseId: id, inspectionId, certificateId: certId };
}

type CertificateAction = Extract<ActionId, 'inspection_certificate.issue' | 'inspection_certificate.read'>;

/**
 * 出租方路徑：權限通過，而且是主辦組織的成員（grant.via 是 host_org）。
 * 以案件成員身分（別的組織的屋主）通過動作表也不放行寫入：交易的組織脈絡不是案件的組織，回應與沒有權限相同。
 *
 * ignoreCaseState 給撤回與作廢用：案件已經進入下一個狀態時，簽署中的證明仍要能撤回。
 * 其他拒絕原因（角色、關係、viewer 寫入、委託無效、委託範圍或業者資格不符）照舊拒絕。狀態不符時沒有 grant，改用「案件在自己的組織內」確認是主辦組織。
 */
export async function inHostOrgTx(
  action: CertificateAction,
  caseId: string,
  handler: (tx: OrgTx, rc: Extract<RequestContext, { kind: 'org' }>) => Promise<Response>,
  options: { ignoreCaseState?: boolean } = {},
): Promise<Response> {
  return inOrgTxAs(async (tx, rc) => {
    const object = { type: 'case', id: caseId } as const;
    const grant = options.ignoreCaseState ? await authorizeIgnoringState(tx, action, object) : await authorize(tx, action, object);
    const isHost = grant === null ? (await loadCaseFacts(tx, caseId)) !== null : grant.via === 'host_org';
    if (!isHost) return caseNotFound();
    return handler(tx, rc);
  });
}

/**
 * 簽署輔助的 route 共用（MIL-267）：簽署進度、取得簽署連結、模擬簽署。
 * 權限與送簽、撤回同一個動作 inspection_certificate.issue，案件狀態不擋（案件進入結算中之後，簽署中的證明仍要能簽），但代管案件的委託必須有效（#1676），範圍含點交，業者資格也符合（#1693）。
 * 同一個交易確認證明屬於路徑上的點交紀錄。通過回 null，不通過回要送出的回應。
 * 簽署模組自己開交易並呼叫外部服務，所以呼叫端要在這個交易結束後才呼叫它。
 */
export async function refuseUnlessSigningAccess(ids: { caseId: string; inspectionId: string; certificateId: string }): Promise<Response | null> {
  const answer = await inHostOrgTx(
    'inspection_certificate.issue',
    ids.caseId,
    async (tx) => {
      const found = await findCertificate(tx, ids.caseId, ids.certificateId, 'lessor');
      return found && found.inspectionId === ids.inspectionId ? jsonOk({ ok: true }) : certificateNotFound();
    },
    { ignoreCaseState: true },
  );
  return answer.ok ? null : answer;
}

/**
 * 讀取的 route 骨架。主辦組織的成員讀自己組織的資料。
 * 其他案件成員（別的組織的屋主、承租人、共同承租人）走 withCaseMemberTx：出租人關係看全部，承租人關係只看已送簽的。
 * view 把一列證明轉成對外的形狀，能不能下載依讀的人：主辦組織可以，其他成員只有那一份的簽署人可以。
 * read 回 null 代表找不到，回 404。授權與讀取在不同的交易，不得巢狀。
 */
export async function readCertificateResponse<T>(
  caseId: string,
  read: (tx: OrgTx, audience: CertificateAudience, view: (c: InspectionCertificate) => InspectionCertificateView) => Promise<T | null>,
  respond: (value: T) => Response = (value) => jsonOk({ data: value as unknown }),
): Promise<Response> {
  const holder: { via: string | null } = { via: null };
  const first = await inOrgTxAs(async (tx) => {
    holder.via = (await authorize(tx, 'inspection_certificate.read', { type: 'case', id: caseId })).via;
    return jsonOk({ ok: true });
  });
  if (holder.via === null) return first;
  const answer = (value: T | null) => (value === null ? certificateNotFound() : respond(value));
  if (holder.via === 'host_org') {
    return inHostOrgTx('inspection_certificate.read', caseId, async (tx) => answer(await read(tx, 'lessor', (c) => toCertificateView(c, true))));
  }
  const rc = await requestContext();
  if (rc.kind === 'operator') return caseNotFound();
  try {
    return await withCaseMemberTx(rc, { caseId, action: 'inspection_certificate.read' }, async (tx: CaseMemberTx) =>
      answer(await read(tx, tx.relations.includes('lessor') ? 'lessor' : 'lessee', await certificateViewer(tx))),
    );
  } catch (error) {
    // 不是成員、被動作表拒絕與案件不存在是同一個回應
    if (error instanceof Forbidden) return forbiddenResponse(error);
    throw error;
  }
}

/** 檔名可能含中文：ASCII 備援加 RFC 5987 的 UTF-8 檔名，瀏覽器優先用後者。 */
function contentDisposition(fileName: string): string {
  const ascii = fileName.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(fileName)}`;
}

export function pdfResponse(bytes: Uint8Array, fileName: string): Response {
  return new Response(new Uint8Array(bytes), {
    headers: {
      'Content-Type': 'application/pdf',
      'Content-Disposition': contentDisposition(fileName),
      // 個人的法律文件，不讓共用快取留存
      'Cache-Control': 'private, no-store',
    },
  });
}

/**
 * 案件成員（承租人、共同承租人、別的組織的屋主）下載已簽 PDF：只有那一份的簽署人可以，不是簽署人的和證明不存在同一個 404（#1783）。
 * 成員資格與案件狀態由 withCaseMemberTx 檢查（動作 inspection_certificate.read，結案後仍可）。
 * 檔案經 FileStore 在交易外讀取，並核對 SHA-256；不符時不提供，不向簽署服務商補抓（補抓需要組織脈絡，由出租人端的下載入口負責）。
 */
export async function memberSignedPdfResponse(
  rc: Extract<RequestContext, { kind: 'org' | 'party' }>,
  caseId: string,
  certificateId: string,
  options: { tenantOnly?: boolean } = {},
): Promise<Response> {
  const object = { type: 'case', id: caseId } as const;
  const found = await withCaseMemberTx(rc, { caseId, action: 'inspection_certificate.read' }, (tx) => {
    // 承租人端只服務承租人與共同承租人，其他關係的 party 有自己的下載入口。拒絕與「不是成員」同一個回應
    if (options.tenantOnly && !tx.relations.some((r) => r === 'lessee' || r === 'co_lessee')) {
      throw new Forbidden('not_a_member', 'inspection_certificate.read', object);
    }
    return findSignedCertificatePdf(tx, certificateId, tx.relations.includes('lessor') ? 'lessor' : 'lessee');
  });
  if (found.kind === 'not_found') return certificateNotFound();
  if (found.kind === 'not_completed') return jsonError(409, '點交證明尚未完成簽署，已簽文件尚未產生');
  if (found.kind === 'none') return jsonError(404, '已簽點交證明暫時無法下載，請聯絡出租人');
  const { record } = found;
  const bytes = await getFileStore('signed-document').read(parseObjectKey(record.objectKey));
  if (!bytes) return jsonError(404, '已簽點交證明暫時無法下載，請聯絡出租人');
  if (sha256Hex(bytes) !== record.sha256) {
    console.error(`[inspection-certificates] ${record.objectKey} 的內容與紀錄的 SHA-256 不符，不提供下載`);
    return jsonError(404, '已簽點交證明暫時無法下載，請聯絡出租人');
  }
  return pdfResponse(bytes, record.fileName);
}

export function generateFailureResponse(reason: GenerateFailure): Response {
  switch (reason) {
    case 'inspection_not_found':
      return jsonError(404, '點交紀錄不存在');
    case 'not_certifiable':
      return jsonError(409, '點交紀錄還沒完成確認，不能產出點交證明', 'not_certifiable');
    case 'not_applicable':
      return jsonError(409, '這個案件沒有點交證明：租賃自管案件由雙方確認，委託管理案件沒有承租人', 'not_applicable');
    case 'already_live':
      return jsonError(409, '這筆點交紀錄已有有效的點交證明。撤回或作廢之後才能重新產出', 'already_live');
    case 'photo_hash_missing':
      return jsonError(422, '有照片的檔案紀錄查不到，照片雜湊清單不完整，不能產出點交證明', 'photo_hash_missing');
  }
}

export function discardFailureResponse(reason: Extract<DiscardResult, { ok: false }>['reason']): Response {
  return reason === 'not_found' ? certificateNotFound() : jsonError(409, '只有尚未送簽的點交證明能作廢。已送簽的請撤回', 'wrong_state');
}
