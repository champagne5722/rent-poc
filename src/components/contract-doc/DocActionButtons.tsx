'use client';

import { useRef, useState, useTransition, type FormEvent, type MouseEvent } from 'react';
import { useRouter } from 'next/navigation';
import { Button } from '@/components/reui/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/reui/ui/dialog';
import { Textarea } from '@/components/reui/ui/textarea';
import { Label } from '@/components/reui/ui/label';
import { cn } from '@/lib/utils';
import { parseVoidReason, VOID_REASON_MAX_LENGTH } from '@/lib/contracts/void-reason';
import { copyContract, downloadSignedFile, fetchPreviewPdf, refetchFiles, voidContract, type DownloadResult } from './doc-actions-api';
import { DANGER_TRIGGER } from '@/components/workspace/danger-trigger';

// 文件頁操作區的「複製為新草稿」與「撤回」（#943，規格 #993）。
// 複製：可逆（新草稿能放棄），不確認；按下後按鈕停用到完成，避免連點建出多份草稿；成功後導到新草稿的文件頁。
// 撤回：不可逆，會中止當事人手上的簽署任務，所以先開確認視窗，視窗寫明後果與下一步，並要填原因（去除前後空白後 1 到 200 字）。
// 視窗用 Dialog（焦點留在視窗內、Esc 關閉）；原因欄是單行輸入，Enter 走表單送出，沒填時顯示欄位錯誤而不送出。
// 失敗時視窗保持開啟、保留原因、顯示錯誤；成功後關閉視窗並重新讀取頁面，頁面顯示已撤回。
// 下載與補抓（#942）：下載仍是連結（沒有 JavaScript 也能用），點下去由畫面攔截，先取檔案再存檔；被擋下時在按鈕旁顯示說明，
// 不讓瀏覽器直接開到錯誤的 JSON（模擬簽署與紙本簽署沒有 簽署紀錄檔 會回 409）。
// 補抓不可逆但無害（重抓一次簽署服務商保存的檔案），不確認；按下後停用到完成，成功後重新讀取頁面，補抓按鈕隨檔案補齊消失。
// 示範站與正式站用同一套畫面，沒有示範專用的分支。

const ERROR_ID = 'void-reason-error';
const HINT_ID = 'void-reason-hint';

export const VOID_DIALOG_WARNING = '撤回後合約進入已撤回，無法恢復；要修改內容，請複製成新草稿';
/** 委託已經結束，撤回之後不能複製為新草稿（#1675）。 */
export const VOID_DIALOG_WARNING_COPY_CLOSED = '撤回後合約進入已撤回，無法恢復';

export function CopyButton({ id }: { id: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [navigating, startNavigate] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const working = busy || navigating;

  const run = async () => {
    setBusy(true);
    setError(null);
    const result = await copyContract(id);
    if (!result.ok) {
      setError(result.message);
      setBusy(false);
      return;
    }
    // 成功後按鈕維持停用，直到導頁完成
    startNavigate(() => router.push(`/contracts/${encodeURIComponent(result.newId)}?notice=copied`));
    setBusy(false);
  };

  return (
    <>
      <Button size="sm" disabled={working} aria-busy={working} onClick={() => void run()}>
        {working ? '複製中…' : '複製為新草稿'}
      </Button>
      {error && (
        <p role="alert" className="basis-full text-xs text-destructive">
          {error}
        </p>
      )}
    </>
  );
}

/** copyClosed：委託已經結束，撤回之後不能複製為新草稿，確認視窗與回饋都不提複製。 */
export function VoidButton({ id, documentName, copyClosed = false }: { id: string; documentName: string; copyClosed?: boolean }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  // 欄位錯誤只在送出或離開欄位時產生；輸入中只清除已出現的錯誤，不新增（F8）
  const [fieldError, setFieldError] = useState<string | null>(null);
  // 伺服器端的錯誤（簽署服務商失敗、狀態已變更、網路中斷）不是欄位的錯，不掛在欄位上
  const [serverError, setServerError] = useState<string | null>(null);
  const fieldRef = useRef<HTMLTextAreaElement>(null);

  const close = () => {
    setOpen(false);
    setFieldError(null);
    setServerError(null);
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setServerError(null);
    const parsed = parseVoidReason(reason);
    if (!parsed.ok) {
      setFieldError(parsed.message);
      fieldRef.current?.focus();
      return;
    }
    setFieldError(null);
    setBusy(true);
    const result = await voidContract(id, parsed.reason);
    setBusy(false);
    if (!result.ok) {
      setServerError(result.message);
      return;
    }
    // 成功後換到同一頁並帶回饋代碼：撤回後操作區的「撤回」會消失，回饋放在頁面層才不會跟著卸載
    setReason('');
    close();
    router.replace(`/contracts/${encodeURIComponent(id)}?notice=${copyClosed ? 'voided_copy_closed' : 'voided'}`);
    router.refresh();
  };

  return (
    <>
      <Button size="sm" variant="outline" className={DANGER_TRIGGER} onClick={() => setOpen(true)}>
        撤回
      </Button>
      <Dialog
        open={open}
        onOpenChange={(next) => {
          // 送出中不關閉，避免使用者以為取消了、請求卻已送出
          if (busy) return;
          if (next) setOpen(true);
          else close();
        }}
      >
        <DialogContent showCloseButton={false}>
          <form onSubmit={(e) => void submit(e)} noValidate className="flex flex-col gap-4">
            <DialogHeader>
              <DialogTitle>撤回{documentName}</DialogTitle>
              <DialogDescription>{copyClosed ? VOID_DIALOG_WARNING_COPY_CLOSED : VOID_DIALOG_WARNING}</DialogDescription>
            </DialogHeader>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="void-reason">撤回原因（必填）</Label>
              <Textarea
                ref={fieldRef}
                id="void-reason"
                name="void-reason"
                rows={3}
                value={reason}
                autoComplete="off"
                aria-required="true"
                aria-describedby={fieldError ? `${HINT_ID} ${ERROR_ID}` : HINT_ID}
                aria-invalid={fieldError ? true : undefined}
                onChange={(e) => {
                  setReason(e.target.value);
                  if (fieldError && parseVoidReason(e.target.value).ok) setFieldError(null);
                }}
                onBlur={() => {
                  const parsed = parseVoidReason(reason);
                  if (reason !== '' && !parsed.ok) setFieldError(parsed.message);
                }}
              />
              <p id={HINT_ID} className="text-xs text-muted-foreground tabular-nums">
                {[...reason.trim()].length}／{VOID_REASON_MAX_LENGTH} 字，原因會寫進合約歷程
              </p>
            </div>
            {fieldError && (
              <p id={ERROR_ID} role="alert" className="text-sm text-destructive">
                {fieldError}
              </p>
            )}
            {serverError && (
              <p role="alert" className="text-sm text-destructive">
                {serverError}
              </p>
            )}
            <DialogFooter>
              <Button type="button" variant="outline" disabled={busy} onClick={close}>
                取消
              </Button>
              <Button type="submit" variant="destructive" disabled={busy} aria-busy={busy}>
                {busy ? '撤回中…' : '撤回合約'}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </>
  );
}

type DownloadLinkProps = { href: string; label: string } & ({ id: string; kind: 'signed_pdf' | 'audit_trail'; download?: undefined } | { download: () => Promise<DownloadResult>; id?: undefined; kind?: undefined });

/** 下載連結。合約的已簽 PDF 與稽核軌跡傳 id 與 kind；案件的附件二與不動產說明書（#1047）傳 download，攔截與錯誤顯示是同一套。 */
export function DownloadLink({ id, kind, href, label, download }: DownloadLinkProps) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const run = async (event: MouseEvent<HTMLAnchorElement>) => {
    // 按住修飾鍵或中鍵時照瀏覽器預設（另開分頁），不攔截
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return;
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setError(null);
    const result = download ? await download() : await downloadSignedFile(id!, kind!);
    setBusy(false);
    if (!result.ok) setError(result.message);
  };

  return (
    <>
      <Button asChild size="sm" variant="outline">
        <a href={href} aria-busy={busy} onClick={(e) => void run(e)}>
          {busy ? '下載中…' : label}
        </a>
      </Button>
      {error && (
        <p role="alert" className="basis-full text-xs text-destructive">
          {label}：{error}
        </p>
      )}
    </>
  );
}

/** 預覽 PDF（#1118）。仍是連結（沒有 JavaScript 也能用）；點下去先取檔案，成功才在新分頁開，失敗時在按鈕旁顯示提示，不開到錯誤的 JSON。 */
export function PreviewLink({ id, href, label }: { id: string; href: string; label: string }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const run = async (event: MouseEvent<HTMLAnchorElement>) => {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return;
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setError(null);
    // 先同步開出空白分頁，避免非同步取檔後被瀏覽器當成彈出視窗擋下
    const tab = window.open('', '_blank');
    const result = await fetchPreviewPdf(id);
    setBusy(false);
    if (!result.ok) {
      tab?.close();
      setError(result.message);
      return;
    }
    const url = URL.createObjectURL(result.blob);
    if (tab) tab.location.href = url;
    else window.open(url, '_blank');
    // 新分頁載入完成後就不再需要這個暫時網址
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
  };

  return (
    <>
      <Button asChild size="sm" variant="outline">
        <a href={href} target="_blank" rel="noreferrer" aria-busy={busy} onClick={(e) => void run(e)}>
          {busy ? '產生中…' : label}
        </a>
      </Button>
      {error && (
        <p role="alert" className="basis-full text-xs text-destructive">
          {label}：{error}
        </p>
      )}
    </>
  );
}

export function RefetchButton({ id }: { id: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ ok: boolean; message: string } | null>(null);

  const run = async () => {
    setBusy(true);
    setFeedback(null);
    const result = await refetchFiles(id);
    setBusy(false);
    setFeedback(result);
    if (result.ok) router.refresh();
  };

  return (
    <>
      <Button size="sm" variant="outline" disabled={busy} aria-busy={busy} onClick={() => void run()}>
        {busy ? '補抓中…' : '補抓已簽文件'}
      </Button>
      {feedback && (
        <p role={feedback.ok ? 'status' : 'alert'} className={cn('basis-full text-xs', feedback.ok ? 'text-muted-foreground' : 'text-destructive')}>
          {feedback.message}
        </p>
      )}
    </>
  );
}
