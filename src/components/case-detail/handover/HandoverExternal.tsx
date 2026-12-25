'use client';

import { useId, useRef, useState } from 'react';
import { Alert, AlertDescription, AlertTitle } from '@/components/reui/ui/alert';
import { Badge } from '@/components/reui/ui/badge';
import { Button } from '@/components/reui/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/reui/ui/dialog';
import { Input } from '@/components/reui/ui/input';
import { Label } from '@/components/reui/ui/label';
import { Textarea } from '@/components/reui/ui/textarea';
import { errorProps } from '@/components/field-error';
import { externalCompletionScanUrl, recordExternalCompletion } from '@/lib/inspection-external-completion/external-completion-api';
import {
  emptyExternalCompletionForm,
  firstExternalCompletionError,
  hasExternalCompletionErrors,
  todayInTaipei,
  toExternalCompletionFormData,
  validateExternalCompletion,
  type ExternalCompletionField,
  type ExternalCompletionForm,
} from '@/components/inspection/external-completion-form';
import { formatTaipei } from '@/lib/case-display';
import { EXTERNAL_COMPLETION_NOTE_MAX, type ExternalCompletionRecord } from '@/lib/inspection-external-completion/types';
import type { CertificateExternalCompletionSummary } from '@/lib/inspection-records/types';
import { EXTERNAL_COMPLETION_TEXT } from '@/lib/labels/inspection-external-completion-labels';

// 點交證明「在系統外完成」（#1100，規格 #1028 R11 的第二條路徑）。退租點交確認後，業者在系統外完成證明，回來記錄一筆，含掃描檔。
// 記錄後不能改也不能刪，案件進入結算中，所以按下入口先開確認視窗：視窗列出記錄之後的後果，通過檢查才送出，失敗時視窗維持開啟並保留輸入。
// 文字用 labels/inspection-external-completion-labels，與舊版同一份；文字不寫「視為完成」，平台只記錄業者說的事實。
// 表單的檢查用舊版同一份（inspection/external-completion-form），伺服器仍是最後一道檢查。

function FieldError({ id, text }: { id: string; text?: string }) {
  if (!text) return null;
  return (
    <p id={id} role="alert" className="break-words text-sm text-destructive">
      {text}
    </p>
  );
}

export interface ExternalCompletionFormBodyProps {
  today: string;
  busy: boolean;
  failure: string | null;
  /** 回 true 代表記錄成功，視窗隨後關閉。 */
  onSubmit: (data: FormData) => Promise<boolean>;
  onClose: () => void;
}

/** 視窗裡的表單。欄位錯誤在送出後才顯示，第一個有錯的欄位取得焦點。 */
export function ExternalCompletionFormBody({ today, busy, failure, onSubmit, onClose }: ExternalCompletionFormBodyProps) {
  const scope = useId();
  const [form, setForm] = useState<ExternalCompletionForm>(() => emptyExternalCompletionForm(today));
  const [submitted, setSubmitted] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const errors = submitted ? validateExternalCompletion(form, today) : {};
  const idOf = (f: ExternalCompletionField) => `${scope}-external-${f}`;
  const set = <K extends keyof ExternalCompletionForm>(field: K, value: ExternalCompletionForm[K]) => setForm((f) => ({ ...f, [field]: value }));

  const submit = async () => {
    if (busy) return;
    setSubmitted(true);
    const found = validateExternalCompletion(form, today);
    if (hasExternalCompletionErrors(found)) {
      const first = firstExternalCompletionError(found);
      if (first) window.setTimeout(() => document.getElementById(idOf(first))?.focus(), 0);
      return;
    }
    if (await onSubmit(toExternalCompletionFormData(form))) onClose();
  };

  const field = (f: ExternalCompletionField) => ({ id: idOf(f), ...errorProps(errors[f] !== undefined, `${idOf(f)}-error`) });

  return (
    <form
      aria-label={EXTERNAL_COMPLETION_TEXT.dialogTitle}
      noValidate
      className="flex flex-col gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <Alert>
        <AlertTitle>{EXTERNAL_COMPLETION_TEXT.consequenceTitle}</AlertTitle>
        <AlertDescription>
          <ul className="list-disc pl-5">
            {EXTERNAL_COMPLETION_TEXT.consequences.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
        </AlertDescription>
      </Alert>
      <p className="break-words text-sm text-muted-foreground">{EXTERNAL_COMPLETION_TEXT.dialogNotice}</p>
      {failure && (
        <p role="alert" className="break-words text-sm text-destructive">
          {failure}
        </p>
      )}
      <div className="flex flex-col gap-1.5">
        <Label htmlFor={idOf('completedOn')}>{EXTERNAL_COMPLETION_TEXT.completedOn}</Label>
        <Input {...field('completedOn')} name="completedOn" type="date" max={today} value={form.completedOn} aria-required="true" onChange={(e) => set('completedOn', e.target.value)} />
        <p className="text-sm text-muted-foreground">{EXTERNAL_COMPLETION_TEXT.completedOnHint}</p>
        <FieldError id={`${idOf('completedOn')}-error`} text={errors.completedOn} />
      </div>
      <div className="flex flex-col gap-1.5">
        <Label htmlFor={idOf('note')}>{EXTERNAL_COMPLETION_TEXT.note}</Label>
        <Textarea {...field('note')} name="note" rows={4} value={form.note} aria-required="true" onChange={(e) => set('note', e.target.value)} />
        <p className="text-sm text-muted-foreground">
          {EXTERNAL_COMPLETION_TEXT.noteHint}
          <span className="ml-2">{EXTERNAL_COMPLETION_TEXT.noteCounter([...form.note.trim()].length, EXTERNAL_COMPLETION_NOTE_MAX)}</span>
        </p>
        <FieldError id={`${idOf('note')}-error`} text={errors.note} />
      </div>
      <div className="flex flex-col gap-1.5">
        <Label htmlFor={idOf('scan')}>{EXTERNAL_COMPLETION_TEXT.scan}</Label>
        <div className="flex flex-wrap items-center gap-2">
          <Input ref={fileRef} {...field('scan')} name="scan" type="file" accept="application/pdf" className="w-auto" onChange={(e) => set('scan', e.target.files?.[0] ?? null)} />
          {form.scan && (
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => {
                if (fileRef.current) fileRef.current.value = '';
                set('scan', null);
              }}
            >
              {EXTERNAL_COMPLETION_TEXT.scanRemove}
            </Button>
          )}
        </div>
        <p className="text-sm text-muted-foreground">{EXTERNAL_COMPLETION_TEXT.scanHint}</p>
        <FieldError id={`${idOf('scan')}-error`} text={errors.scan} />
      </div>
      <div className="flex flex-wrap items-center justify-end gap-2">
        <Button type="button" variant="outline" disabled={busy} onClick={onClose}>
          {EXTERNAL_COMPLETION_TEXT.cancel}
        </Button>
        <Button type="submit" disabled={busy} aria-busy={busy}>
          {EXTERNAL_COMPLETION_TEXT.submit}
        </Button>
      </div>
    </form>
  );
}

export interface ExternalCompletionEntryProps {
  kind: 'record' | 'signing';
  caseId: string;
  inspectionId: string;
  /** 記錄成功後，上層換進記錄並重新讀取頁面（案件進入結算中）。 */
  onRecorded: (record: ExternalCompletionRecord) => void;
}

/** 入口。能記錄時是次要按鈕，按下開確認視窗；線上證明簽署中時只有一句說明。 */
export function ExternalCompletionEntry({ kind, caseId, inspectionId, onRecorded }: ExternalCompletionEntryProps) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [today] = useState(() => todayInTaipei());
  if (kind === 'signing') return <p className="break-words text-sm text-muted-foreground">{EXTERNAL_COMPLETION_TEXT.signingBlocked}</p>;

  const onSubmit = async (data: FormData): Promise<boolean> => {
    setBusy(true);
    setFailure(null);
    const result = await recordExternalCompletion(caseId, inspectionId, data);
    setBusy(false);
    if (!result.ok) {
      setFailure(result.message);
      return false;
    }
    onRecorded(result.record);
    return true;
  };

  return (
    <div className="flex flex-col gap-2">
      <p className="break-words text-sm text-muted-foreground">{EXTERNAL_COMPLETION_TEXT.openHint}</p>
      <div>
        <Button size="sm" variant="outline" onClick={() => setOpen(true)}>
          {EXTERNAL_COMPLETION_TEXT.openButton}
        </Button>
      </div>
      <Dialog
        open={open}
        onOpenChange={(next) => {
          if (busy) return;
          setOpen(next);
          if (!next) setFailure(null);
        }}
      >
        <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>{EXTERNAL_COMPLETION_TEXT.dialogTitle}</DialogTitle>
            <DialogDescription className="sr-only">{EXTERNAL_COMPLETION_TEXT.dialogNotice}</DialogDescription>
          </DialogHeader>
          <ExternalCompletionFormBody today={today} busy={busy} failure={failure} onSubmit={onSubmit} onClose={() => setOpen(false)} />
        </DialogContent>
      </Dialog>
    </div>
  );
}

export interface ExternalCompletionRecordViewProps {
  caseId: string;
  inspectionId: string;
  /** 主辦組織讀到的全文。其他人是 null。 */
  record: ExternalCompletionRecord | null;
  summary: CertificateExternalCompletionSummary | null;
}

/** 記錄之後的顯示：完成日期；主辦組織另有備註、記錄時間與掃描檔下載。 */
export function ExternalCompletionRecordView({ caseId, inspectionId, record, summary }: ExternalCompletionRecordViewProps) {
  const completedOn = record?.completedOn ?? summary?.completedOn ?? null;
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <Badge variant="outline">{EXTERNAL_COMPLETION_TEXT.title}</Badge>
        {completedOn && (
          <span className="text-muted-foreground">
            {EXTERNAL_COMPLETION_TEXT.recordCompletedOn}：{completedOn}
          </span>
        )}
      </div>
      <p className="break-words text-sm text-muted-foreground">{record ? EXTERNAL_COMPLETION_TEXT.hostDetail : EXTERNAL_COMPLETION_TEXT.partyDetail}</p>
      {record && (
        <dl className="text-sm">
          <div className="flex gap-3 border-b px-1 py-2">
            <dt className="w-28 shrink-0 text-muted-foreground">{EXTERNAL_COMPLETION_TEXT.recordNote}</dt>
            <dd className="min-w-0 flex-1 whitespace-pre-wrap break-words">{record.note}</dd>
          </div>
          <div className="flex gap-3 border-b px-1 py-2">
            <dt className="w-28 shrink-0 text-muted-foreground">{EXTERNAL_COMPLETION_TEXT.recordRecordedAt}</dt>
            <dd className="min-w-0 flex-1">{formatTaipei(record.recordedAt)}</dd>
          </div>
          <div className="flex gap-3 border-b px-1 py-2">
            <dt className="w-28 shrink-0 text-muted-foreground">{EXTERNAL_COMPLETION_TEXT.recordScan}</dt>
            <dd className="min-w-0 flex-1 break-words">
              {record.hasScan ? (
                <a className="underline underline-offset-2" href={externalCompletionScanUrl(caseId, inspectionId)} download>
                  {record.scanName ? EXTERNAL_COMPLETION_TEXT.scanDownload(record.scanName) : EXTERNAL_COMPLETION_TEXT.scanDownloadFallback}
                </a>
              ) : (
                EXTERNAL_COMPLETION_TEXT.recordNoScan
              )}
            </dd>
          </div>
        </dl>
      )}
    </div>
  );
}
