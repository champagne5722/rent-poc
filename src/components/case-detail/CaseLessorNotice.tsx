'use client';

import { useId, useState, type ReactNode } from 'react';
import { useRouter } from 'next/navigation';
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/reui/ui/alert-dialog';
import { Badge } from '@/components/reui/ui/badge';
import { Button } from '@/components/reui/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/reui/ui/dialog';
import { Input } from '@/components/reui/ui/input';
import { Label } from '@/components/reui/ui/label';
import { NativeSelect, NativeSelectOption } from '@/components/reui/ui/native-select';
import { Textarea } from '@/components/reui/ui/textarea';
import { ownerNoticeEvidenceUrl, postOwnerNoticeRecord, postOwnerNoticeResend } from '@/components/sublease-notice/sublease-notice-api';
import {
  emptyNoticeRecordForm,
  firstNoticeRecordError,
  hasNoticeRecordErrors,
  todayInTaipei,
  toNoticeRecordFormData,
  validateNoticeRecord,
  type NoticeRecordErrors,
  type NoticeRecordField,
  type NoticeRecordForm,
} from '@/components/sublease-notice/notice-record-form';
import { lessorNoticeItemWords } from '@/lib/case-detail/lessor-notice';
import type { CaseDetailLessorNotice } from '@/lib/case-detail/view';
import { NOTICE_METHOD_LABELS } from '@/lib/labels/lease-family-labels';
import { NOTICE_METHODS, NOTICE_RECORD_NOTE_MAX } from '@/lib/sublease-owner-notice/external-record-types';
import { SUBLEASE_OWNER_NOTICE_ANCHOR } from '@/lib/sublease-owner-notice/anchor';
import { cn } from '@/lib/utils';

// 轉租案件概況的「通知出租人」區（#1050，ADR-0112 決議 7、8，條例第 29 條第 3 項）。
// 顯示平台寄給出租人的書面通知的結果：未寄出、寄送中、已寄出、寄送失敗，與業者記錄的系統外書面通知。
// 區塊外框的 id 是待辦連結的錨點（SUBLEASE_OWNER_NOTICE_ANCHOR，#1086）。
// 重寄不可逆（信寄出後收不回），所以先開確認視窗，寫出收件人；記錄後不能修改或刪除，視窗內有這句說明。
// 兩個按鈕都是 outline：每個畫面的主要按鈕歸「下一步」區（#945），這一區不搶它。
// 失敗時視窗保持開啟並顯示固定文字，不顯示伺服器的原始訊息。文字寫「已記錄書面通知」，不寫「已送達」：平台只記錄業者說的事實。
// 寄送失敗的原因是整理過的固定句子（#1086），畫面不另外組字。

export const LESSOR_NOTICE_TEXT = {
  title: '通知出租人',
  completedOn: '轉租合約簽完日',
  dueOn: '通知期限',
  lastSentOn: '最近寄出',
  recipient: '收件人',
  overdue: '已過通知期限，仍未通知出租人。',
  sendingHelp: '已排入寄送，寄出後這裡會顯示結果。',
  failedHelp: (reason: string | null) => `寄送失敗${reason ? `：${reason}` : ''}。請重寄，或改以其他方式書面通知後記錄。`,
  resendFailedHelp: (reason: string | null) => `最近一次重寄失敗${reason ? `：${reason}` : ''}。出租人可能沒收到新的通知，請再重寄。`,
  noRecipient: '出租人的帳號沒有可寄的 email。請改以書面通知，再記錄通知。',
  recordedHelp: '這份轉租合約的通知提醒已停止。',
  historyTitle: '寄送紀錄',
  resendButton: '重寄轉租通知',
  resendTitle: '重寄轉租通知？',
  resendWarning: '平台會再寄一封通知給出租人，信中含次承租人的姓名與通訊地址，寄出後收不回。同一個案件 24 小時內最多重寄 3 次。',
  resendConfirm: '確認重寄',
  resendBusy: '重寄中…',
  resendDone: '已排入重寄，寄出後這裡會顯示結果。',
  recordButton: '記錄書面通知',
  recordTitle: '記錄系統外的書面通知',
  recordDescription: '在系統外以書面通知出租人之後，回這裡記錄。平台只記錄你填的事實，不判斷通知是否送達。',
  recordConfirmNote: '記錄後不能修改或刪除，一份轉租合約只能記錄一次。',
  recordSubmit: '記錄',
  recordBusy: '記錄中…',
  recordDone: '已記錄書面通知。',
  cancel: '取消',
  notifiedOn: '通知日期',
  notifiedOnHint: '不能晚於今天。',
  method: '通知方式',
  methodPlaceholder: '請選擇通知方式',
  note: '備註',
  noteOptional: '（選填）',
  noteHint: '例如掛號單號。不要填身分證字號與帳號。',
  evidence: '憑證',
  evidenceOptional: '（選填）',
  evidenceHint: '只收 PDF，10 MB 以內。',
  recordMethod: '通知方式',
  recordNote: '備註',
  recordEvidence: '憑證',
  recordRecordedOn: '記錄日期',
  recordNoNote: '沒有備註',
  recordNoEvidence: '沒有附憑證',
  deliveryLabel: { sent: '已寄出', sending: '寄送中', failed: '寄送失敗' } as const,
} as const;

const BADGE_VARIANT = { done: 'secondary', current: 'outline', todo: 'outline', error: 'destructive' } as const;

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex min-h-9 items-baseline gap-3 border-b px-1 py-1.5 text-sm">
      <dt className="w-28 shrink-0 text-muted-foreground">{label}</dt>
      <dd className="min-w-0 flex-1 break-words">{children}</dd>
    </div>
  );
}

/** 重寄確認視窗的內容：寫出收件人。 */
export function ResendConfirmSummary({ recipient }: { recipient: string }) {
  return (
    <p className="break-all text-sm">
      <span className="text-muted-foreground">{LESSOR_NOTICE_TEXT.recipient}</span>　{recipient}
    </p>
  );
}

function ResendButton({ caseId, recipient, onDone }: { caseId: string; recipient: string; onDone: (message: string) => void }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const close = () => {
    setOpen(false);
    setError(null);
  };
  const confirm = async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    const result = await postOwnerNoticeResend(caseId);
    setBusy(false);
    if (!result.ok) {
      setError(result.message);
      return;
    }
    close();
    onDone(LESSOR_NOTICE_TEXT.resendDone);
    router.refresh();
  };
  return (
    <>
      <Button size="sm" variant="outline" onClick={() => setOpen(true)}>
        {LESSOR_NOTICE_TEXT.resendButton}
      </Button>
      <AlertDialog
        open={open}
        onOpenChange={(next) => {
          if (busy) return;
          if (next) setOpen(true);
          else close();
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{LESSOR_NOTICE_TEXT.resendTitle}</AlertDialogTitle>
            <AlertDialogDescription>{LESSOR_NOTICE_TEXT.resendWarning}</AlertDialogDescription>
          </AlertDialogHeader>
          <ResendConfirmSummary recipient={recipient} />
          {error && (
            <p role="alert" className="break-words text-sm text-destructive">
              {error}
            </p>
          )}
          <AlertDialogFooter>
            <AlertDialogCancel disabled={busy}>{LESSOR_NOTICE_TEXT.cancel}</AlertDialogCancel>
            <AlertDialogAction
              disabled={busy}
              aria-busy={busy}
              onClick={(event) => {
                event.preventDefault();
                void confirm();
              }}
            >
              {busy ? LESSOR_NOTICE_TEXT.resendBusy : LESSOR_NOTICE_TEXT.resendConfirm}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}

const fieldId = (scope: string, field: NoticeRecordField) => `${scope}-${field}`;

/** 記錄書面通知的四個欄位。錯誤由呼叫端決定何時顯示（離開欄位或按下「記錄」之後）。 */
export function RecordNoticeFields({
  form,
  errors,
  today,
  onChange,
  scope = 'lessor-notice',
}: {
  form: NoticeRecordForm;
  errors: NoticeRecordErrors;
  today: string;
  onChange: <K extends keyof NoticeRecordForm>(field: K, value: NoticeRecordForm[K]) => void;
  scope?: string;
}) {
  const aria = (field: NoticeRecordField) => {
    const id = fieldId(scope, field);
    return errors[field] ? { 'aria-invalid': true as const, 'aria-describedby': `${id}-error ${id}-hint` } : { 'aria-describedby': `${id}-hint` };
  };
  const error = (field: NoticeRecordField) =>
    errors[field] ? (
      <p id={`${fieldId(scope, field)}-error`} role="alert" className="text-sm text-destructive">
        {errors[field]}
      </p>
    ) : null;
  const hint = (field: NoticeRecordField, body: string) => (
    <p id={`${fieldId(scope, field)}-hint`} className="text-xs text-muted-foreground">
      {body}
    </p>
  );
  return (
    <>
      <div className="flex flex-col gap-1.5">
        <Label htmlFor={fieldId(scope, 'notifiedOn')}>{LESSOR_NOTICE_TEXT.notifiedOn}</Label>
        <Input id={fieldId(scope, 'notifiedOn')} name="notifiedOn" type="date" max={today} value={form.notifiedOn} className="w-fit" {...aria('notifiedOn')} onChange={(e) => onChange('notifiedOn', e.target.value)} />
        {hint('notifiedOn', LESSOR_NOTICE_TEXT.notifiedOnHint)}
        {error('notifiedOn')}
      </div>
      <div className="flex flex-col gap-1.5">
        <Label htmlFor={fieldId(scope, 'method')}>{LESSOR_NOTICE_TEXT.method}</Label>
        <NativeSelect id={fieldId(scope, 'method')} name="method" value={form.method ?? ''} {...aria('method')} onChange={(e) => onChange('method', (e.target.value || null) as NoticeRecordForm['method'])}>
          <NativeSelectOption value="">{LESSOR_NOTICE_TEXT.methodPlaceholder}</NativeSelectOption>
          {NOTICE_METHODS.map((m) => (
            <NativeSelectOption key={m} value={m}>
              {NOTICE_METHOD_LABELS[m]}
            </NativeSelectOption>
          ))}
        </NativeSelect>
        <p id={`${fieldId(scope, 'method')}-hint`} className="sr-only">
          {LESSOR_NOTICE_TEXT.methodPlaceholder}
        </p>
        {error('method')}
      </div>
      <div className="flex flex-col gap-1.5">
        <Label htmlFor={fieldId(scope, 'note')}>
          {LESSOR_NOTICE_TEXT.note}
          <span className="font-normal text-muted-foreground">{LESSOR_NOTICE_TEXT.noteOptional}</span>
        </Label>
        <Textarea id={fieldId(scope, 'note')} name="note" rows={3} value={form.note} {...aria('note')} onChange={(e) => onChange('note', e.target.value)} />
        {hint('note', `${LESSOR_NOTICE_TEXT.noteHint}${[...form.note.trim()].length} / ${NOTICE_RECORD_NOTE_MAX}`)}
        {error('note')}
      </div>
      <div className="flex flex-col gap-1.5">
        <Label htmlFor={fieldId(scope, 'evidence')}>
          {LESSOR_NOTICE_TEXT.evidence}
          <span className="font-normal text-muted-foreground">{LESSOR_NOTICE_TEXT.evidenceOptional}</span>
        </Label>
        <Input id={fieldId(scope, 'evidence')} name="evidence" type="file" accept="application/pdf" {...aria('evidence')} onChange={(e) => onChange('evidence', e.target.files?.[0] ?? null)} />
        {hint('evidence', LESSOR_NOTICE_TEXT.evidenceHint)}
        {error('evidence')}
      </div>
    </>
  );
}

function RecordButton({ caseId, onDone }: { caseId: string; onDone: (message: string) => void }) {
  const router = useRouter();
  const scope = useId();
  const [open, setOpen] = useState(false);
  const [today, setToday] = useState('');
  const [form, setForm] = useState<NoticeRecordForm>(() => emptyNoticeRecordForm(''));
  const [submitted, setSubmitted] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);

  const errors = validateNoticeRecord(form, today);
  // 錯誤在按下「記錄」之後才顯示；有錯時焦點移到第一個錯誤欄位，不送出，不清空輸入
  const shown: NoticeRecordErrors = submitted ? errors : {};
  const reset = () => {
    setOpen(false);
    setFailure(null);
    setSubmitted(false);
  };
  const openDialog = () => {
    // 今天在開啟時取台北日期：預設通知日期與「不能晚於今天」都用它
    const now = todayInTaipei();
    setToday(now);
    setForm(emptyNoticeRecordForm(now));
    setOpen(true);
  };
  const submit = async () => {
    if (busy) return;
    setSubmitted(true);
    const found = validateNoticeRecord(form, today);
    if (hasNoticeRecordErrors(found)) {
      const first = firstNoticeRecordError(found);
      if (first) window.setTimeout(() => document.getElementById(fieldId(scope, first))?.focus(), 0);
      return;
    }
    setBusy(true);
    setFailure(null);
    const result = await postOwnerNoticeRecord(caseId, toNoticeRecordFormData(form));
    setBusy(false);
    if (!result.ok) {
      setFailure(result.message);
      return;
    }
    reset();
    onDone(LESSOR_NOTICE_TEXT.recordDone);
    router.refresh();
  };

  return (
    <>
      <Button size="sm" variant="outline" onClick={openDialog}>
        {LESSOR_NOTICE_TEXT.recordButton}
      </Button>
      <Dialog
        open={open}
        onOpenChange={(next) => {
          if (busy) return;
          if (next) setOpen(true);
          else reset();
        }}
      >
        <DialogContent showCloseButton={false}>
          <form
            noValidate
            className="flex flex-col gap-4"
            onSubmit={(e) => {
              e.preventDefault();
              void submit();
            }}
          >
            <DialogHeader>
              <DialogTitle>{LESSOR_NOTICE_TEXT.recordTitle}</DialogTitle>
              <DialogDescription>{LESSOR_NOTICE_TEXT.recordDescription}</DialogDescription>
            </DialogHeader>
            <RecordNoticeFields form={form} errors={shown} today={today} scope={scope} onChange={(field, value) => setForm((f) => ({ ...f, [field]: value }))} />
            <p className="text-xs text-muted-foreground">{LESSOR_NOTICE_TEXT.recordConfirmNote}</p>
            {failure && (
              <p role="alert" className="break-words text-sm text-destructive">
                {failure}
              </p>
            )}
            <DialogFooter>
              <Button type="button" variant="outline" disabled={busy} onClick={reset}>
                {LESSOR_NOTICE_TEXT.cancel}
              </Button>
              <Button type="submit" disabled={busy} aria-busy={busy}>
                {busy ? LESSOR_NOTICE_TEXT.recordBusy : LESSOR_NOTICE_TEXT.recordSubmit}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </>
  );
}

export default function CaseLessorNotice({ caseId, notice }: { caseId: string; notice: CaseDetailLessorNotice }) {
  const [feedback, setFeedback] = useState<string | null>(null);
  const words = lessorNoticeItemWords(notice);
  const { record } = notice;
  const noRecipient = notice.recipient === null && notice.kind !== 'recorded' && notice.kind !== 'sent';
  return (
    <section id={SUBLEASE_OWNER_NOTICE_ANCHOR} aria-label={LESSOR_NOTICE_TEXT.title} className="scroll-mt-20">
      <div className="flex min-h-9 items-center gap-2 text-sm">
        <h2 className="font-medium">{LESSOR_NOTICE_TEXT.title}</h2>
        <Badge variant={BADGE_VARIANT[words.tone]}>{words.statusLabel}</Badge>
        {(notice.canResend || notice.canRecord) && (
          <div className="ml-auto flex flex-wrap items-center gap-2">
            {notice.canResend && notice.recipient && <ResendButton caseId={caseId} recipient={notice.recipient} onDone={setFeedback} />}
            {notice.canRecord && <RecordButton caseId={caseId} onDone={setFeedback} />}
          </div>
        )}
      </div>
      <dl className="border-t">
        {notice.completedOn && <Row label={LESSOR_NOTICE_TEXT.completedOn}>{notice.completedOn}</Row>}
        {notice.dueOn && <Row label={LESSOR_NOTICE_TEXT.dueOn}>{notice.dueOn}</Row>}
        {notice.kind === 'sent' && notice.lastSentOn && <Row label={LESSOR_NOTICE_TEXT.lastSentOn}>{notice.lastSentOn}</Row>}
        {notice.recipient && notice.kind !== 'recorded' && <Row label={LESSOR_NOTICE_TEXT.recipient}>{notice.recipient}</Row>}
        {record && (
          <>
            <Row label={LESSOR_NOTICE_TEXT.notifiedOn}>{record.notifiedOn}</Row>
            <Row label={LESSOR_NOTICE_TEXT.recordMethod}>{record.methodLabel}</Row>
            <Row label={LESSOR_NOTICE_TEXT.recordNote}>{record.note ?? LESSOR_NOTICE_TEXT.recordNoNote}</Row>
            <Row label={LESSOR_NOTICE_TEXT.recordEvidence}>
              {record.hasEvidence ? (
                <a href={ownerNoticeEvidenceUrl(caseId)} download className="underline underline-offset-2">
                  {record.evidenceName ? `下載 ${record.evidenceName}` : '下載憑證'}
                </a>
              ) : (
                LESSOR_NOTICE_TEXT.recordNoEvidence
              )}
            </Row>
            <Row label={LESSOR_NOTICE_TEXT.recordRecordedOn}>{record.recordedOn}</Row>
          </>
        )}
      </dl>
      {notice.latestFailed && (
        <p role="alert" className="mt-2 break-words text-sm text-destructive">
          {notice.kind === 'failed' ? LESSOR_NOTICE_TEXT.failedHelp(notice.failureReason) : LESSOR_NOTICE_TEXT.resendFailedHelp(notice.failureReason)}
        </p>
      )}
      {notice.kind === 'sending' && <p className="mt-2 text-sm text-muted-foreground">{LESSOR_NOTICE_TEXT.sendingHelp}</p>}
      {notice.overdue && (
        <p role="alert" className="mt-2 text-sm font-medium">
          {LESSOR_NOTICE_TEXT.overdue}
        </p>
      )}
      {noRecipient && <p className="mt-2 text-sm text-muted-foreground">{LESSOR_NOTICE_TEXT.noRecipient}</p>}
      {notice.kind === 'recorded' && <p className="mt-2 text-sm text-muted-foreground">{LESSOR_NOTICE_TEXT.recordedHelp}</p>}
      {notice.history.length > 0 && (
        <div className="mt-3">
          <h3 className="min-h-9 py-1.5 text-sm font-medium">{LESSOR_NOTICE_TEXT.historyTitle}</h3>
          <ul className="border-t">
            {notice.history.map((h) => (
              <li key={h.id} className="flex min-h-9 flex-wrap items-baseline gap-x-3 border-b px-1 py-1.5 text-sm">
                <span className="w-28 shrink-0 text-muted-foreground">{h.originLabel}</span>
                <span className={cn(h.delivery === 'failed' && 'text-destructive')}>
                  {LESSOR_NOTICE_TEXT.deliveryLabel[h.delivery]}
                  {h.failureReason ? `：${h.failureReason}` : ''}
                </span>
                <span className="text-muted-foreground tabular-nums">{h.on}</span>
                <span className="break-all text-xs text-muted-foreground">{h.recipient}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
      <p role="status" className="mt-2 text-sm text-muted-foreground empty:hidden">
        {feedback}
      </p>
    </section>
  );
}
