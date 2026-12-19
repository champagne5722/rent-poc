'use client';

import { useRef, useState, useTransition, type FormEvent } from 'react';
import { useRouter } from 'next/navigation';
import { Button } from '@/components/reui/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/reui/ui/dialog';
import { Textarea } from '@/components/reui/ui/textarea';
import { Label } from '@/components/reui/ui/label';
import { parseVoidReason, VOID_REASON_MAX_LENGTH } from '@/lib/contracts/void-reason';
import { copyContract, voidContract } from './doc-actions-api';

// 文件頁操作區的「複製為新草稿」與「撤回」（#943，規格 #993）。
// 複製：可逆（新草稿能放棄），不確認；按下後按鈕停用到完成，避免連點建出多份草稿；成功後導到新草稿的文件頁。
// 撤回：不可逆，會作廢當事人手上的簽署任務，所以先開確認視窗，視窗寫明後果與下一步，並要填原因（去除前後空白後 1 到 200 字）。
// 視窗用 Dialog（焦點留在視窗內、Esc 關閉）；原因欄是單行輸入，Enter 走表單送出，沒填時顯示欄位錯誤而不送出。
// 失敗時視窗保持開啟、保留原因、顯示錯誤；成功後關閉視窗並重新讀取頁面，頁面顯示已撤回。
// 示範站與正式站用同一套畫面，沒有示範專用的分支。

const ERROR_ID = 'void-reason-error';
const HINT_ID = 'void-reason-hint';

export const VOID_DIALOG_WARNING = '撤回後合約作廢，無法恢復；要修改內容，請複製成新草稿';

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

export function VoidButton({ id, documentName }: { id: string; documentName: string }) {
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
    router.replace(`/contracts/${encodeURIComponent(id)}?notice=voided`);
    router.refresh();
  };

  return (
    <>
      <Button size="sm" variant="destructive" onClick={() => setOpen(true)}>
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
              <DialogDescription>{VOID_DIALOG_WARNING}</DialogDescription>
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
