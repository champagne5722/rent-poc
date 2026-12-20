// 案件的其他簽署文件與仲介成交的租約：畫面文字（#855）。

import type { CaseDocumentView } from '@/lib/case-documents/view';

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
