import type { DocumentStatus, SpineStep } from './progress';

// 案件模型的畫面名稱。骨幹步驟取自 GLOSSARY「骨幹」，文件項目的狀態取自 progress.ts 的 DOCUMENT_STATUSES 說明。

export const SPINE_STEP_LABELS: Record<SpineStep, string> = {
  create: '建立',
  parties: '確認當事人',
  documents: '準備合約與文件',
  signing: '簽署',
  ongoing: '進行中',
  ended: '結束',
};

export const DOCUMENT_STATUS_LABELS: Record<DocumentStatus, string> = {
  blocked: '被擋住',
  todo: '待準備',
  in_review: '審閱期中',
  ready: '待送簽',
  signing: '簽署中',
  done: '已完成',
  not_applicable: '不適用',
};
