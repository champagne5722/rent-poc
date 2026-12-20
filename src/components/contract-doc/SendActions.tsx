'use client';

import { useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/reui/ui/alert-dialog';
import { Button } from '@/components/reui/ui/button';
import type { DraftSendSigner } from '@/lib/contract-doc/send-plan';
import { SIGNING_METHOD_TEXT } from '@/lib/labels/paper-signing-labels';
import { sendContract } from './doc-actions-api';

// 送簽（#945）。文件頁與案件詳情共用：同一個按鈕、同一個確認視窗，行為只寫一處。
// 送簽之後合約內容不能再改（docs/data-model.md 2.2、ADR-0006），而且簽署通知寄出後收不回，所以是不可逆操作，按下去先開確認視窗。
// 視窗寫明後果與下一步、合約名稱與簽署順序；焦點預設在「取消」（Radix AlertDialog 的行為），Esc 關閉；確認鈕寫動作本身。
// 送出中兩個按鈕都停用、Esc 與點背景不關閉，避免以為取消了、請求卻已送出。
// 被 API 擋下（出租權源、執業人員指派、審閱期等）時視窗保持開啟，顯示原因；成功後導到文件頁，那裡看得到簽署進度與回饋。
// 沒填完或還沒到可簽日的草稿不畫送簽按鈕，改列出還差哪幾項（SendBlockersNote）：不讓人按了才被擋下。

export const SEND_TEXT = {
  button: '送簽',
  busy: '送簽中…',
  title: (documentName: string) => `送簽「${documentName}」？`,
  warning: '送簽後合約內容不能再修改。要改內容，只能撤回後複製為新草稿，重新送簽。',
  orderHeading: '簽署順序',
  assignedAtSend: '送簽時指派',
  confirm: '確認送簽',
  cancel: '取消',
  blockersHeading: '送簽前還差',
  continueEdit: '繼續編輯',
  methodHeading: SIGNING_METHOD_TEXT.title,
  methodOnline: `${SIGNING_METHOD_TEXT.online}：${SIGNING_METHOD_TEXT.onlineHint}`,
  methodPaper: `${SIGNING_METHOD_TEXT.paper}：${SIGNING_METHOD_TEXT.paperHint}`,
  paperAfter: '送出後，請列印合約，雙方簽章後上傳掃描檔。平台不寄信，確認連結由你交給對方。',
} as const;

/** 確認視窗的內容：合約名稱與簽署順序。 */
export function SendConfirmSummary({ documentName, signers, method = 'online' }: { documentName: string; signers: readonly DraftSendSigner[]; method?: 'online' | 'paper' }) {
  return (
    <div className="flex flex-col gap-3 text-sm">
      <p className="break-words">
        <span className="text-muted-foreground">合約</span>　{documentName}
      </p>
      <p className="break-words">
        <span className="text-muted-foreground">{SEND_TEXT.methodHeading}</span>　{method === 'paper' ? SEND_TEXT.methodPaper : SEND_TEXT.methodOnline}
      </p>
      {method === 'paper' && <p className="break-words text-muted-foreground">{SEND_TEXT.paperAfter}</p>}
      {signers.length > 0 && (
        <div className="flex flex-col gap-1.5">
          <p className="text-muted-foreground">{SEND_TEXT.orderHeading}</p>
          <ol className="flex flex-col gap-1">
            {signers.map((s) => (
              <li key={s.order} className="flex items-baseline gap-2">
                <span className="w-5 shrink-0 tabular-nums text-muted-foreground">{s.order}.</span>
                <span className="break-words">
                  {s.role}
                  {s.name ? <span className="ml-2">{s.name}</span> : <span className="ml-2 text-muted-foreground">（{SEND_TEXT.assignedAtSend}）</span>}
                </span>
              </li>
            ))}
          </ol>
        </div>
      )}
    </div>
  );
}

/** 草稿還不能送簽時，列出還差哪幾項。沒有缺項時不畫。 */
export function SendBlockersNote({ blockers, links }: { blockers: readonly string[]; links?: readonly (string | null)[] }) {
  if (blockers.length === 0) return null;
  return (
    <div className="basis-full text-sm">
      <p className="font-medium">{SEND_TEXT.blockersHeading}</p>
      <ul className="mt-1 list-disc space-y-0.5 pl-5 text-muted-foreground">
        {blockers.map((b, i) => (
          <li key={`${i}-${b}`} className="break-words">
            {b}
            {links?.[i] && (
              <Link href={links[i]} aria-label={`${SEND_TEXT.continueEdit}：${b}`} className="ml-2 inline-flex min-h-6 items-center font-medium text-foreground underline underline-offset-2">
                {SEND_TEXT.continueEdit}
              </Link>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}

export interface SendButtonProps {
  id: string;
  documentName: string;
  signers: readonly DraftSendSigner[];
  method?: 'online' | 'paper';
  /** 按鈕的高度。文件頁與案件詳情的動作列用小的（預設）；引導式建立的最後一項是那一頁的主要動作，用一般高度。 */
  size?: 'sm' | 'default';
  /** 還不能送簽時停用。原因由呼叫端寫在按鈕旁，id 傳進 describedBy。 */
  disabled?: boolean;
  describedBy?: string;
  /** 開確認視窗前要先做完的事（草稿續編頁要先把還沒存的變更存完）。回 false 就不開。 */
  beforeOpen?: () => Promise<boolean>;
}

export function SendButton({ id, documentName, signers, method = 'online', size = 'sm', disabled = false, describedBy, beforeOpen }: SendButtonProps) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [preparing, setPreparing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const close = () => {
    setOpen(false);
    setError(null);
  };

  const confirm = async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    const result = await sendContract(id, method);
    setBusy(false);
    if (!result.ok) {
      setError(result.message);
      return;
    }
    // 成功後導到文件頁並帶回饋代碼：送簽後這裡的送簽按鈕會消失，回饋放在頁面層才不會跟著卸載
    close();
    router.replace(`/contracts/${encodeURIComponent(id)}?notice=${method === 'paper' ? 'sent_paper' : 'sent'}`);
    router.refresh();
  };

  return (
    <>
      <Button
        size={size}
        disabled={disabled || preparing}
        aria-describedby={describedBy}
        onClick={() => {
          void (async () => {
            if (beforeOpen) {
              setPreparing(true);
              const ready = await beforeOpen();
              setPreparing(false);
              if (!ready) return;
            }
            setOpen(true);
          })();
        }}
      >
        {SEND_TEXT.button}
      </Button>
      <AlertDialog
        open={open}
        onOpenChange={(next) => {
          if (busy) return;
          if (next) setOpen(true);
          else close();
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{SEND_TEXT.title(documentName)}</AlertDialogTitle>
            <AlertDialogDescription>{SEND_TEXT.warning}</AlertDialogDescription>
          </AlertDialogHeader>
          <SendConfirmSummary documentName={documentName} signers={signers} method={method} />
          {error && (
            <p role="alert" className="break-words text-sm text-destructive">
              {error}
            </p>
          )}
          <AlertDialogFooter>
            <AlertDialogCancel disabled={busy}>{SEND_TEXT.cancel}</AlertDialogCancel>
            {/* 預設會關閉視窗；被 API 擋下時要保持開啟並顯示原因，所以攔下預設行為，成功後自己關 */}
            <AlertDialogAction
              disabled={busy}
              aria-busy={busy}
              onClick={(event) => {
                event.preventDefault();
                void confirm();
              }}
            >
              {busy ? SEND_TEXT.busy : SEND_TEXT.confirm}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
