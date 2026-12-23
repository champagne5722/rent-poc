import { authorize, authorizeIgnoringState } from '../authorize';
import { caseNotFound } from '../case-store/route';
import { jsonError } from '../http';
import { readInOrgTx } from '../org-route';
import { isUlid } from '../pg/ulid';
import type { ActionId } from '../access';
import { getDocument, type CaseDocument } from './repository';

// 案件文件（附件二、不動產說明書）route 的共用小工具（#855）。

export type CaseDocumentRouteCtx = { params: Promise<{ id: string; documentId: string }> };

const documentNotFound = () => jsonError(404, '文件不存在');

/**
 * 找出案件下的文件並授權。文件的權限和案件的契約相同，用同一組動作，對象是案件：契約草稿被刪掉時仍然能撤回。
 * 格式錯誤、不存在、別件案件的文件與沒有權限，回應相同。
 * ignoreCaseState：由 route 自己檢查文件狀態並回 409 的錯誤碼，案件狀態不符時不在這裡擋成 404（與合約生命週期的 route 相同，見 authorizeOnly）。
 */
export async function documentOfCase(params: CaseDocumentRouteCtx['params'], action: ActionId, options: { ignoreCaseState?: boolean } = {}): Promise<{ ok: true; document: CaseDocument } | { ok: false; response: Response }> {
  const { id: caseId, documentId } = await params;
  if (!isUlid(caseId) || !isUlid(documentId)) return { ok: false, response: documentNotFound() };
  const read = await readInOrgTx(async (tx) => {
    await (options.ignoreCaseState ? authorizeIgnoringState : authorize)(tx, action, { type: 'case', id: caseId });
    const document = await getDocument(tx, documentId);
    return document?.caseId === caseId ? document : null;
  });
  if (!read.ok) return { ok: false, response: read.response.status === 404 ? documentNotFound() : read.response };
  return read.value ? { ok: true, document: read.value } : { ok: false, response: documentNotFound() };
}

export { caseNotFound, documentNotFound };
