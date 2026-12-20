'use client';

import { useId, useRef, useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/reui/ui/alert-dialog';
import { Button } from '@/components/reui/ui/button';
import { Label } from '@/components/reui/ui/label';
import { Textarea } from '@/components/reui/ui/textarea';
import { postTerminate } from '@/components/mandate-end/mandate-end-api';
import type { CaseDetailMandateEnd } from '@/lib/case-detail/mandate-end';
import { MANDATE_END_NEXT_TEXT } from '@/lib/labels/mandate-end-labels';
import { parseTerminateReason, TERMINATE_REASON_MAX_LENGTH, TERMINATE_REASON_PRIVACY_HINT } from '@/lib/mandate-terminate-rules';

// 新版案件詳情概況的「終止委託」與已結束說明（#1044，規格 #1028 R13）。委託管理與委託租賃共用。
// 要不要出現由載入時決定（lib/case-detail/mandate-end）；真正的授權與狀態檢查在 POST /api/cases/[id]/terminate。
// - 生效中：danger 按鈕開確認視窗。視窗要填終止原因（必填，1 到 200 字），寫明立刻生效、不能復原與刊登下架。
// - 已到期、已終止：只寫結果，沒有操作。到期由每日計時器轉換，畫面沒有到期的操作。
// 原因只放在 POST 本文，不寫進網址與 console。失敗時視窗維持開啟、原因不清空；409 wrong_state 代表案件已不在生效中，重新讀取頁面。
// 危險動作放概況最後，不設 primary（backoffice-ui）。

// danger 樣式用框線加危險色字：預設的 destructive 變體是淡紅底加紅字，對比低於 4.5:1（可用性檢查 axe:color-contrast，#1049）。
const DANGER_TRIGGER = 'border-destructive/50 text-destructive hover:bg-destructive/10 hover:text-destructive';

/** 確認鍵能不能按：原因去掉前後空白後必須是 1 到 200 個字，規則與伺服器同一份。 */
export function terminateConfirmReady(reason: string): boolean {
  return parseTerminateReason({ reason }).ok;
}

interface ConfirmBodyProps {
  reason: string;
  onReason: (next: string) => void;
  error: string | null;
}

/** 確認視窗的內容：原因欄、隱私提示、字數與錯誤。不碰網路，方便測試。 */
export function MandateTerminateConfirmBody({ reason, onReason, error }: ConfirmBodyProps) {
  const reasonId = useId();
  const hintId = useId();
  const errorId = useId();
  const length = [...reason.trim()].length;
  return (
    <div className="flex flex-col gap-3 text-sm">
      <div className="flex flex-col gap-1.5">
        <Label htmlFor={reasonId}>{MANDATE_END_NEXT_TEXT.reasonLabel}</Label>
        <Textarea
          id={reasonId}
          name="terminate-reason"
          rows={3}
          value={reason}
          autoComplete="off"
          aria-required="true"
          aria-describedby={[hintId, error ? errorId : null].filter(Boolean).join(' ')}
          onChange={(e) => onReason(e.target.value)}
        />
        <p id={hintId} className="text-xs text-muted-foreground">
          {TERMINATE_REASON_PRIVACY_HINT}
        </p>
        <p className="text-xs text-muted-foreground tabular-nums">{MANDATE_END_NEXT_TEXT.reasonCounter(length, TERMINATE_REASON_MAX_LENGTH)}</p>
      </div>
      {error && (
        <p id={errorId} role="alert" className="break-words text-destructive">
          {error}
        </p>
      )}
    </div>
  );
}

function Lines({ lines }: { lines: readonly string[] }) {
  return (
    <div className="flex flex-col gap-1">
      {lines.map((line) => (
        <p key={line} className="break-words text-muted-foreground">
          {line}
        </p>
      ))}
    </div>
  );
}

export default function CaseMandateEnd({ caseId, view }: { caseId: string; view: CaseDetailMandateEnd }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | null>(null);
  // 連點時狀態還沒更新，用 ref 擋住第二次送出
  const sending = useRef(false);
  // 成功後到重新讀取完成之前，入口仍在畫面上；這段時間按鈕維持停用
  const [refreshing, startRefresh] = useTransition();

  if (view.phase !== 'active') {
    const lines = [view.phase === 'expired' ? MANDATE_END_NEXT_TEXT.expired : MANDATE_END_NEXT_TEXT.terminated, view.delists ? MANDATE_END_NEXT_TEXT.endedDelist : MANDATE_END_NEXT_TEXT.endedKeep];
    return (
      <section aria-label={MANDATE_END_NEXT_TEXT.endedTitle}>
        <h2 className="flex min-h-9 items-center text-sm font-medium">{MANDATE_END_NEXT_TEXT.endedTitle}</h2>
        <div className="border-t py-3 text-sm">
          <Lines lines={lines} />
        </div>
      </section>
    );
  }
  if (!view.canTerminate) return null;

  const close = () => {
    setOpen(false);
    setError(null);
    // 不可逆的確認不沿用上一次的原因
    setReason('');
  };
  const confirm = async () => {
    if (sending.current || !terminateConfirmReady(reason)) return;
    sending.current = true;
    setBusy(true);
    setError(null);
    const result = await postTerminate(caseId, reason.trim());
    sending.current = false;
    setBusy(false);
    if (!result.ok) {
      setError(result.message);
      // 案件已不在生效中（別人先終止、或剛到期）：重新讀取，讓入口消失
      if (result.code === 'wrong_state') startRefresh(() => router.refresh());
      return;
    }
    close();
    startRefresh(() => router.refresh());
  };

  return (
    <section aria-label={MANDATE_END_NEXT_TEXT.title}>
      <h2 className="flex min-h-9 items-center text-sm font-medium">{MANDATE_END_NEXT_TEXT.title}</h2>
      <div className="flex flex-col gap-3 border-t py-3 text-sm">
        <Lines lines={view.delists ? [MANDATE_END_NEXT_TEXT.activeLead, MANDATE_END_NEXT_TEXT.activeDelist] : [MANDATE_END_NEXT_TEXT.activeLead]} />
        <div>
          <Button size="sm" variant="outline" className={DANGER_TRIGGER} disabled={refreshing} onClick={() => setOpen(true)}>
            {MANDATE_END_NEXT_TEXT.title}
          </Button>
        </div>
      </div>
      <AlertDialog
        open={open}
        onOpenChange={(next) => {
          // 送出中不關閉，避免使用者以為取消了、請求卻已送出
          if (busy) return;
          if (next) setOpen(true);
          else close();
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{MANDATE_END_NEXT_TEXT.confirmTitle(view.caseName)}</AlertDialogTitle>
            <AlertDialogDescription>{MANDATE_END_NEXT_TEXT.confirmBody(view.delists)}</AlertDialogDescription>
          </AlertDialogHeader>
          <MandateTerminateConfirmBody reason={reason} onReason={setReason} error={error} />
          <AlertDialogFooter>
            <AlertDialogCancel disabled={busy}>{MANDATE_END_NEXT_TEXT.confirmCancel}</AlertDialogCancel>
            <Button variant="destructive" className="bg-destructive text-white hover:bg-destructive/90" disabled={busy || !terminateConfirmReady(reason)} aria-busy={busy} onClick={() => void confirm()}>
              {busy ? MANDATE_END_NEXT_TEXT.confirmBusy : MANDATE_END_NEXT_TEXT.confirmOk}
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  );
}
