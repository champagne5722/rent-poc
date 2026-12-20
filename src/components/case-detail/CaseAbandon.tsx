'use client';

import { useId, useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/reui/ui/alert-dialog';
import { Button } from '@/components/reui/ui/button';
import { Checkbox } from '@/components/reui/ui/checkbox';
import { Label } from '@/components/reui/ui/label';
import { Textarea } from '@/components/reui/ui/textarea';
import { postAbandon } from '@/components/case-abandon/case-abandon-api';
import type { CaseDetailAbandon } from '@/lib/case-detail/view';
import { CASE_ABANDON_TEXT } from '@/lib/labels/case-abandon-labels';

// 案件詳情概況最後的「放棄案件」（#1049，規格 #1029「放棄案件」，GLOSSARY「放棄案件」，docs/data-model.md 4.4「放棄簽署中的案件」）。
// 要不要出現、是哪一種由載入時決定（lib/case-detail/load 的 abandon，和舊版同一個函式 abandonPanelView）；真正的授權與狀態檢查在 POST /api/cases/[id]/abandon。
// - abandon：草稿，或簽署中但沒有文件在簽。按鈕開確認視窗。
// - withdraw_first：還有文件在簽。按鈕停用，原因寫在旁邊，要先撤回送簽（撤回在上方的主要動作區）。
// - abandon_completed：契約已由雙方簽完。確認視窗要勾選雙方已同意終止契約並填原因。
// 危險動作放概況最後，用 danger 樣式，不設 primary（backoffice-ui）。放棄不可逆，所以一律先開確認視窗；
// 「放棄案件不終止合約，也不刪除合約」寫在頁面上，確認視窗再寫一次，不只放在提示框。
// 成功後重新讀取頁面：案件變成已放棄，入口隨資料消失，狀態標籤與下一步改成「案件已放棄」。

export const ABANDON_REASON_MAX = 200;

// danger 樣式用框線加危險色字：預設的 destructive 變體是淡紅底加紅字，對比低於 4.5:1（可用性檢查 axe:color-contrast，#1049）。
const DANGER_TRIGGER = 'border-destructive/50 text-destructive hover:bg-destructive/10 hover:text-destructive';

/** 確認鍵能不能按。只有合約已簽完的情況要勾選與原因；還有文件在簽時沒有確認視窗。 */
export function abandonConfirmReady(view: CaseDetailAbandon, input: { agreed: boolean; reason: string }): boolean {
  switch (view.mode) {
    case 'abandon':
      return true;
    case 'abandon_completed':
      return input.agreed && input.reason.trim() !== '';
    case 'withdraw_first':
      return false;
  }
}

interface ConfirmBodyProps {
  view: CaseDetailAbandon;
  agreed: boolean;
  reason: string;
  onAgreed: (next: boolean) => void;
  onReason: (next: string) => void;
  error: string | null;
}

/** 確認視窗的內容。不碰網路，方便測試。 */
export function AbandonConfirmBody({ view, agreed, reason, onAgreed, onReason, error }: ConfirmBodyProps) {
  const agreedId = useId();
  const reasonId = useId();
  const errorId = useId();
  return (
    <div className="flex flex-col gap-3 text-sm">
      <p className="break-words">{CASE_ABANDON_TEXT.notTerminate}</p>
      {view.mode === 'abandon_completed' && (
        <>
          <div className="flex items-start gap-2">
            <Checkbox id={agreedId} checked={agreed} aria-required="true" onCheckedChange={(next) => onAgreed(next === true)} />
            <Label htmlFor={agreedId} className="min-h-6 items-center leading-snug">
              {CASE_ABANDON_TEXT.agreed}
            </Label>
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={reasonId}>{CASE_ABANDON_TEXT.reasonLabel}</Label>
            <Textarea
              id={reasonId}
              name="abandon-reason"
              rows={3}
              maxLength={ABANDON_REASON_MAX}
              value={reason}
              autoComplete="off"
              aria-required="true"
              aria-describedby={error ? errorId : undefined}
              onChange={(e) => onReason(e.target.value)}
            />
            <p className="text-xs text-muted-foreground tabular-nums">
              {reason.length}／{ABANDON_REASON_MAX} 字，原因會記在案件事件
            </p>
          </div>
        </>
      )}
      {error && (
        <p id={errorId} role="alert" className="break-words text-destructive">
          {error}
        </p>
      )}
    </div>
  );
}

export default function CaseAbandon({ caseId, view }: { caseId: string; view: CaseDetailAbandon }) {
  const router = useRouter();
  const noteId = useId();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [agreed, setAgreed] = useState(false);
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | null>(null);
  // 成功後到重新讀取完成之前，入口仍在畫面上；這段時間按鈕維持停用，避免對已放棄的案件再送一次
  const [refreshing, startRefresh] = useTransition();

  const close = () => {
    setOpen(false);
    setError(null);
    // 不可逆的確認不沿用上一次的勾選與原因
    setAgreed(false);
    setReason('');
  };
  const confirm = async () => {
    if (busy || !abandonConfirmReady(view, { agreed, reason })) return;
    setBusy(true);
    setError(null);
    const result = await postAbandon(caseId, view.mode === 'abandon_completed' ? { reason: reason.trim(), contractEndedByAgreement: agreed } : undefined);
    setBusy(false);
    if (!result.ok) {
      // 視窗維持開啟並顯示原因，讓使用者看得到哪裡被擋下
      setError(result.message);
      return;
    }
    close();
    startRefresh(() => router.refresh());
  };

  const blocked = view.mode === 'withdraw_first';
  const lines =
    view.mode === 'withdraw_first'
      ? [CASE_ABANDON_TEXT.signingLead, CASE_ABANDON_TEXT.signingOrder]
      : view.mode === 'abandon_completed'
        ? [CASE_ABANDON_TEXT.completedLead, CASE_ABANDON_TEXT.completedOrder]
        : [view.draft ? CASE_ABANDON_TEXT.draftLead : CASE_ABANDON_TEXT.signingIdleLead];

  return (
    <section aria-label={CASE_ABANDON_TEXT.title}>
      <div className="flex min-h-9 items-center gap-2 text-sm">
        <h2 className="font-medium">{CASE_ABANDON_TEXT.title}</h2>
      </div>
      <div className="flex flex-col gap-3 border-t py-3 text-sm">
        <div id={noteId} className="flex flex-col gap-1">
          {lines.map((line) => (
            <p key={line} className="break-words text-muted-foreground">
              {line}
            </p>
          ))}
          <p className="break-words text-muted-foreground">{CASE_ABANDON_TEXT.notTerminate}</p>
        </div>
        <div>
          <Button size="sm" variant="outline" className={DANGER_TRIGGER} disabled={blocked || refreshing} aria-describedby={noteId} onClick={() => setOpen(true)}>
            {CASE_ABANDON_TEXT.submit}
          </Button>
        </div>
      </div>
      {!blocked && (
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
              <AlertDialogTitle>{CASE_ABANDON_TEXT.confirmTitle}</AlertDialogTitle>
              <AlertDialogDescription>{CASE_ABANDON_TEXT.confirmBody}</AlertDialogDescription>
            </AlertDialogHeader>
            <AbandonConfirmBody view={view} agreed={agreed} reason={reason} onAgreed={setAgreed} onReason={setReason} error={error} />
            <AlertDialogFooter>
              <AlertDialogCancel disabled={busy}>{CASE_ABANDON_TEXT.confirmCancel}</AlertDialogCancel>
              <Button variant="destructive" className="bg-destructive text-white hover:bg-destructive/90" disabled={busy || !abandonConfirmReady(view, { agreed, reason })} aria-busy={busy} onClick={() => void confirm()}>
                {busy ? CASE_ABANDON_TEXT.confirmBusy : CASE_ABANDON_TEXT.confirmOk}
              </Button>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      )}
    </section>
  );
}
