'use client';

import { useRef, useState } from 'react';
import { Alert, AlertDescription } from '@/components/reui/ui/alert';
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/reui/ui/alert-dialog';
import { Button } from '@/components/reui/ui/button';
import { cancelPeriods } from './cancel-periods-api';
import { CANCEL_PERIODS_TEXT } from './cancel-periods';

// 結算頁籤的「取消終止日之後的應收期別」（#1043，R14）。是否顯示與終止日都由呼叫端依結算的讀取結果決定（#1196）。
// 取消不能復原：確認視窗寫明，確認前不呼叫 API。終止日不在租期內（400 out_of_term）時顯示租期起訖。
// 權限與狀態的檢查在 API；呼叫端只在 canCancelPeriods 是 true 而且有終止日時掛載。

export interface CancelPeriodsViewProps {
  terminationDate: string;
  busy: boolean;
  notice: string | null;
  failure: string | null;
  confirmOpen: boolean;
  onAsk: () => void;
  onClose: () => void;
  onConfirm: () => void;
}

/** 畫面。不碰網路，方便測試。 */
export function CancelPeriodsView({ terminationDate, busy, notice, failure, confirmOpen, onAsk, onClose, onConfirm }: CancelPeriodsViewProps) {
  return (
    <section aria-label={CANCEL_PERIODS_TEXT.title}>
      <h2 className="flex min-h-9 items-center text-sm font-medium">{CANCEL_PERIODS_TEXT.title}</h2>
      <div className="flex flex-col gap-3 border-t py-3 text-sm">
        <p className="break-words text-muted-foreground">{CANCEL_PERIODS_TEXT.detail(terminationDate)}</p>
        {notice && (
          <p role="status" className="break-words">
            {notice}
          </p>
        )}
        {failure && (
          <Alert variant="destructive" role="alert">
            <AlertDescription className="break-words">{failure}</AlertDescription>
          </Alert>
        )}
        <div>
          <Button size="sm" variant="destructive" disabled={busy} onClick={onAsk}>
            {CANCEL_PERIODS_TEXT.button}
          </Button>
        </div>
      </div>
      <AlertDialog open={confirmOpen} onOpenChange={(next) => !busy && !next && onClose()}>
        <AlertDialogContent size="sm">
          <AlertDialogHeader>
            <AlertDialogTitle>{CANCEL_PERIODS_TEXT.confirmTitle}</AlertDialogTitle>
            <AlertDialogDescription className="break-words">{CANCEL_PERIODS_TEXT.confirmBody(terminationDate)}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={busy}>{CANCEL_PERIODS_TEXT.confirmBack}</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              disabled={busy}
              aria-busy={busy}
              onClick={(e) => {
                e.preventDefault();
                onConfirm();
              }}
            >
              {busy ? CANCEL_PERIODS_TEXT.busy : CANCEL_PERIODS_TEXT.confirmOk}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  );
}

export default function CaseCancelPeriods({ caseId, terminationDate }: { caseId: string; terminationDate: string }) {
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [cancelled, setCancelled] = useState(false);
  const sending = useRef(false);

  const onConfirm = async () => {
    if (sending.current) return;
    sending.current = true;
    setBusy(true);
    const result = await cancelPeriods(caseId, terminationDate);
    sending.current = false;
    setBusy(false);
    setConfirmOpen(false);
    if (!result.ok) {
      setNotice(null);
      setFailure(result.message);
      return;
    }
    setFailure(null);
    setCancelled(true);
    setNotice(CANCEL_PERIODS_TEXT.done(result.cancelledPeriods));
  };

  return (
    <CancelPeriodsView
      terminationDate={terminationDate}
      busy={busy || cancelled}
      notice={notice}
      failure={failure}
      confirmOpen={confirmOpen}
      onAsk={() => setConfirmOpen(true)}
      onClose={() => setConfirmOpen(false)}
      onConfirm={() => void onConfirm()}
    />
  );
}
