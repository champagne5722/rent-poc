'use client';

import { useState } from 'react';
import { Link2, Mail } from 'lucide-react';
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/reui/ui/alert-dialog';
import { Alert, AlertDescription, AlertTitle } from '@/components/reui/ui/alert';
import { Button } from '@/components/reui/ui/button';
import { getSignLink, RESEND_TEXT, resendNotice } from '@/lib/contract-doc/sign-actions';
import { SIGN_LINK_TEXT } from '@/lib/sign-link/copy-sign-link';

// 文件頁的「重寄簽署通知」與「取得〈姓名〉的簽署連結」（#944，規格 #989）。
// 行為與文字在 lib/contract-doc/sign-actions 與共用模組 lib/sign-link/copy-sign-link（#979），這裡只管呈現。
// 畫面不顯示網址：連結按下後直接複製。重寄寄出後無法收回，所以先開確認視窗，寫明收件人。
// 兩個按鈕在請求進行中都停用。回饋是畫面上一直在的文字（不是會消失的提示），到下一次操作為止。
// 狀態放在 useSignActions，由文件頁持有：重新載入頁面後簽署人可能不在了，回饋仍要留著讓人讀完。

export type SignFeedback =
  | { kind: 'ok'; message: string }
  | { kind: 'error'; message: string }
  | { kind: 'copy_blocked'; title: string; message: string };

export interface SignActionsState {
  signer: { name: string; email: string } | null;
  busy: 'resend' | 'link' | null;
  feedback: SignFeedback | null;
  confirmOpen: boolean;
}

export interface SignActionsHandlers {
  onOpenConfirm: () => void;
  onCloseConfirm: () => void;
  onConfirmResend: () => void;
  onGetLink: () => void;
}

export function useSignActions(contractId: string, signer: SignActionsState['signer'], reload: () => void): SignActionsState & SignActionsHandlers {
  const [busy, setBusy] = useState<SignActionsState['busy']>(null);
  const [feedback, setFeedback] = useState<SignFeedback | null>(null);
  const [confirmOpen, setConfirmOpen] = useState(false);

  const onConfirmResend = () => {
    if (!signer || busy) return;
    setConfirmOpen(false);
    setBusy('resend');
    setFeedback(null);
    void resendNotice(contractId, signer, (url, init) => fetch(url, init))
      .then((r) => {
        setFeedback({ kind: r.kind === 'resent' ? 'ok' : 'error', message: r.message });
        if (r.reload) reload();
      })
      .finally(() => setBusy(null));
  };

  // 必須在點擊事件裡同步呼叫 getSignLink（Safari 的剪貼簿規則），所以這裡不得先 await 任何東西
  const onGetLink = () => {
    if (!signer || busy) return;
    setBusy('link');
    // 複製被擋下的警示留著到新結果出來：「再試一次」按鈕還在畫面上，鍵盤焦點才不會掉到頁面開頭
    setFeedback((f) => (f?.kind === 'copy_blocked' ? f : null));
    void getSignLink(contractId, signer.name, (url, init) => fetch(url, init))
      .then(({ outcome, reload: needReload }) => {
        if (outcome.kind === 'copied') setFeedback({ kind: 'ok', message: outcome.message });
        else if (outcome.kind === 'fetch_failed') setFeedback({ kind: 'error', message: outcome.message });
        else setFeedback({ kind: 'copy_blocked', title: outcome.title, message: outcome.message });
        if (needReload) reload();
      })
      .finally(() => setBusy(null));
  };

  return { signer, busy, feedback, confirmOpen, onOpenConfirm: () => setConfirmOpen(true), onCloseConfirm: () => setConfirmOpen(false), onConfirmResend, onGetLink };
}

// 進行中用 aria-disabled，不用 disabled：按鈕保有焦點，鍵盤使用者不會因為按鈕被停用而讓焦點掉到頁面開頭。處理函式在進行中不動作。
const LOCKED = 'aria-disabled:pointer-events-none aria-disabled:opacity-50';

/** 兩個按鈕。簽署人不在（沒有權限、紙本、簽署已結束）時不畫。 */
export function SignActionButtons({ signer, busy, onOpenConfirm, onGetLink }: Pick<SignActionsState, 'signer' | 'busy'> & Pick<SignActionsHandlers, 'onOpenConfirm' | 'onGetLink'>) {
  if (!signer) return null;
  return (
    <>
      <Button size="sm" variant="outline" aria-disabled={busy !== null} className={LOCKED} onClick={busy !== null ? undefined : onOpenConfirm}>
        <Mail aria-hidden />
        {busy === 'resend' ? RESEND_TEXT.busy : RESEND_TEXT.button}
      </Button>
      <Button size="sm" variant="outline" aria-disabled={busy !== null} className={LOCKED} onClick={busy !== null ? undefined : onGetLink}>
        <Link2 aria-hidden />
        {busy === 'link' ? RESEND_TEXT.busy : SIGN_LINK_TEXT.button(signer.name)}
      </Button>
    </>
  );
}

/**
 * 回饋區。role="status" 的容器一直在畫面上、只換文字，輔助科技才讀得出每次的成功；失敗用 role="alert" 且不自動消失。
 * 複製被瀏覽器擋下時：寫明原因、提供「再試一次」，並指出改按重寄簽署通知。任何情況都不顯示網址。
 */
export function SignFeedbackView({ feedback, busy, canRetry = true, onGetLink }: { feedback: SignFeedback | null; busy: SignActionsState['busy']; /** 簽署人已不在（重新載入後）時沒有東西可重試。 */ canRetry?: boolean; onGetLink: () => void }) {
  return (
    <div className="basis-full text-sm">
      <div role="status" className={feedback?.kind === 'ok' ? 'break-words' : undefined}>
        {feedback?.kind === 'ok' && feedback.message}
      </div>
      {feedback?.kind === 'error' && (
        <Alert variant="destructive">
          <AlertDescription className="break-words">{feedback.message}</AlertDescription>
        </Alert>
      )}
      {feedback?.kind === 'copy_blocked' && (
        <Alert variant="destructive">
          <AlertTitle className="break-words">{feedback.title}</AlertTitle>
          <AlertDescription className="flex flex-col items-start gap-2 break-words">
            <span>{feedback.message}</span>
            <span>{SIGN_LINK_TEXT.resendHint}</span>
            {canRetry && (
              <Button size="sm" variant="outline" aria-disabled={busy !== null} className={LOCKED} onClick={busy !== null ? undefined : onGetLink}>
                {SIGN_LINK_TEXT.retry}
              </Button>
            )}
          </AlertDescription>
        </Alert>
      )}
    </div>
  );
}

/** 重寄的再次確認：寫明收件人姓名與 email。焦點預設在「取消」（Radix 的 AlertDialog 行為），Esc 關閉；主要按鈕寫動作本身。 */
export function ResendConfirm({ signer, open, onClose, onConfirm }: { signer: SignActionsState['signer']; open: boolean; onClose: () => void; onConfirm: () => void }) {
  return (
    <AlertDialog open={open && signer !== null} onOpenChange={(next) => !next && onClose()}>
      <AlertDialogContent size="sm">
        <AlertDialogHeader>
          <AlertDialogTitle>{RESEND_TEXT.dialogTitle}</AlertDialogTitle>
          <AlertDialogDescription className="break-words">{signer && RESEND_TEXT.dialogBody(signer.name, signer.email)}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>{RESEND_TEXT.cancel}</AlertDialogCancel>
          <AlertDialogAction onClick={onConfirm}>{RESEND_TEXT.confirm}</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
