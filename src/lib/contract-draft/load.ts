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
import { checkContractSendForView, contractAsSent, defaultSendMethod, loadSendFacts, type SendCheckReason, type SendFacts } from '../contracts/send-check';
import { withCorrectedTenantEmail } from '../contracts/tenant-email';
import { dbNow } from '../pg/clock';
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
  /** 送簽前檢查（#1167），和送簽 API 同一份判斷。草稿且能寫入才有；檢查失敗是 null；其他沒有這個欄位。 */
  sendCheck?: { sendable: boolean; reasons: SendCheckReason[] } | null;
}

export type DraftEditLoad = { kind: 'ok'; view: DraftEditView } | { kind: 'not_found' } | { kind: 'forbidden' };

/** 沒登入時丟 Unauthenticated，由頁面導向登入。一次只執行一個查詢，依序等待（#832）。 */
export async function loadDraftEdit(id: string): Promise<DraftEditLoad> {
  const rc = await requestContext();
  if (rc.kind !== 'org') return { kind: 'forbidden' };
  if (!isUlid(id)) return { kind: 'not_found' };
  try {
    const read = await withTx(toDbContext(rc), async (tx): Promise<{ load: DraftEditLoad; facts: SendFacts | null; now: Date | null }> => {
      bindAccessContext(tx, rc);
      await authorize(tx, 'contract.read', { type: 'contract', id });
      const found = await getContract(tx, id);
      if (!found) return { load: { kind: 'not_found' }, facts: null, now: null };
      const caseId = await getContractCaseId(tx, id);
      const caseRecord = caseId ? await getCase(tx, caseId) : null;
      if (!caseRecord) return { load: { kind: 'not_found' }, facts: null, now: null };
      // 代辦申請的屋主填的三項：草稿讀取時帶入，和 GET /api/contracts/[id] 相同
      const contract =
        found.status === 'draft' && found.contract_type === 'management'
          ? ({ ...found, fields: await withProxyMandatorContact(tx, id, found.fields) } as Contract)
          : found;
      const mandateItems = contract.contract_type === 'management' ? await getMandateItems(tx, id) : null;
      const { canWrite } = await readDocPermissions(tx, id);
      // 送簽前檢查（#1167）：交易內只讀事實，判斷（產 PDF 算附件頁頁碼、查執業人員登錄）在交易外。只有能送簽的人看得到原因
      const facts = canWrite && contract.status === 'draft' ? await loadSendFacts(tx, await contractAsSent(tx, contract)) : null;
      const now = facts ? await dbNow(tx) : null;
      const load: DraftEditLoad = {
        kind: 'ok',
        view: {
          // 乙方在案件更正過 email 時帶入更正後的（#1268），畫面才和預覽、送簽的相同。
          // 送簽前檢查用的是帶入之前的 contract：contractAsSent 自己帶入，才看得出內容變了、要重新交付
          contract: await withCorrectedTenantEmail(tx, contract),
          documentName: documentNameOfBound(contract.contract_type, contract.fields),
          statusLabel: contractStatusLabel(contract.status, contract.contract_type),
          mandateItems,
          caseId: caseRecord.id,
          caseTitle: caseRecord.title,
          caseName: caseNameOf(caseRecord.caseKind),
          canWrite,
        },
      };
      return { load, facts, now };
    });
    if (read.load.kind === 'ok' && read.facts && read.now) {
      const check = await checkContractSendForView(read.facts, defaultSendMethod(read.facts.contract), read.now);
      read.load.view.sendCheck = check ? { sendable: check.sendable, reasons: check.reasons } : null;
    }
    return read.load;
  } catch (error) {
    if (error instanceof Forbidden) return { kind: 'not_found' };
    throw error;
  }
}
