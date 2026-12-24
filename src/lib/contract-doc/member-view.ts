import type { CaseMemberRelation } from '../cases';
import { masterLeaseDownloadAvailable, masterLeaseDownloadUrl } from '../master-lease-download-view';
import type { StatusTone } from '../status-presentation';
import type { ContractStatus } from '../types';
import type { ContractDocView, SignStatus } from './view';

// 案件成員的縮減檢視（#952，規格 #992，ADR-0117）。純函式，沒有 I/O，client 與 server 都能引用。
// 白名單：toMemberContractDoc 逐欄位複製，不展開完整檢視。完整的文件頁日後多出的欄位，成員預設看不到。
// 當事人與簽署人只有法定稱謂，沒有名稱、電話、email 與備註；下一步的句子由稱謂重組，不沿用含名稱與拒簽原因的原句。

export interface ContractDocMemberSigner {
  order: number;
  /** 法定稱謂。 */
  role: string;
  status: SignStatus;
  statusLabel: string;
  /** 已簽的日期（台北日期）；還沒簽是 null。 */
  signedOn: string | null;
}

export interface ContractDocMemberView {
  /** 網址上的代號：合約的 ID。 */
  id: string;
  caseId: string;
  /** 麵包屑的案件名稱：資產名稱。 */
  caseTitle: string;
  /** 法定文件名，當標題。 */
  documentName: string;
  statusLabel: string;
  nextStep: { headline: string; tone: StatusTone };
  /** 當事人的法定稱謂，不含名稱。 */
  parties: { title: string }[];
  signing: ContractDocMemberSigner[];
  /** 已完成合約的已簽 PDF 下載連結；這個身分現在下載不到時是 null。 */
  signedPdfHref: string | null;
  /** 包租契約書簽完之後的實際簽約日（#1315）。和完整檢視同一個值，沒有時是 null。 */
  contractDate: string | null;
}

/**
 * 這個案件成員得不得讀縮減檢視（規格 #992「誰看到什麼」）。
 * 包租與代管租賃案件看屋主（`lessor`），委託管理與委託租賃案件看委託人（`mandator`）。
 * 轉租案件的屋主（`owner`）、自管租賃、經紀業者與其他關係都不得。
 * 這只決定要不要走縮減檢視；成員資格、動作與案件狀態由 `withCaseMemberTx` 另外檢查。
 */
export function memberReadsContractDoc(c: { caseKind: string; businessType: string | null }, relations: readonly CaseMemberRelation[]): boolean {
  switch (c.caseKind) {
    case 'master_lease':
      return relations.includes('lessor');
    case 'lease':
      return c.businessType === 'managed' && relations.includes('lessor');
    case 'management':
    case 'letting_mandate':
      return relations.includes('mandator');
    default:
      return false;
  }
}

function nextStepOf(view: ContractDocView, status: ContractStatus): ContractDocMemberView['nextStep'] {
  switch (status) {
    case 'draft':
      return { headline: '還沒送簽', tone: 'neutral' };
    case 'completed':
      return { headline: '已完成，所有簽署人都已簽署', tone: 'success' };
    case 'voided':
      return { headline: '已撤回', tone: 'warning' };
    case 'declined': {
      const declined = view.signing.find((s) => s.status === 'declined');
      return { headline: `${declined?.role ?? '簽署人'}已拒簽`, tone: 'error' };
    }
    default: {
      const current = view.signing.find((s) => s.status === 'current');
      return current ? { headline: `輪到${current.role}簽署`, tone: 'progress' } : { headline: view.statusLabel, tone: 'progress' };
    }
  }
}

export interface ToMemberContractDocInput {
  contractStatus: ContractStatus;
  /** 呼叫端確定這個身分現在下載得到時才給。 */
  signedPdfHref?: string | null;
}

export function toMemberContractDoc(view: ContractDocView, input: ToMemberContractDocInput): ContractDocMemberView {
  return {
    id: view.id,
    caseId: view.caseId,
    caseTitle: view.caseTitle,
    documentName: view.documentName,
    statusLabel: view.statusLabel,
    nextStep: nextStepOf(view, input.contractStatus),
    parties: view.parties.map((p) => ({ title: p.title })),
    signing: view.signing.map((s) => ({ order: s.order, role: s.role, status: s.status, statusLabel: s.statusLabel, signedOn: s.signedOn })),
    signedPdfHref: input.signedPdfHref ?? null,
    contractDate: view.contractDate,
  };
}

/**
 * 已簽 PDF 的下載連結：沿用既有的 `/api/cases/[id]/master-lease-contract`，它只服務包租案件（ADR-0117 決議 1，不新增動作）。
 * 其他案件種類沒有成員可用的下載 route，不給連結，畫面不會出現按鈕。
 */
export function memberSignedPdfHref(c: { caseKind: string; caseId: string; isCurrent: boolean }, contractStatus: ContractStatus): string | null {
  // 下載 route 依案件取「目前的合約」的 PDF，所以只有案件目前的合約才給連結，舊的合約頁不會下載到別份
  return c.caseKind === 'master_lease' && masterLeaseDownloadAvailable({ isCurrent: c.isCurrent, status: contractStatus }) ? masterLeaseDownloadUrl(c.caseId) : null;
}
