'use client';

import { useId, useState } from 'react';
import { useRouter } from 'next/navigation';
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/reui/ui/alert-dialog';
import { Button } from '@/components/reui/ui/button';
import { DownloadLink } from '@/components/contract-doc/DocActionButtons';
import type { CaseDetailDocumentAction } from '@/lib/case-detail/view';
import { downloadCaseDocument, sendCaseDocument, voidCaseDocument } from './case-documents-api';
import { DANGER_TRIGGER } from '@/components/workspace/danger-trigger';

// 案件詳情文件項目列上的操作（#1047）：重送附件二、送簽不動產說明書、下載已簽檔。
// 確認視窗與送簽按鈕的做法和合約送簽同一套（contract-doc/SendActions）：AlertDialog、焦點預設在「取消」、送出中不能關閉、
// 被 API 擋下時視窗保持開啟並顯示原因；下載沿用文件頁的 DownloadLink（先取檔再存檔，被擋下時在按鈕旁顯示說明）。
// 重送與送簽不可逆（簽署通知寄出後收不回），所以先確認，視窗寫出文件名稱與收件人。
// 撤回（#1084）：簽署通知已寄出、當事人手上的簽署任務會作廢，不可逆，所以先確認，視窗寫出文件名稱與已收到簽署通知的對象。
// 危險樣式用框線加危險色字、確認鍵用實心紅底白字：預設的 destructive 變體對比低於 4.5:1（#1049）。API 擋下或簽署服務商失敗時視窗保持開啟並顯示原因。
// 按鈕都是 outline：每個頁籤的主要按鈕歸「下一步」區的主要動作（#945），列上的操作不搶它。
// 不能送時按鈕停用，原因寫在按鈕旁，不只放在提示框；原因與 API 送簽前的檢查同一份，不讓人按了才被擋下。

export const DOCUMENT_ACTION_TEXT = {
  recipientsHeading: '收件人（依簽署順序）',
  documentHeading: '文件',
  warning: '送簽後，簽署通知會寄給下列收件人，寄出後收不回。',
  confirm: (label: string) => `確認${label}`,
  busy: '送簽中…',
  cancel: '取消',
  title: (label: string, documentName: string) => `${label}「${documentName}」？`,
} as const;

/** 確認視窗的內容：文件名稱與收件人（依簽署順序）。 */
export function SendDocumentConfirmSummary({ documentName, recipients }: { documentName: string; recipients: readonly { role: string; name: string }[] }) {
  return (
    <div className="flex flex-col gap-3 text-sm">
      <p className="break-words">
        <span className="text-muted-foreground">{DOCUMENT_ACTION_TEXT.documentHeading}</span>　{documentName}
      </p>
      {recipients.length > 0 && (
        <div className="flex flex-col gap-1.5">
          <p className="text-muted-foreground">{DOCUMENT_ACTION_TEXT.recipientsHeading}</p>
          <ol className="flex flex-col gap-1">
            {recipients.map((r, i) => (
              <li key={`${r.role}-${i}`} className="flex items-baseline gap-2">
                <span className="w-5 shrink-0 tabular-nums text-muted-foreground">{i + 1}.</span>
                <span className="break-words">
                  {r.role}
                  <span className="ml-2">{r.name}</span>
                </span>
              </li>
            ))}
          </ol>
        </div>
      )}
    </div>
  );
}

function SendDocumentButton({ caseId, action, send, onDone }: { caseId: string; action: CaseDetailDocumentAction; send: NonNullable<CaseDetailDocumentAction['send']>; onDone: (message: string) => void }) {
  const router = useRouter();
  const reasonId = useId();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const close = () => {
    setOpen(false);
    // 被擋下代表頁面上的狀態可能已經過期（例如已經有人送出），重讀之後按鈕才會跟著更新
    if (error) router.refresh();
    setError(null);
  };
  const confirm = async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    const result = await sendCaseDocument(caseId, action.type);
    setBusy(false);
    if (!result.ok) {
      setError(result.message);
      return;
    }
    close();
    onDone(result.message);
    router.refresh();
  };

  return (
    <>
      <Button size="sm" variant="outline" disabled={!send.enabled} aria-describedby={send.disabledReason ? reasonId : undefined} onClick={() => setOpen(true)}>
        {send.label}
      </Button>
      {send.disabledReason && (
        <p id={reasonId} className="basis-full text-xs text-muted-foreground">
          {send.disabledReason}
        </p>
      )}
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
            <AlertDialogTitle>{DOCUMENT_ACTION_TEXT.title(send.label, send.documentName)}</AlertDialogTitle>
            <AlertDialogDescription>{DOCUMENT_ACTION_TEXT.warning}</AlertDialogDescription>
          </AlertDialogHeader>
          <SendDocumentConfirmSummary documentName={send.documentName} recipients={send.recipients} />
          {error && (
            <p role="alert" className="break-words text-sm text-destructive">
              {error}
            </p>
          )}
          <AlertDialogFooter>
            <AlertDialogCancel disabled={busy}>{DOCUMENT_ACTION_TEXT.cancel}</AlertDialogCancel>
            <AlertDialogAction
              disabled={busy}
              aria-busy={busy}
              onClick={(event) => {
                event.preventDefault();
                void confirm();
              }}
            >
              {busy ? DOCUMENT_ACTION_TEXT.busy : DOCUMENT_ACTION_TEXT.confirm(send.label)}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}

// 危險色字的框線按鈕與實心確認鍵：同放棄案件（CaseAbandon）的做法。
const DANGER_CONFIRM = 'bg-destructive text-white hover:bg-destructive/90';

export const WITHDRAW_TEXT = {
  trigger: '撤回',
  title: (documentName: string) => `撤回「${documentName}」？`,
  warning: '撤回後，這份文件的簽署作廢，已簽的簽名也不再有效，無法恢復。要再簽署，必須重新送簽。',
  notifiedHeading: '已收到簽署通知的對象',
  notifiedFallback: '已收到簽署通知的對象，撤回後無法再簽署這份文件。',
  signed: '已簽',
  pending: '待簽',
  confirm: '撤回送簽',
  busy: '撤回中…',
  cancel: '取消',
} as const;

/** 撤回確認視窗的內容：文件名稱與已收到簽署通知的對象。 */
export function WithdrawConfirmSummary({ documentName, notified }: { documentName: string; notified: readonly { role: string; name: string; signed: boolean }[] }) {
  return (
    <div className="flex flex-col gap-3 text-sm">
      <p className="break-words">
        <span className="text-muted-foreground">{DOCUMENT_ACTION_TEXT.documentHeading}</span>　{documentName}
      </p>
      {notified.length > 0 ? (
        <div className="flex flex-col gap-1.5">
          <p className="text-muted-foreground">{WITHDRAW_TEXT.notifiedHeading}</p>
          <ul className="flex flex-col gap-1">
            {notified.map((n, i) => (
              <li key={`${n.role}-${i}`} className="flex items-baseline gap-2">
                <span className="break-words">
                  {n.role}
                  <span className="ml-2">{n.name}</span>
                </span>
                <span className="shrink-0 text-xs text-muted-foreground">{n.signed ? WITHDRAW_TEXT.signed : WITHDRAW_TEXT.pending}</span>
              </li>
            ))}
          </ul>
        </div>
      ) : (
        <p className="text-muted-foreground">{WITHDRAW_TEXT.notifiedFallback}</p>
      )}
    </div>
  );
}

function WithdrawDocumentButton({ caseId, withdraw, onDone }: { caseId: string; withdraw: NonNullable<CaseDetailDocumentAction['withdraw']>; onDone: (message: string) => void }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const close = () => {
    setOpen(false);
    // 被擋下代表頁面上的狀態可能已經過期（例如已經有人送出），重讀之後按鈕才會跟著更新
    if (error) router.refresh();
    setError(null);
  };
  const confirm = async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    const result = await voidCaseDocument(caseId, withdraw.documentId);
    setBusy(false);
    if (!result.ok) {
      setError(result.message);
      return;
    }
    close();
    onDone(result.message);
    router.refresh();
  };

  return (
    <>
      <Button size="sm" variant="outline" className={DANGER_TRIGGER} onClick={() => setOpen(true)}>
        {withdraw.label}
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
            <AlertDialogTitle>{WITHDRAW_TEXT.title(withdraw.documentName)}</AlertDialogTitle>
            <AlertDialogDescription>{WITHDRAW_TEXT.warning}</AlertDialogDescription>
          </AlertDialogHeader>
          <WithdrawConfirmSummary documentName={withdraw.documentName} notified={withdraw.notified} />
          {error && (
            <p role="alert" className="break-words text-sm text-destructive">
              {error}
            </p>
          )}
          <AlertDialogFooter>
            <AlertDialogCancel disabled={busy}>{WITHDRAW_TEXT.cancel}</AlertDialogCancel>
            <AlertDialogAction
              className={DANGER_CONFIRM}
              disabled={busy}
              aria-busy={busy}
              onClick={(event) => {
                event.preventDefault();
                void confirm();
              }}
            >
              {busy ? WITHDRAW_TEXT.busy : WITHDRAW_TEXT.confirm}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}

/** 一個文件項目列的操作區。送簽成功後按鈕會隨資料更新消失，回饋留在這裡，不會跟著卸載。 */
export default function CaseDocumentActions({ caseId, action }: { caseId: string; action: CaseDetailDocumentAction }) {
  const [feedback, setFeedback] = useState<string | null>(null);
  if (!action.send && !action.download && !action.withdraw && !feedback) return null;
  return (
    <div className="flex flex-wrap items-center gap-2 pb-2 pl-8 pr-1">
      {action.send && <SendDocumentButton caseId={caseId} action={action} send={action.send} onDone={setFeedback} />}
      {action.download && (
        <DownloadLink
          href={`/api/cases/${encodeURIComponent(caseId)}/documents/${encodeURIComponent(action.download.documentId)}/file`}
          label={action.download.label}
          download={() => downloadCaseDocument(caseId, action.download!.documentId)}
        />
      )}
      {action.withdraw && <WithdrawDocumentButton caseId={caseId} withdraw={action.withdraw} onDone={setFeedback} />}
      {feedback && (
        <p role="status" className="basis-full text-xs text-muted-foreground">
          {feedback}
        </p>
      )}
    </div>
  );
}
