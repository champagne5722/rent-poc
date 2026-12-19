'use client';

import { useState, useTransition, type FormEvent } from 'react';
import { useRouter } from 'next/navigation';
import { Button } from '@/components/reui/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/reui/ui/dialog';
import { Input } from '@/components/reui/ui/input';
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

export function CopyButton({ id, documentName }: { id: string; documentName: string }) {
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
        複製為新草稿
      </Button>
      <p role="status" className={error ? 'basis-full text-xs text-destructive' : 'basis-full text-xs text-muted-foreground empty:hidden'}>
        {working ? `正在複製${documentName}…` : (error ?? '')}
      </p>
    </>
  );
}

export function VoidButton({ id, documentName }: { id: string; documentName: string }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [refreshing, startRefresh] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState('');
  // 欄位錯誤只在送出時檢查（離開欄位時也算，見 onBlur）；輸入中途不報錯
  const [checked, setChecked] = useState(false);
  const parsed = parseVoidReason(reason);
  const fieldError = checked && !parsed.ok ? parsed.message : null;
  const shownError = fieldError ?? error;

  const close = () => {
    setOpen(false);
    setError(null);
    setChecked(false);
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setChecked(true);
    setError(null);
    if (!parsed.ok) return;
    setBusy(true);
    const result = await voidContract(id, parsed.reason);
    setBusy(false);
    if (!result.ok) {
      setError(result.message);
      return;
    }
    setNotice(result.message);
    setReason('');
    close();
    startRefresh(() => router.refresh());
  };

  return (
    <>
      <Button size="sm" variant="destructive" onClick={() => setOpen(true)}>
        撤回
      </Button>
      <p role="status" className="basis-full text-xs text-muted-foreground empty:hidden">
        {refreshing ? '重新讀取中…' : notice}
      </p>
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
              <Input
                id="void-reason"
                value={reason}
                autoComplete="off"
                aria-required="true"
                aria-describedby={shownError ? `${HINT_ID} ${ERROR_ID}` : HINT_ID}
                aria-invalid={shownError ? true : undefined}
                onChange={(e) => setReason(e.target.value)}
                onBlur={() => reason !== '' && setChecked(true)}
              />
              <p id={HINT_ID} className="text-xs text-muted-foreground tabular-nums">
                {[...reason.trim()].length}／{VOID_REASON_MAX_LENGTH} 字，原因會寫進合約歷程
              </p>
            </div>
            {shownError && (
              <p id={ERROR_ID} role="alert" className="text-sm text-destructive">
                {shownError}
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
