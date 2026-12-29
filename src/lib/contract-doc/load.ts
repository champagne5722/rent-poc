import { authorize, bindAccessContext, Forbidden } from '../authorize';
import { currentDocument } from '../case-documents/repository';
import { getCase, getOrgName, listCaseMembers } from '../case-store';
import { copyContractConflict, isCopySource } from '../case-store/current-contract';
import { getContract, getContractCaseId, getContractRelations, listContractEvents } from '../contracts';
import { requestContext } from '../current-request-context';
import { getMandateItems } from '../mandate-schedule/repository';
import { withTx } from '../pg/database';
import type { OrgTx } from '../pg/with-tx';
import { isUlid } from '../pg/ulid';
import { toDbContext } from '../request-context';
import { contractSubject, signing } from '../signing-module';
import { withPlatformParties } from '../contracts/platform-parties';
import { checkContractSendForView, contractAsSent, loadSendFacts, type SendFacts } from '../contracts/send-check';
import { dbNow } from '../pg/clock';
import { contractDocOf, type ContractDocInput } from './derive';
import { filesNeedRefetch } from './refetch';
import { loadContractDocForMember } from './member-load';
import { readDocPermissions } from './permissions';
import type { ContractDocMemberView } from './member-view';
import { contractSignedOn } from './signed-on';
import type { ContractDocView } from './view';

// 文件頁的資料載入（#914）。頁面在 server component 呼叫它；網址的 id 是 org.contracts.id。
// 讀得到的範圍由 authorize('contract.read') 與列層級安全（RLS）決定，和舊版合約詳情相同：
// 格式錯誤的 id、別的組織的合約、不存在的合約、沒有權限，對外同一個結果（not_found）。
// 沒有案件的舊合約（執業主體的合約、遷移前的合約）沒有「案件 › 文件」的麵包屑，回 no_case，頁面改用舊版。

/** 這份合約是從哪一筆刊登的詢問擬出來的（詢問擬約時記下合約編號）。自己組織的刊登才找得到。 */
async function listingOf(tx: OrgTx, contractId: string): Promise<ContractDocInput['listing']> {
  const { rows } = await tx.query<{ id: string; status: 'draft' | 'published' | 'unlisted' }>(
    `SELECT l.id, l.status FROM org.listing_inquiries i JOIN org.listings l ON l.org_id = i.org_id AND l.id = i.listing_id
      WHERE i.contract_id = $1 AND i.org_id = current_setting('app.org_id', true) ORDER BY i.created_at DESC LIMIT 1`,
    [contractId],
  );
  return rows[0] ?? null;
}

export type ContractDocLoad =
  | { kind: 'ok'; doc: ContractDocView }
  // 案件成員（屋主、委託人）的縮減檢視（#952）。完整的文件頁不變
  | { kind: 'member'; doc: ContractDocMemberView }
  | { kind: 'not_found' }
  | { kind: 'no_case' }
  // 不是組織身分
  | { kind: 'forbidden' };

/**
 * 載入一份合約的文件頁資料。沒登入時丟 Unauthenticated，由頁面導向登入。
 * 同一個交易只有一條連線，一次只能執行一個查詢：依序等待，不用 Promise.all（#832）。
 */
export async function loadContractDoc(id: string): Promise<ContractDocLoad> {
  const rc = await requestContext();
  if (rc.kind !== 'org') return { kind: 'forbidden' };
  if (!isUlid(id)) return { kind: 'not_found' };

  let read: (Omit<ContractDocInput, 'progress'> & { sendFacts: SendFacts | null; sendAt: Date | null }) | 'no_case' | null;
  try {
    read = await withTx(toDbContext(rc), async (tx) => {
      bindAccessContext(tx, rc);
      await authorize(tx, 'contract.read', { type: 'contract', id });
      const contract = await getContract(tx, id);
      if (!contract) return null;
      const caseId = await getContractCaseId(tx, id);
      const caseRecord = caseId ? await getCase(tx, caseId) : null;
      if (!caseRecord) return 'no_case' as const;
      const hostName = (await getOrgName(tx, caseRecord.orgId)) ?? '';
      const members = (await listCaseMembers(tx, caseRecord.id)).filter((m) => m.validUntil === null);
      const events = await listContractEvents(tx, id);
      const mandateItems = contract.contract_type === 'management' ? await getMandateItems(tx, id) : null;
      const relations = await getContractRelations(tx, contract);
      const listing = await listingOf(tx, id);
      const signedOn = await contractSignedOn(tx, id);
      const documents: ContractDocInput['documents'][number][] = [];
      for (const type of ['sublease_consent', 'property_disclosure'] as const) {
        const document = await currentDocument(tx, caseRecord.id, type);
        if (document) documents.push({ type, status: document.status });
      }
      const { canWrite, canVoid, canSign, canRefetch } = await readDocPermissions(tx, id);
      // 送簽前檢查（#1116）：和送簽 API 同一份判斷。只有能送簽的人看得到缺項；交易內只讀事實，判斷在交易外
      const sendFacts: SendFacts | null = canWrite && contract.status === 'draft' ? await loadSendFacts(tx, await contractAsSent(tx, contract)) : null;
      const sendAt = sendFacts ? await dbNow(tx) : null;
      // 複製為新草稿（#1276）：和複製 API 同一份判斷，不給按了會失敗的按鈕
      const copyConflict = isCopySource(contract.status) ? ((await copyContractConflict(tx, caseRecord.id))?.code ?? null) : null;
      return {
        sendFacts,
        sendAt,
        copyConflict,
        canWrite,
        canVoid,
        canSign,
        canRefetch,
        // 草稿的當事人在記憶體帶入平台的資料（屋主核對過的姓名、更正後的 email），和送簽的相同（#1286）
        contract: await withPlatformParties(tx, contract),
        caseRecord: { id: caseRecord.id, title: caseRecord.title, caseKind: caseRecord.caseKind, state: caseRecord.state },
        hostName,
        members,
        events,
        derivedContracts: relations.derived_contracts,
        mandateItems,
        listing,
        signedOn,
        documents,
      };
    });
  } catch (error) {
    if (!(error instanceof Forbidden)) throw error;
    read = null;
  }
  // 主辦組織路徑讀不到時，改走案件成員路徑（#952）。兩條路徑的「找不到」是同一個結果
  if (read === null) return loadContractDocForMember(rc, id);
  if (read === 'no_case') return { kind: 'no_case' };

  // 簽署任務在簽署模組，交易外讀（ADR-0012 決議 10），和舊版合約詳情相同
  const progress = await signing.getProgress(contractSubject(id));
  // 簽署文件有沒有缺只有補抓按鈕要用：已完成、而且登入者能補抓時才查
  const filesMissing = read.canRefetch && read.contract.status === 'completed' ? filesNeedRefetch(await signing.listFiles(contractSubject(id))) : false;
  // 送簽前檢查的判斷要產 PDF 算附件頁頁碼、查執業人員登錄，所以放在交易外，不佔著資料庫連線
  const { sendFacts, sendAt, ...input } = read;
  const sendCheck = sendFacts && sendAt ? await checkContractSendForView(sendFacts, null, sendAt) : null;
  return { kind: 'ok', doc: contractDocOf({ ...input, progress, filesMissing, sendCheck }) };
}
