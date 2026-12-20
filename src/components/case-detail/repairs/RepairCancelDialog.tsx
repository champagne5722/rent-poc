'use client';

import { useId, useState } from 'react';
import { Alert, AlertDescription } from '@/components/reui/ui/alert';
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger } from '@/components/reui/ui/alert-dialog';
import { Button } from '@/components/reui/ui/button';
import { transitionRepair } from '@/components/repairs/repair-api';
import { toCancelBody, validateCancelReason } from '@/components/repairs/form-state';
import { REPAIR_TEXT } from '@/lib/labels/repair-labels';
import { AreaRow } from './RepairFields';

// 取消修繕（#1041，R3）：未完成的紀錄得取消，取消後鎖定、不能改回。所以先開確認視窗，原因選填。

export interface RepairCancelDialogProps {
  caseId: string;
  repairId: string;
  onDone: () => Promise<void>;
}

export default function RepairCancelDialog({ caseId, repairId, onDone }: RepairCancelDialogProps) {
  const scope = useId();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const error = validateCancelReason(reason).reason;

  const changeOpen = (next: boolean) => {
    setReason('');
    setFailure(null);
    setOpen(next);
  };

  const onSend = async () => {
    if (busy || error) return;
    setBusy(true);
    const result = await transitionRepair(caseId, repairId, toCancelBody(reason));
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
        <Button size="sm" variant="destructive">
          {REPAIR_TEXT.cancelRecordButton}
        </Button>
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{REPAIR_TEXT.cancelConfirmTitle}</AlertDialogTitle>
          <AlertDialogDescription>{REPAIR_TEXT.cancelConfirmBody}</AlertDialogDescription>
        </AlertDialogHeader>
        {failure && (
          <Alert variant="destructive">
            <AlertDescription className="break-words">{failure}</AlertDescription>
          </Alert>
        )}
        <AreaRow scope={scope} name="reason" label={REPAIR_TEXT.fieldCancelReason} value={reason} error={error} onChange={setReason} />
        <AlertDialogFooter>
          <AlertDialogCancel disabled={busy}>{REPAIR_TEXT.cancelConfirmBack}</AlertDialogCancel>
          <AlertDialogAction
            variant="destructive"
            disabled={busy || !!error}
            aria-busy={busy}
            onClick={(e) => {
              e.preventDefault();
              void onSend();
            }}
          >
            {REPAIR_TEXT.cancelConfirmOk}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
