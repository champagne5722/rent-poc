import type { OrgTx } from '../pg/with-tx';
import { isSigningStatus, type ContractStatus } from '../types';

// 同一件案件同時只有一份進行中的合約（ADR-0006、#1276）。這裡回答下列事項：
// 1. 這份草稿能不能送簽（sendContractConflict）：必須是案件目前的那一份，而且同一件案件沒有另一份在簽署中或已簽完。
// 2. 能不能從舊合約複製新草稿（copyContractConflict）：複製會把目前的那一份換掉，所以有合約正在送簽、簽署中或已簽完時不能複製。
// 3. 目前的草稿刪掉之後，由哪一份接替（draftToPromote）。
// 4. 案件有沒有任何一份合約已簽完（hasCompletedContract），放棄案件要看。
//
// 案件只認得目前的那一份。送出別的合約時，案件拒絕這個事件，合約卻照樣進入簽署中，簽完後案件也不會前進。
// 送簽 API、送簽前檢查與文件頁用同一份判斷。寫入前要先鎖住案件（lockCase），判斷才不會在提交前過期。

export type SendContractConflictCode = 'not_current_contract' | 'other_contract_open';
export type CopyContractConflictCode = 'contract_sending' | 'contract_in_signing' | 'contract_completed';

export interface SendContractConflict {
  code: SendContractConflictCode;
  message: string;
  /** 使用者要去看的那一份合約。案件沒有目前的合約時是 null。 */
  contractId: string | null;
}

export interface CopyContractConflict {
  code: CopyContractConflictCode;
  message: string;
}

interface CaseContract {
  id: string;
  status: ContractStatus;
  current: boolean;
  /** 送簽處理中：已開始建立簽署任務，結果還沒寫回，而且沒有超過時限（migration 0521、0523）。 */
  sending: boolean;
}

/** 能複製為新草稿的狀態：只有已撤回與已拒簽（ADR-0006）。 */
export const isCopySource = (status: ContractStatus): boolean => status === 'voided' || status === 'declined';

async function contractsOf(tx: OrgTx, caseId: string): Promise<CaseContract[]> {
  const { rows } = await tx.query<CaseContract>(
    `SELECT id, status, coalesce(id = org.case_contract_id(org_id, case_id), false) AS current, org.contract_sending(org_id, id) AS sending
       FROM org.contracts WHERE case_id = $1 AND org_id = current_setting('app.org_id', true) ORDER BY created_at DESC, id DESC`,
    [caseId],
  );
  return rows;
}

function notCurrentMessage(current: CaseContract | undefined): string {
  if (!current) return '這件案件沒有目前的合約，請從已撤回或已拒簽的合約複製新草稿';
  if (current.status === 'draft') return '這一份不是案件目前的合約，請改送目前的那一份';
  if (current.status === 'completed') return '這一份不是案件目前的合約，目前的那一份已簽署完成';
  if (isSigningStatus(current.status)) return '這一份不是案件目前的合約，目前的那一份正在簽署中';
  return '這一份不是案件目前的合約，請從目前的那一份複製新草稿';
}

/** 這份草稿不能送簽的原因。能送時是 null。 */
export async function sendContractConflict(tx: OrgTx, caseId: string, contractId: string): Promise<SendContractConflict | null> {
  const contracts = await contractsOf(tx, caseId);
  const current = contracts.find((c) => c.current);
  // #1276 之前的舊資料：不是目前的那一份已經送出或簽完
  const others = contracts.filter((c) => c.id !== contractId && !c.current);
  const signing = others.find((c) => isSigningStatus(c.status));
  const completed = others.find((c) => c.status === 'completed');
  // 目前的那一份已撤回、已拒簽或不存在時，原本要請使用者複製新草稿。另一份在簽署中或已簽完時複製也會被擋，所以先說另一份
  const mustCopy = !current || isCopySource(current.status);
  if (current?.id !== contractId && !(mustCopy && (signing || completed))) return { code: 'not_current_contract', message: notCurrentMessage(current), contractId: current?.id ?? null };
  if (signing) return { code: 'other_contract_open', message: `案件的另一份合約正在簽署中，請先撤回那一份，再${current?.id === contractId ? '送簽' : '複製新草稿'}`, contractId: signing.id };
  if (completed) return { code: 'other_contract_open', message: '案件的另一份合約已由雙方簽完，不能再送簽這一份', contractId: completed.id };
  return null;
}

/** 不能從舊合約複製新草稿的原因。能複製時是 null。 */
export async function copyContractConflict(tx: OrgTx, caseId: string): Promise<CopyContractConflict | null> {
  const contracts = await contractsOf(tx, caseId);
  if (contracts.some((c) => c.status === 'completed')) return { code: 'contract_completed', message: '案件的合約已由雙方簽完，不能再複製新草稿' };
  if (contracts.some((c) => isSigningStatus(c.status))) return { code: 'contract_in_signing', message: '案件有合約正在簽署中，請先撤回那一份，再複製新草稿' };
  if (contracts.some((c) => c.sending)) return { code: 'contract_sending', message: '案件的合約正在送簽，暫時不能複製新草稿，請稍後重新整理再試' };
  return null;
}

/**
 * 目前的草稿刪掉之後，要接替它的那一份：剩下的草稿中最新的。案件還有目前的合約、或沒有草稿時是 null。
 * 不接替的話，剩下的草稿永遠送不出去。
 */
export async function draftToPromote(tx: OrgTx, caseId: string): Promise<string | null> {
  const contracts = await contractsOf(tx, caseId);
  if (contracts.some((c) => c.current)) return null;
  return contracts.find((c) => c.status === 'draft')?.id ?? null;
}

/** 案件有沒有任何一份合約已由雙方簽完，不只看目前的那一份。 */
export async function hasCompletedContract(tx: OrgTx, caseId: string): Promise<boolean> {
  return (await contractsOf(tx, caseId)).some((c) => c.status === 'completed');
}
