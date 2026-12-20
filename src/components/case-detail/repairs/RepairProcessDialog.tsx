'use client';

import { useId, useState } from 'react';
import { Alert, AlertDescription } from '@/components/reui/ui/alert';
import { Button } from '@/components/reui/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from '@/components/reui/ui/dialog';
import { saveDetails } from '@/components/repairs/repair-api';
import { fieldId, firstErrorField, PROCESS_FIELD_ORDER, processFormFromRecord, toProcessPatch, validateProcess, CHANNEL_VALUES, LIABILITY_BASIS_VALUES, type ProcessForm } from '@/components/repairs/form-state';
import { LIABILITY_BASIS_LABELS, REPAIR_CHANNEL_LABELS, REPAIR_TEXT } from '@/lib/labels/repair-labels';
import type { RepairRecord } from '@/lib/repairs/types';
import { AreaRow, SelectRow, TextRow } from './RepairFields';

// 編輯處理過程（#1107）：通知出租人、催告、所定期限、出租人回應、入內修繕通知、影響居住、承租人終止租約、責任依據。
// 欄位是處理者的自述，平台不判斷期限是否相當。完成與取消之前才能改，之後可再改，所以儲存不必先確認。
// 每次開啟與關閉都用目前的紀錄重設欄位、錯誤與失敗訊息。

export interface RepairProcessDialogProps {
  caseId: string;
  record: RepairRecord;
  onDone: () => Promise<void>;
}

const channelOptions = CHANNEL_VALUES.map((v) => ({ value: v, label: REPAIR_CHANNEL_LABELS[v] }));
const basisOptions = LIABILITY_BASIS_VALUES.map((v) => ({ value: v, label: LIABILITY_BASIS_LABELS[v] }));

export default function RepairProcessDialog({ caseId, record, onDone }: RepairProcessDialogProps) {
  const scope = useId();
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState<ProcessForm>(() => processFormFromRecord(record));
  const [submitted, setSubmitted] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const errors = submitted ? validateProcess(form) : {};
  const set = (key: keyof ProcessForm) => (value: string) => setForm((f) => ({ ...f, [key]: value }));
  const common = (name: keyof ProcessForm) => ({ scope, name, value: form[name], error: errors[name], onChange: set(name) });

  const changeOpen = (next: boolean) => {
    setForm(processFormFromRecord(record));
    setSubmitted(false);
    setFailure(null);
    setOpen(next);
  };

  const onSubmit = async () => {
    if (busy) return;
    setSubmitted(true);
    setFailure(null);
    const first = firstErrorField(validateProcess(form), PROCESS_FIELD_ORDER);
    if (first) {
      document.getElementById(fieldId(scope, first))?.focus();
      return;
    }
    const patch = toProcessPatch(form, record);
    if (patch === null) {
      setFailure(REPAIR_TEXT.processNothingChanged);
      return;
    }
    setBusy(true);
    const result = await saveDetails(caseId, record.id, patch);
    setBusy(false);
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
          {REPAIR_TEXT.processEdit}
        </Button>
      </DialogTrigger>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{REPAIR_TEXT.processEditTitle}</DialogTitle>
          <DialogDescription>{REPAIR_TEXT.processSelfReport}</DialogDescription>
        </DialogHeader>
        <form
          noValidate
          id={`${scope}-form`}
          className="flex flex-col gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            void onSubmit();
          }}
        >
          {failure && (
            <Alert variant="destructive" role="alert">
              <AlertDescription className="break-words">{failure}</AlertDescription>
            </Alert>
          )}
          <SelectRow {...common('liabilityBasis')} label={REPAIR_TEXT.fieldLiabilityBasis} emptyLabel={REPAIR_TEXT.none} options={basisOptions} />
          <TextRow {...common('lessorNotifiedOn')} label={REPAIR_TEXT.fieldLessorNotifiedOn} type="date" />
          <SelectRow {...common('lessorNotifiedVia')} label={REPAIR_TEXT.fieldLessorNotifiedVia} emptyLabel={REPAIR_TEXT.none} options={channelOptions} />
          <TextRow {...common('demandOn')} label={REPAIR_TEXT.fieldDemandOn} type="date" />
          <SelectRow {...common('demandVia')} label={REPAIR_TEXT.fieldDemandVia} emptyLabel={REPAIR_TEXT.none} options={channelOptions} />
          <TextRow {...common('demandDeadline')} label={REPAIR_TEXT.fieldDemandDeadline} type="date" hint="填催告時所定的到期日。平台不判斷期限是否相當。" />
          <TextRow {...common('lessorRespondedOn')} label={REPAIR_TEXT.fieldLessorRespondedOn} type="date" />
          <AreaRow {...common('lessorResponse')} label={REPAIR_TEXT.fieldLessorResponse} />
          <TextRow {...common('entryNoticeOn')} label={REPAIR_TEXT.fieldEntryNoticeOn} type="date" />
          <TextRow {...common('impactScope')} label={REPAIR_TEXT.fieldImpactScope} />
          <TextRow {...common('impactFrom')} label={REPAIR_TEXT.fieldImpactFrom} type="date" />
          <TextRow {...common('impactTo')} label={REPAIR_TEXT.fieldImpactTo} type="date" />
          <TextRow {...common('lesseeTerminatedOn')} label={REPAIR_TEXT.fieldLesseeTerminatedOn} type="date" />
        </form>
        <DialogFooter>
          <Button type="button" variant="outline" disabled={busy} onClick={() => changeOpen(false)}>
            {REPAIR_TEXT.cancelButton}
          </Button>
          <Button type="submit" form={`${scope}-form`} disabled={busy} aria-busy={busy}>
            {REPAIR_TEXT.processSave}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
