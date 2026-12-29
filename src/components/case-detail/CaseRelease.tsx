'use client';

import { useRef, useState, useTransition } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/reui/ui/alert-dialog';
import { Button } from '@/components/reui/ui/button';
import { postRelease } from '@/components/mandate-end/mandate-end-api';
import { DANGER_TRIGGER } from '@/components/workspace/danger-trigger';
import type { CaseDetailRelease } from '@/lib/case-detail/release';
import { CASE_RELEASE_TEXT } from '@/lib/labels/mandate-end-labels';

// 新版案件詳情概況的「結束此案件」（#1784）：退租中的代管租賃案件，委託已失效。
// 要不要出現由載入時決定（lib/case-detail/release）；授權、狀態與還沒取消的應收期別由 POST /api/cases/[id]/release 檢查。
// 被擋下時視窗維持開啟，照伺服器的說明寫出誰要先做什麼；要先取消的應收期別在上面那一區。

/** 說明的句子。屋主不能登入時不請屋主按。 */
export function releaseLines(view: CaseDetailRelease): string[] {
  const who = view.canRelease ? CASE_RELEASE_TEXT.hostAdmin : CASE_RELEASE_TEXT.hostStaff;
  if (view.ownerCannotSignIn) return [CASE_RELEASE_TEXT.hostLeadProxyOwner, ...(view.canRelease ? [] : [who]), CASE_RELEASE_TEXT.ownerOutside];
  return [CASE_RELEASE_TEXT.hostLead, who, CASE_RELEASE_TEXT.ownerOutside];
}

/**
 * 屋主在新版案件頁的入口（#1784）：屋主從資產總覽、物件頁與案件列表點進來的是這一頁，結束此案件與記錄結算在屋主的案件頁。
 * 取消應收期別直接放在這一頁（概況裡排在這一區的前面），擋下的訊息請屋主「開啟這個案件」去按，說的就是這裡。
 */
export function CaseOwnerActions({ href }: { href: string }) {
  return (
    <section aria-label={CASE_RELEASE_TEXT.ownerActionsTitle}>
      <h2 className="flex min-h-9 items-center text-sm font-medium">{CASE_RELEASE_TEXT.ownerActionsTitle}</h2>
      <div className="flex flex-col gap-3 border-t py-3 text-sm">
        <p className="break-words text-muted-foreground">{CASE_RELEASE_TEXT.ownerActionsLead}</p>
        <div>
          <Button size="sm" variant="outline" asChild>
            <Link href={href}>{CASE_RELEASE_TEXT.ownerActionsLink}</Link>
          </Button>
        </div>
      </div>
    </section>
  );
}

export default function CaseRelease({ caseId, view }: { caseId: string; view: CaseDetailRelease }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // 連點時狀態還沒更新，用 ref 擋住第二次送出
  const sending = useRef(false);
  // 成功後到重新讀取完成之前，入口仍在畫面上；這段時間按鈕維持停用
  const [refreshing, startRefresh] = useTransition();

  const change = (next: boolean) => {
    // 送出中不關閉，避免使用者以為取消了、請求卻已送出
    if (busy) return;
    setOpen(next);
    setError(null);
  };
  const confirm = async () => {
    if (sending.current) return;
    sending.current = true;
    setBusy(true);
    setError(null);
    const result = await postRelease(caseId);
    sending.current = false;
    setBusy(false);
    if (!result.ok) {
      setError(result.message);
      return;
    }
    setOpen(false);
    startRefresh(() => router.refresh());
  };

  return (
    <section aria-label={CASE_RELEASE_TEXT.title}>
      <h2 className="flex min-h-9 items-center text-sm font-medium">{CASE_RELEASE_TEXT.title}</h2>
      <div className="flex flex-col gap-3 border-t py-3 text-sm">
        <div className="flex flex-col gap-1">
          {releaseLines(view).map((line) => (
            <p key={line} className="break-words text-muted-foreground">
              {line}
            </p>
          ))}
        </div>
        {view.canRelease && (
          <div>
            <Button size="sm" variant="outline" className={DANGER_TRIGGER} disabled={refreshing} onClick={() => change(true)}>
              {CASE_RELEASE_TEXT.submit}
            </Button>
          </div>
        )}
      </div>
      <AlertDialog open={open} onOpenChange={change}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{CASE_RELEASE_TEXT.confirmTitle}</AlertDialogTitle>
            <AlertDialogDescription>{CASE_RELEASE_TEXT.confirmBody}</AlertDialogDescription>
          </AlertDialogHeader>
          {error && (
            <p role="alert" className="break-words text-sm text-destructive">
              {error}
            </p>
          )}
          <AlertDialogFooter>
            <AlertDialogCancel disabled={busy}>{CASE_RELEASE_TEXT.confirmCancel}</AlertDialogCancel>
            <Button variant="destructive" className="bg-destructive text-white hover:bg-destructive/90" disabled={busy} aria-busy={busy} onClick={() => void confirm()}>
              {busy ? CASE_RELEASE_TEXT.busy : CASE_RELEASE_TEXT.confirmOk}
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  );
}
