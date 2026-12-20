'use client';

import { useState } from 'react';
import InfoTemplate from '@/components/reui/templates/InfoTemplate';
import { FORBIDDEN_NOTICE } from '@/lib/design-system/view';
import { EMPTY_GUIDED, demoDetailView, demoGuidedView, type GuidedDraft } from '@/lib/design-system/demo-views';

// 資訊頁版型的示範頁（#1132）：同一頁示範詳情（mode=detail）與引導式建立（mode=guided），固定的示範資料。只選版型並傳資料（G5）。
// 引導式建立的欄位只存在這個畫面，不送出到任何地方；按「下一步」只檢查必填，示範錯誤怎麼顯示。
export default function DemoInfo({ mode, forbidden = false }: { mode: 'detail' | 'guided'; forbidden?: boolean }) {
  const [draft, setDraft] = useState<GuidedDraft>(EMPTY_GUIDED);
  const [submitted, setSubmitted] = useState(false);
  if (forbidden) {
    const base = demoDetailView();
    return <InfoTemplate list={base.list} title={base.title} sections={[]} aside={{}} notice={FORBIDDEN_NOTICE} />;
  }
  if (mode === 'detail') return <InfoTemplate {...demoDetailView()} />;
  return <InfoTemplate {...demoGuidedView(draft, submitted, { onChange: (next) => setDraft((d) => ({ ...d, ...next })), onSubmit: () => setSubmitted(true) })} />;
}
