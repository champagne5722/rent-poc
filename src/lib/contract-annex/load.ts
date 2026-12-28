import { authorize, bindAccessContext, Forbidden } from '../authorize';
import { getCase, getOrgName } from '../case-store';
import { getContract, getContractCaseId } from '../contracts';
import { readDocPermissions } from '../contract-doc/permissions';
import { requestContext } from '../current-request-context';
import { withTx } from '../pg/database';
import { isUlid } from '../pg/ulid';
import { toDbContext } from '../request-context';
import { annexViewOfContract } from './from-contract';
import type { AnnexKind, ContractAnnexView } from './view';

// 附件頁的資料載入（#862）。網址的 id 是 org.contracts.id。讀得到的範圍由 authorize('contract.read') 與列層級安全決定，
// 和文件頁相同：格式錯誤的 id、別的組織的合約、不存在的合約、沒有權限、不是包租契約書 v4 以上，對外同一個結果（not_found）。

export type ContractAnnexLoad = { kind: 'ok'; view: ContractAnnexView } | { kind: 'not_found' } | { kind: 'forbidden' };

/** 沒登入時丟 Unauthenticated，由頁面導向登入。同一個交易只有一條連線，依序查詢。 */
export async function loadContractAnnex(id: string, kind: AnnexKind): Promise<ContractAnnexLoad> {
  const rc = await requestContext();
  if (rc.kind !== 'org') return { kind: 'forbidden' };
  if (!isUlid(id)) return { kind: 'not_found' };
  try {
    const view = await withTx(toDbContext(rc), async (tx) => {
      bindAccessContext(tx, rc);
      await authorize(tx, 'contract.read', { type: 'contract', id });
      const contract = await getContract(tx, id);
      if (!contract) return null;
      const caseId = await getContractCaseId(tx, id);
      const caseRecord = caseId ? await getCase(tx, caseId) : null;
      if (!caseRecord) return null;
      const hostName = (await getOrgName(tx, caseRecord.handlerOrgId)) ?? '';
      // 能不能編輯和儲存 API（PUT /api/contracts/[id]）用同一份規則：contract.draft_send，不看案件狀態
      const { canWrite } = await readDocPermissions(tx, id);
      return annexViewOfContract(contract, { id: caseRecord.id, title: caseRecord.title }, hostName, kind, { canWrite });
    });
    return view ? { kind: 'ok', view } : { kind: 'not_found' };
  } catch (error) {
    if (error instanceof Forbidden) return { kind: 'not_found' };
    throw error;
  }
}
