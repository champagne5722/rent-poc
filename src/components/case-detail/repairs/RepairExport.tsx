'use client';

import { useState } from 'react';
import { Alert, AlertDescription } from '@/components/reui/ui/alert';
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger } from '@/components/reui/ui/alert-dialog';
import { Button } from '@/components/reui/ui/button';
import { downloadRepairExport, sendRepairExport } from '@/components/repairs/repair-api';
import { REPAIR_TEXT } from '@/lib/labels/repair-labels';

// 轉租的修繕紀錄匯出（#1041，R4，後端 #1036）：下載 PDF（只要讀得到），或寄給案件目前有效的承租人（要能管理）。
// 寄出不能收回，所以先開確認視窗。同一份 5 分鐘內重寄會被擋下（409），畫面直接顯示原因。

export interface RepairExportProps {
  caseId: string;
  mode: { download: boolean; send: boolean };
}

export default function RepairExport({ caseId, mode }: RepairExportProps) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [notice, setNotice] = useState<{ tone: 'ok' | 'error'; text: string } | null>(null);

  const onSend = async () => {
    if (busy) return;
    setBusy(true);
    const result = await sendRepairExport(caseId);
    setBusy(false);
    setOpen(false);
    if (!result.ok) {
      setNotice({ tone: 'error', text: result.message });
      return;
    }
    const { sent, failed, auditWarning } = result.data;
    const base = failed > 0 ? REPAIR_TEXT.exportPartial(sent, failed) : REPAIR_TEXT.exportSent(sent);
    setNotice({ tone: failed > 0 || auditWarning ? 'error' : 'ok', text: auditWarning ? `${base}。${REPAIR_TEXT.exportAuditWarning}` : base });
  };

  // 用 fetch 取檔：伺服器回 JSON 錯誤時，在畫面顯示原因，不讓頁面跳走（#1107）
  const onDownload = async () => {
    if (downloading) return;
    setDownloading(true);
    setNotice(null);
    const result = await downloadRepairExport(caseId);
    setDownloading(false);
    if (!result.ok) {
      setNotice({ tone: 'error', text: result.message });
      return;
    }
    const url = URL.createObjectURL(result.data.blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = result.data.fileName;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2">
        {mode.download && (
          <Button type="button" size="sm" variant="outline" disabled={downloading} aria-busy={downloading} onClick={() => void onDownload()}>
            {downloading ? REPAIR_TEXT.exportDownloading : REPAIR_TEXT.exportDownload}
          </Button>
        )}
        {mode.send && (
          <AlertDialog open={open} onOpenChange={(next) => !busy && setOpen(next)}>
            <AlertDialogTrigger asChild>
              <Button size="sm" variant="outline">
                {REPAIR_TEXT.exportSend}
              </Button>
            </AlertDialogTrigger>
            <AlertDialogContent size="sm">
              <AlertDialogHeader>
                <AlertDialogTitle>{REPAIR_TEXT.exportSendTitle}</AlertDialogTitle>
                <AlertDialogDescription className="break-words">{REPAIR_TEXT.exportSendBody}</AlertDialogDescription>
              </AlertDialogHeader>
              <AlertDialogFooter>
                <AlertDialogCancel disabled={busy}>{REPAIR_TEXT.exportSendBack}</AlertDialogCancel>
                <AlertDialogAction
                  disabled={busy}
                  aria-busy={busy}
                  onClick={(e) => {
                    e.preventDefault();
                    void onSend();
                  }}
                >
                  {busy ? REPAIR_TEXT.exportSending : REPAIR_TEXT.exportSendOk}
                </AlertDialogAction>
              </AlertDialogFooter>
            </AlertDialogContent>
          </AlertDialog>
        )}
      </div>
      {notice && (
        <Alert variant={notice.tone === 'error' ? 'destructive' : 'default'} role={notice.tone === 'error' ? 'alert' : 'status'}>
          <AlertDescription className="break-words">{notice.text}</AlertDescription>
        </Alert>
      )}
    </div>
  );
}
