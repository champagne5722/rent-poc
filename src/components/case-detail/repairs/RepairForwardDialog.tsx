'use client';

import { useId, useState } from 'react';
import { Alert, AlertDescription } from '@/components/reui/ui/alert';
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/reui/ui/alert-dialog';
import { Button } from '@/components/reui/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from '@/components/reui/ui/dialog';
import { forwardRepair } from '@/components/repairs/repair-api';
import { CHANNEL_VALUES, emptyForwardForm, fieldId, firstErrorField, FORWARD_FIELD_ORDER, toForwardBody, validateForward, type ForwardForm } from '@/components/repairs/form-state';
import type { CaseDetailMember } from '@/lib/case-detail/view';
import { REPAIR_CHANNEL_LABELS, REPAIR_TEXT } from '@/lib/labels/repair-labels';
import type { RepairView } from '@/lib/repairs/types';
import { reporterChoices } from './RepairCreateDialog';
import { AreaRow, SelectRow, TextRow } from './RepairFields';

// 記錄已轉知屋主（#1107，#1080 的規則）：代管案件的委託範圍不含修繕時，業者不處理修繕，只記錄「已轉知屋主」。
// 這筆紀錄寫入後不能修改，也不能改狀態，所以檢查通過後先開確認視窗。

export interface RepairForwardDialogProps {
  caseId: string;
  members: readonly CaseDetailMember[];
  /** 這個案件已有的修繕紀錄（不含轉知紀錄），選填對應哪一筆。 */
  relatable: readonly RepairView[];
  onDone: () => Promise<void>;
}

const channelOptions = CHANNEL_VALUES.map((v) => ({ value: v, label: REPAIR_CHANNEL_LABELS[v] }));

export default function RepairForwardDialog({ caseId, members, relatable, onDone }: RepairForwardDialogProps) {
  const scope = useId();
  const [open, setOpen] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [form, setForm] = useState<ForwardForm>(emptyForwardForm);
  const [submitted, setSubmitted] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const errors = submitted ? validateForward(form) : {};
  const set = (key: keyof ForwardForm) => (value: string) => setForm((f) => ({ ...f, [key]: value }));
  const common = (name: keyof ForwardForm) => ({ scope, name, value: form[name], error: errors[name], onChange: set(name) });

  const changeOpen = (next: boolean) => {
    setForm(emptyForwardForm());
    setSubmitted(false);
    setFailure(null);
    setConfirmOpen(false);
    setOpen(next);
  };

  const onAsk = () => {
    setSubmitted(true);
    setFailure(null);
    const first = firstErrorField(validateForward(form), FORWARD_FIELD_ORDER);
    if (first) {
      document.getElementById(fieldId(scope, first))?.focus();
      return;
    }
    setConfirmOpen(true);
  };

  const onSend = async () => {
    if (busy) return;
    setBusy(true);
    const result = await forwardRepair(caseId, toForwardBody(form));
    setBusy(false);
    setConfirmOpen(false);
    if (!result.ok) {
      setFailure(result.message);
      return;
    }
    changeOpen(false);
    await onDone();
  };

  const relatedOptions = relatable.map((v) => ({ value: v.record.id, label: `${v.record.reportedOn}　${[...v.record.description].slice(0, 30).join('')}` }));

  return (
    <Dialog open={open} onOpenChange={(next) => !busy && changeOpen(next)}>
      <DialogTrigger asChild>
        <Button size="sm" variant="outline">
          {REPAIR_TEXT.forwardButton}
        </Button>
      </DialogTrigger>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{REPAIR_TEXT.forwardTitle}</DialogTitle>
          <DialogDescription>{REPAIR_TEXT.forwardHint}</DialogDescription>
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
          <AreaRow {...common('description')} label={REPAIR_TEXT.fieldForwardDescription} required rows={4} />
          <SelectRow {...common('reporterPartyId')} label={REPAIR_TEXT.fieldReporter} emptyLabel={REPAIR_TEXT.reporterHost} options={reporterChoices(members)} />
          <SelectRow {...common('channel')} label="報修管道（選填）" emptyLabel={REPAIR_TEXT.none} options={channelOptions} />
          <TextRow {...common('reportedOn')} label={REPAIR_TEXT.fieldReportedOn} type="date" hint="沒填用今天" />
          <TextRow {...common('lessorNotifiedOn')} label={REPAIR_TEXT.fieldLessorNotifiedOnForward} type="date" />
          <SelectRow {...common('lessorNotifiedVia')} label={REPAIR_TEXT.fieldLessorNotifiedViaForward} emptyLabel={REPAIR_TEXT.none} options={channelOptions} />
          <TextRow {...common('lessorRespondedOn')} label={REPAIR_TEXT.fieldForwardRespondedOn} type="date" />
          {relatedOptions.length > 0 && <SelectRow {...common('relatedRecordId')} label={REPAIR_TEXT.fieldForwardRelated} emptyLabel={REPAIR_TEXT.none} options={relatedOptions} />}
          <AreaRow {...common('lessorResponse')} label={REPAIR_TEXT.fieldForwardResponse} />
        </form>
        <DialogFooter>
          <Button type="button" variant="outline" disabled={busy} onClick={() => changeOpen(false)}>
            {REPAIR_TEXT.cancelButton}
          </Button>
          <Button type="submit" form={`${scope}-form`} disabled={busy}>
            {REPAIR_TEXT.forwardSubmit}
          </Button>
        </DialogFooter>
        <AlertDialog open={confirmOpen} onOpenChange={(next) => !busy && setConfirmOpen(next)}>
          <AlertDialogContent size="sm">
            <AlertDialogHeader>
              <AlertDialogTitle>{REPAIR_TEXT.forwardConfirmTitle}</AlertDialogTitle>
              <AlertDialogDescription>{REPAIR_TEXT.forwardConfirmBody}</AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel disabled={busy}>{REPAIR_TEXT.forwardConfirmBack}</AlertDialogCancel>
              <AlertDialogAction
                disabled={busy}
                aria-busy={busy}
                onClick={(e) => {
                  e.preventDefault();
                  void onSend();
                }}
              >
                {REPAIR_TEXT.forwardConfirmOk}
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      </DialogContent>
    </Dialog>
  );
}
