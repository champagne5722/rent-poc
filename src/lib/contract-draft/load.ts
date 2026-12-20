import { authorize, bindAccessContext, Forbidden } from '../authorize';
import { getCase } from '../case-store';
import { documentNameOfBound } from '../contract-clauses';
import { caseNameOf } from '../case-detail/derive';
import { contractStatusLabel } from '../status-presentation';
import { getContract, getContractCaseId } from '../contracts';
import { requestContext } from '../current-request-context';
import { readDocPermissions } from '../contract-doc/permissions';
import { getMandateItems } from '../mandate-schedule/repository';
import type { MandateItem } from '../mandate-schedule';
import { withTx } from '../pg/database';
import { isUlid } from '../pg/ulid';
import { toDbContext } from '../request-context';
import { withProxyMandatorContact } from '../management-platform';
import type { Contract } from '../types';

// 草稿續編頁的資料載入（#949）。權限與文件頁相同：讀得到的範圍由 authorize('contract.read') 與列層級安全決定，
// 格式錯誤的 id、別的組織的合約、不存在的合約、沒有權限，對外同一個結果（not_found）。
// 沒有寫入權限的人（viewer、案件成員）沒有續編頁：canWrite 是 false，頁面導回文件頁。

export interface DraftEditView {
  contract: Contract;
  documentName: string;
  statusLabel: string;
  mandateItems: MandateItem[] | null;
  caseId: string;
  caseTitle: string;
  caseName: string;
  canWrite: boolean;
  /** 載入的時間（ISO 字串）。審閱期滿了沒由畫面用它算，伺服器與瀏覽器算出同一個結果。 */
  now: string;
}

export type DraftEditLoad = { kind: 'ok'; view: DraftEditView } | { kind: 'not_found' } | { kind: 'forbidden' };

/** 沒登入時丟 Unauthenticated，由頁面導向登入。一次只執行一個查詢，依序等待（#832）。 */
export async function loadDraftEdit(id: string): Promise<DraftEditLoad> {
  const rc = await requestContext();
  if (rc.kind !== 'org') return { kind: 'forbidden' };
  if (!isUlid(id)) return { kind: 'not_found' };
  try {
    return await withTx(toDbContext(rc), async (tx): Promise<DraftEditLoad> => {
      bindAccessContext(tx, rc);
      await authorize(tx, 'contract.read', { type: 'contract', id });
      const found = await getContract(tx, id);
      if (!found) return { kind: 'not_found' };
      const caseId = await getContractCaseId(tx, id);
      const caseRecord = caseId ? await getCase(tx, caseId) : null;
      if (!caseRecord) return { kind: 'not_found' };
      // 代辦申請的屋主填的三項：草稿讀取時帶入，和 GET /api/contracts/[id] 相同
      const contract =
        found.status === 'draft' && found.contract_type === 'management'
          ? ({ ...found, fields: await withProxyMandatorContact(tx, id, found.fields) } as Contract)
          : found;
      const mandateItems = contract.contract_type === 'management' ? await getMandateItems(tx, id) : null;
      const { canWrite } = await readDocPermissions(tx, id);
      return {
        kind: 'ok',
        view: {
          contract,
          documentName: documentNameOfBound(contract.contract_type, contract.fields),
          statusLabel: contractStatusLabel(contract.status, contract.contract_type),
          mandateItems,
          caseId: caseRecord.id,
          caseTitle: caseRecord.title,
          caseName: caseNameOf(caseRecord.caseKind),
          canWrite,
          now: new Date().toISOString(),
        },
      };
    });
  } catch (error) {
    if (error instanceof Forbidden) return { kind: 'not_found' };
    throw error;
  }
}
