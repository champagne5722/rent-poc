'use client';

import { useId, useState } from 'react';
import { Alert, AlertDescription } from '@/components/reui/ui/alert';
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/reui/ui/alert-dialog';
import { Button } from '@/components/reui/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from '@/components/reui/ui/dialog';
import { transitionRepair } from '@/components/repairs/repair-api';
import { COMPLETE_FIELD_ORDER, emptyCompleteForm, fieldId, firstErrorField, PAYER_VALUES, toCompleteBody, validateComplete, type CompleteForm } from '@/components/repairs/form-state';
import { REPAIR_PAYER_LABELS, REPAIR_TEXT } from '@/lib/labels/repair-labels';
import type { RepairRecord } from '@/lib/repairs/types';
import { SelectRow, TextRow } from './RepairFields';

// 完成修繕（#1041，R3）：必填費用（得為 0）與付款方。完成後紀錄鎖定，所以檢查通過後先開確認視窗，確認前不呼叫 API。

export interface RepairCompleteDialogProps {
  caseId: string;
  record: Pick<RepairRecord, 'id' | 'reportedOn' | 'description'>;
  onDone: () => Promise<void>;
}

export default function RepairCompleteDialog({ caseId, record, onDone }: RepairCompleteDialogProps) {
  const scope = useId();
  const [open, setOpen] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [form, setForm] = useState<CompleteForm>(emptyCompleteForm);
  const [submitted, setSubmitted] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const errors = submitted ? validateComplete(form, record) : {};
  const set = (key: keyof CompleteForm) => (value: string) => setForm((f) => ({ ...f, [key]: value }));

  const changeOpen = (next: boolean) => {
    setForm(emptyCompleteForm());
    setSubmitted(false);
    setFailure(null);
    setConfirmOpen(false);
    setOpen(next);
  };

  const onAsk = () => {
    setSubmitted(true);
    setFailure(null);
    const first = firstErrorField(validateComplete(form, record), COMPLETE_FIELD_ORDER);
    if (first) {
      document.getElementById(fieldId(scope, first))?.focus();
      return;
    }
    setConfirmOpen(true);
  };

  const onSend = async () => {
    if (busy) return;
    setBusy(true);
    const result = await transitionRepair(caseId, record.id, toCompleteBody(form));
    setBusy(false);
    setConfirmOpen(false);
    if (!result.ok) {
      setFailure(result.message);
      return;
    }
    changeOpen(false);
    await onDone();
  };

  return (
    <Dialog open={open} onOpenChange={(next) => !busy && changeOpen(next)}>
      <DialogTrigger asChild>
        <Button size="sm" variant="outline">
          {REPAIR_TEXT.completeButton}
        </Button>
      </DialogTrigger>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{REPAIR_TEXT.completeTitle}</DialogTitle>
          <DialogDescription>{REPAIR_TEXT.completeIrreversible}</DialogDescription>
        </DialogHeader>
        <form
          noValidate
          id={`${scope}-form`}
          className="flex flex-col gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            onAsk();
          }}
        >
          {failure && (
            <Alert variant="destructive" role="alert">
              <AlertDescription className="break-words">{failure}</AlertDescription>
            </Alert>
          )}
          <TextRow scope={scope} name="cost" label={REPAIR_TEXT.fieldCost} required inputMode="numeric" value={form.cost} error={errors.cost} onChange={set('cost')} />
          <SelectRow scope={scope} name="payer" label={REPAIR_TEXT.fieldPayer} required value={form.payer} error={errors.payer} options={PAYER_VALUES.map((v) => ({ value: v, label: REPAIR_PAYER_LABELS[v] }))} onChange={set('payer')} />
          <TextRow scope={scope} name="completedOn" label={REPAIR_TEXT.fieldCompletedOn} type="date" value={form.completedOn} error={errors.completedOn} onChange={set('completedOn')} />
          <TextRow scope={scope} name="repairedBy" label={REPAIR_TEXT.fieldRepairedBy} value={form.repairedBy} error={errors.repairedBy} onChange={set('repairedBy')} />
        </form>
        <DialogFooter>
          <Button type="button" variant="outline" disabled={busy} onClick={() => changeOpen(false)}>
            {REPAIR_TEXT.cancelButton}
          </Button>
          <Button type="submit" form={`${scope}-form`} disabled={busy}>
            {REPAIR_TEXT.completeSubmit}
          </Button>
        </DialogFooter>
        <AlertDialog open={confirmOpen} onOpenChange={(next) => !busy && setConfirmOpen(next)}>
          <AlertDialogContent size="sm">
            <AlertDialogHeader>
              <AlertDialogTitle>{REPAIR_TEXT.completeConfirmTitle}</AlertDialogTitle>
              <AlertDialogDescription className="break-words">{REPAIR_TEXT.completeConfirmBody}</AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel disabled={busy}>{REPAIR_TEXT.completeConfirmBack}</AlertDialogCancel>
              <AlertDialogAction
                disabled={busy}
                aria-busy={busy}
                onClick={(e) => {
                  e.preventDefault();
                  void onSend();
                }}
              >
                {REPAIR_TEXT.completeConfirmOk}
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      </DialogContent>
    </Dialog>
  );
}
