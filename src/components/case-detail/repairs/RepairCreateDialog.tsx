'use client';

import { useId, useState } from 'react';
import { Alert, AlertDescription } from '@/components/reui/ui/alert';
import { Button } from '@/components/reui/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from '@/components/reui/ui/dialog';
import { createRepair } from '@/components/repairs/repair-api';
import { CHANNEL_VALUES, emptyReportForm, fieldId, firstErrorField, REPORT_FIELD_ORDER, toReportBody, validateReport, type ReportForm } from '@/components/repairs/form-state';
import type { CaseDetailMember } from '@/lib/case-detail/view';
import { REPAIR_CHANNEL_LABELS, REPAIR_RESPONSIBILITY_TEXT, REPAIR_TEXT, REPORTER_RELATION_LABELS } from '@/lib/labels/repair-labels';
import type { RepairAnnexRow } from '@/lib/repairs/types';
import { AreaRow, SelectRow, TextRow } from './RepairFields';

// 代承租人建立報修（#1041，R6）：承租人用電話回報時，業者在這裡登錄。報修內容與管道必填，其餘選填。
// 報修人選案件目前有效的承租人與共同承租人，沒選就是主辦組織代為登錄。登錄之後承租人也看得到這筆紀錄。

export function reporterChoices(members: readonly CaseDetailMember[]): { value: string; label: string }[] {
  const seen = new Set<string>();
  const out: { value: string; label: string }[] = [];
  for (const m of members) {
    if (!m.active || !m.tenant || !m.partyId || seen.has(m.partyId)) continue;
    seen.add(m.partyId);
    out.push({ value: m.partyId, label: `${m.name}（${m.relationLabel || REPORTER_RELATION_LABELS.lessee}）` });
  }
  return out;
}

export interface RepairCreateDialogProps {
  caseId: string;
  annexRows: readonly RepairAnnexRow[];
  members: readonly CaseDetailMember[];
  onCreated: () => Promise<void>;
}

export default function RepairCreateDialog({ caseId, annexRows, members, onCreated }: RepairCreateDialogProps) {
  const scope = useId();
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState<ReportForm>(emptyReportForm);
  const [submitted, setSubmitted] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const errors = submitted ? validateReport(form) : {};
  const set = (key: keyof ReportForm) => (value: string) => setForm((f) => ({ ...f, [key]: value }));

  const changeOpen = (next: boolean) => {
    setForm(emptyReportForm());
    setSubmitted(false);
    setFailure(null);
    setOpen(next);
  };

  const onSubmit = async () => {
    if (busy) return;
    setSubmitted(true);
    setFailure(null);
    const first = firstErrorField(validateReport(form), REPORT_FIELD_ORDER);
    if (first) {
      document.getElementById(fieldId(scope, first))?.focus();
      return;
    }
    setBusy(true);
    const result = await createRepair(caseId, toReportBody(form));
    setBusy(false);
    if (!result.ok) {
      setFailure(result.message);
      return;
    }
    changeOpen(false);
    await onCreated();
  };

  return (
    <Dialog open={open} onOpenChange={(next) => !busy && changeOpen(next)}>
      <DialogTrigger asChild>
        <Button size="sm" variant="outline">
          {REPAIR_TEXT.createButton}
        </Button>
      </DialogTrigger>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{REPAIR_TEXT.createTitle}</DialogTitle>
          <DialogDescription>承租人用電話或當面回報時，由你代為登錄。承租人也看得到這筆紀錄。</DialogDescription>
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
            <Alert variant="destructive">
              <AlertDescription className="break-words">{failure}</AlertDescription>
            </Alert>
          )}
          <AreaRow scope={scope} name="description" label={REPAIR_TEXT.fieldDescription} required rows={4} value={form.description} error={errors.description} onChange={set('description')} />
          <TextRow scope={scope} name="location" label={REPAIR_TEXT.fieldLocation} value={form.location} error={errors.location} onChange={set('location')} />
          <SelectRow scope={scope} name="channel" label={REPAIR_TEXT.fieldChannel} required value={form.channel} error={errors.channel} options={CHANNEL_VALUES.map((v) => ({ value: v, label: REPAIR_CHANNEL_LABELS[v] }))} onChange={set('channel')} />
          <TextRow scope={scope} name="reportedOn" label={REPAIR_TEXT.fieldReportedOn} type="date" hint="沒填用今天" value={form.reportedOn} error={errors.reportedOn} onChange={set('reportedOn')} />
          <SelectRow scope={scope} name="reporterPartyId" label={REPAIR_TEXT.fieldReporter} value={form.reporterPartyId} options={reporterChoices(members)} emptyLabel={REPAIR_TEXT.reporterHost} onChange={set('reporterPartyId')} />
          {annexRows.length > 0 && (
            <SelectRow
              scope={scope}
              name="annexRowNo"
              label={REPAIR_TEXT.annexRowLabel}
              hint={REPAIR_TEXT.annexRowDataNote}
              value={form.annexRowNo}
              options={annexRows.map((r) => ({ value: String(r.rowNo), label: REPAIR_TEXT.annexRowText(r.name, r.quantity, REPAIR_RESPONSIBILITY_TEXT[r.repair]) }))}
              emptyLabel={REPAIR_TEXT.annexRowNone}
              onChange={set('annexRowNo')}
            />
          )}
        </form>
        <DialogFooter>
          <Button type="button" variant="outline" disabled={busy} onClick={() => changeOpen(false)}>
            {REPAIR_TEXT.cancelButton}
          </Button>
          <Button type="submit" form={`${scope}-form`} disabled={busy} aria-busy={busy}>
            {busy ? '登錄中…' : REPAIR_TEXT.createSubmit}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
