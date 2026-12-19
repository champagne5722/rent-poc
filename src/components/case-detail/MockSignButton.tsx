'use client';

import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { Button } from '@/components/reui/ui/button';
import { mockSign } from './mock-sign';

// 文件項目的「模擬目前的簽署人簽署」（#969）。只在模擬簽署服務商的環境、而且身分能模擬時由案件詳情放進項目（mockSignDocumentId）。
// 回饋：按下後按鈕停用並寫「簽署中…」；成功寫結果並重新讀取案件頁；失敗寫原因。

export default function MockSignButton({ caseId, documentId }: { caseId: string; documentId: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [refreshing, startRefresh] = useTransition();
  const [feedback, setFeedback] = useState<{ ok: boolean; message: string } | null>(null);
  const working = busy || refreshing;

  const run = async () => {
    setBusy(true);
    setFeedback(null);
    const result = await mockSign(caseId, documentId);
    setFeedback(result);
    setBusy(false);
    if (result.ok) startRefresh(() => router.refresh());
  };

  return (
    <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1">
      <Button size="sm" variant="outline" disabled={working} aria-busy={working} onClick={() => void run()}>
        模擬目前的簽署人簽署
      </Button>
      <span role="status" className={feedback && !feedback.ok ? 'text-xs text-destructive' : 'text-xs text-muted-foreground'}>
        {working ? '簽署中…' : (feedback?.message ?? '')}
      </span>
    </div>
  );
}
