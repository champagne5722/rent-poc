import type { CaseDocumentType } from '../case-documents/repository';
import { partyLabels, practitionerTitle } from '../labels';
import type { SignerRole } from '../types';
import type { CaseDetailDocumentAction } from './view';

// 案件詳情文件項目列上的操作（#1047）。純函式：輸入是載入時讀到的事實，輸出是畫面要的形狀。

export const DOC_ACTION_NAMES: Readonly<Record<CaseDocumentType, string>> = {
  sublease_consent: '附件二 轉租同意確認書',
  property_disclosure: '不動產說明書',
};
const SEND_LABEL: Readonly<Record<CaseDocumentType, string>> = { sublease_consent: '重送附件二', property_disclosure: '送簽不動產說明書' };
const DOWNLOAD_LABEL: Readonly<Record<CaseDocumentType, string>> = { sublease_consent: '下載附件二', property_disclosure: '下載不動產說明書' };

export interface DocumentActionInput {
  type: CaseDocumentType;
  documentId: string | null;
  status: 'draft' | 'signing' | 'completed' | 'declined' | 'voided' | null;
  /** 登入者能不能送簽（`contract.draft_send`）。 */
  canWrite: boolean;
  /** 這個情境下要不要出現送簽按鈕：附件二是「送失敗」，說明書是「還沒簽完」。 */
  shown: boolean;
  /** 現在不能送的原因；能送是 null。原因來自送簽 API 用的同一份檢查。 */
  blockedReason: string | null;
  recipients: readonly { role: string; name: string }[];
  /** 登入者能不能撤回（`contract.void`）。和送簽權限分開，委託無效時仍能撤回。 */
  canVoid: boolean;
  /** 案件在簽署中。撤回 API 只在這個狀態放行（`contract.void`）。 */
  caseSigning: boolean;
  /** 簽署任務的簽署人，依簽署順序；沒有簽署任務是空陣列。 */
  signers: readonly { role: SignerRole; name: string; status: 'pending' | 'signed' | 'declined' }[];
}

const LEASE_PARTIES = partyLabels('lease');
const SIGNER_ROLE_LABEL: Readonly<Record<SignerRole, string>> = {
  practitioner: practitionerTitle('real_estate_broker'),
  party_a: LEASE_PARTIES.partyA,
  party_b: LEASE_PARTIES.partyB,
  co_owner: '共有人',
};

/** 已收到簽署通知的簽署人：簽署依序進行，已簽的與輪到的那一位已收到通知，後面還沒輪到的沒有。 */
function notifiedOf(signers: DocumentActionInput['signers']) {
  const turn = signers.findIndex((s) => s.status === 'pending');
  return signers
    .filter((s, i) => s.status === 'signed' || i === turn)
    .map((s) => ({ role: SIGNER_ROLE_LABEL[s.role], name: s.name, signed: s.status === 'signed' }));
}

export function documentActionOf(input: DocumentActionInput): CaseDetailDocumentAction {
  const { type } = input;
  const send =
    input.canWrite && input.shown
      ? {
          label: SEND_LABEL[type],
          enabled: input.blockedReason === null,
          disabledReason: input.blockedReason,
          recipients: [...input.recipients],
          documentName: DOC_ACTION_NAMES[type],
        }
      : null;
  const download = input.status === 'completed' && input.documentId !== null ? { documentId: input.documentId, label: DOWNLOAD_LABEL[type] } : null;
  const withdraw =
    input.canVoid && input.caseSigning && input.status === 'signing' && input.documentId !== null
      ? { label: '撤回' as const, documentId: input.documentId, documentName: DOC_ACTION_NAMES[type], notified: notifiedOf(input.signers) }
      : null;
  return { type, send, download, withdraw };
}
