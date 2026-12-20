import type { CaseDocumentType } from '../case-documents/repository';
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
  return { type, send, download };
}
