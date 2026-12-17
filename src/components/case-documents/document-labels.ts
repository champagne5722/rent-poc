// 案件的其他簽署文件與仲介成交的租約：畫面文字（#855）。

import type { CaseDocumentView } from '@/lib/case-documents/view';

export const DOCUMENT_NAMES: Readonly<Record<CaseDocumentView['type'], string>> = {
  sublease_consent: '附件二 轉租同意確認書',
  property_disclosure: '不動產說明書',
};

const STATUS_TEXT: Readonly<Record<NonNullable<CaseDocumentView['status']>, string>> = {
  draft: '還沒送簽',
  signing: '簽署中',
  completed: '已完成',
  declined: '被拒簽',
  voided: '已撤回',
};

export function documentStatusText(document: Pick<CaseDocumentView, 'type' | 'status'>): string {
  if (document.status) return STATUS_TEXT[document.status];
  return document.type === 'property_disclosure' ? '等經紀業者上傳' : '還沒送簽';
}

/** 這份文件現在要誰做什麼。沒有要做的事時是 null。 */
export function documentHint(document: CaseDocumentView): string | null {
  if (document.type === 'sublease_consent') {
    if (document.status === 'completed' || document.status === 'signing') return null;
    return document.canSend ? '出租人簽完附件二，案件才會生效。' : '送簽包租契約書時，附件二會一起送給出租人。';
  }
  if (document.status === 'completed' || document.status === 'signing') return null;
  if (document.status === null || document.status === 'declined' || document.status === 'voided') return '請經紀業者在自己的委託租賃案件上傳不動產說明書。';
  if (!document.brokerAssigned) return '請經紀業者指派經紀人。';
  return '不動產說明書完成簽署後，租賃契約書才能送簽。';
}
