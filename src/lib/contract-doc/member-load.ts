import { Forbidden } from '../authorize';
import { getCase, withCaseMemberTx } from '../case-store';
import { getContract, getContractCaseId } from '../contracts';
import { withTx } from '../pg/database';
import type { RequestContext } from '../request-context';
import { contractSubject } from '../signing-module';
import { readSigningProgressInTx } from '../signing-module/progress-in-tx';
import { contractDocOf } from './derive';
import { contractSignedOn } from './signed-on';
import { memberReadsContractDoc, memberSignedPdfHref, toMemberContractDoc, type ContractDocMemberView } from './member-view';

// 案件成員讀文件頁的縮減檢視（#952，規格 #992，ADR-0117）。
//
// 呼叫時機：主辦組織路徑（load.ts）回「找不到」之後。所以這裡的「找不到」必須和主辦組織路徑的「找不到」是同一個結果，
// 呼叫者不得由回應得知別的組織有沒有這份合約（ADR-0016 決議 15、ADR-0023 決議 6）。
//
// 做法：
// 1. 從合約 ID 找案件 ID。用 party 脈絡讀 org.contracts：合約的 `member_read` 政策只放行「目前身分在這個案件有效、而且關係在名單裡」的列，
//    不是成員、關係已結束與不存在的合約都是零列。只取案件 ID，不取任何合約內容。不新增定義者函式，不放寬 resolveObject。
// 2. withCaseMemberTx（ADR-0016 決議 16）：成員資格、動作 `contract.read` 與案件狀態先檢查，再切到案件所在的組織讀。
//    這個交易看得到整個組織的資料，所以這裡的查詢一律用 `tx.caseId` 過濾，並確認合約屬於這個案件。
// 3. 白名單 mapper（member-view.ts）把結果換成縮減檢視。簽署進度在同一個交易讀（簽署模組的 readSigningProgressInTx，只讀資料庫）。
//
// 一切不符的情況（不是成員、關係已結束、轉租的屋主、經紀業者等其他關係、草稿合約、合約屬於別的案件、不存在）都回 not_found。

export type ContractDocMemberLoad = { kind: 'member'; doc: ContractDocMemberView } | { kind: 'not_found' };

const NOT_FOUND: ContractDocMemberLoad = { kind: 'not_found' };

export async function loadContractDocForMember(rc: Extract<RequestContext, { kind: 'org' }>, contractId: string): Promise<ContractDocMemberLoad> {
  const caseId = await withTx({ kind: 'party', partyId: rc.partyId }, async (tx) => {
    const { rows } = await tx.query<{ case_id: string | null }>('SELECT case_id FROM org.contracts WHERE id = $1 LIMIT 1', [contractId]);
    return rows[0]?.case_id ?? null;
  });
  if (caseId === null) return NOT_FOUND;

  try {
    return await withCaseMemberTx(rc, { caseId, action: 'contract.read' }, async (tx): Promise<ContractDocMemberLoad> => {
      const record = await getCase(tx, tx.caseId);
      if (!record || !memberReadsContractDoc({ caseKind: record.caseKind, businessType: record.businessType }, tx.relations)) return NOT_FOUND;
      const contract = await getContract(tx, contractId);
      // 草稿沒送簽，還不是成員的文件。合約必須屬於這個案件
      if (!contract || contract.status === 'draft' || (await getContractCaseId(tx, contractId)) !== tx.caseId) return NOT_FOUND;
      const progress = await readSigningProgressInTx(tx, contractSubject(contractId));
      const signedOn = await contractSignedOn(tx, contractId);
      // 完整檢視的推導函式照舊用，但不餵它任何名稱、事件與合約條件相關的輸入；輸出再經白名單 mapper
      const view = contractDocOf({
        contract,
        caseRecord: { id: record.id, title: record.title, caseKind: record.caseKind, state: record.state },
        hostName: '',
        members: [],
        events: [],
        progress,
        signedOn,
        mandateItems: null,
        listing: null,
        documents: [],
        canWrite: false,
        canVoid: false,
        canSign: false,
      });
      return { kind: 'member', doc: toMemberContractDoc(view, { contractStatus: contract.status, signedPdfHref: memberSignedPdfHref({ caseKind: record.caseKind, caseId: record.id, isCurrent: record.currentContractId === contractId }, contract.status) }) };
    });
  } catch (error) {
    if (error instanceof Forbidden) return NOT_FOUND;
    throw error;
  }
}
