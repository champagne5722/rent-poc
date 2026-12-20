'use client';

import { useState } from 'react';
import { Alert, AlertDescription } from '@/components/reui/ui/alert';
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger } from '@/components/reui/ui/alert-dialog';
import { Button } from '@/components/reui/ui/button';
import { transitionRepair } from '@/components/repairs/repair-api';
import { REPAIR_TEXT } from '@/lib/labels/repair-labels';

// 開始處理（#1041，R3）：狀態只能往前，改成處理中之後不能退回已報修，所以先確認。

export default function RepairStartDialog({ caseId, repairId, onDone }: { caseId: string; repairId: string; onDone: () => Promise<void> }) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);

  const changeOpen = (next: boolean) => {
    setFailure(null);
    setOpen(next);
  };

  const onSend = async () => {
    if (busy) return;
    setBusy(true);
    const result = await transitionRepair(caseId, repairId, { type: 'start' });
    setBusy(false);
    if (!result.ok) {
      setFailure(result.message);
      return;
    }
    changeOpen(false);
    await onDone();
  };

  return (
    <AlertDialog open={open} onOpenChange={(next) => !busy && changeOpen(next)}>
      <AlertDialogTrigger asChild>
        <Button size="sm" variant="outline">
          {REPAIR_TEXT.startButton}
        </Button>
      </AlertDialogTrigger>
      <AlertDialogContent size="sm">
        <AlertDialogHeader>
          <AlertDialogTitle>{REPAIR_TEXT.startConfirmTitle}</AlertDialogTitle>
          <AlertDialogDescription>{REPAIR_TEXT.startConfirmBody}狀態只能往前，不能退回已報修。</AlertDialogDescription>
        </AlertDialogHeader>
        {failure && (
          <Alert variant="destructive">
            <AlertDescription className="break-words">{failure}</AlertDescription>
          </Alert>
        )}
        <AlertDialogFooter>
          <AlertDialogCancel disabled={busy}>{REPAIR_TEXT.startConfirmBack}</AlertDialogCancel>
          <AlertDialogAction
            disabled={busy}
            aria-busy={busy}
            onClick={(e) => {
              e.preventDefault();
              void onSend();
            }}
          >
            {REPAIR_TEXT.startConfirmOk}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
