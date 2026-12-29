'use client';

import { useCallback, useEffect, useId, useRef, useState, useTransition } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Alert, AlertDescription, AlertTitle } from '@/components/reui/ui/alert';
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/reui/ui/alert-dialog';
import { Button } from '@/components/reui/ui/button';
import { Field, FieldDescription, FieldError, FieldLabel } from '@/components/reui/ui/field';
import { Input } from '@/components/reui/ui/input';
import { errorProps } from '@/components/field-error';
import { errorId, fieldId } from '@/lib/repairs/form-state';
import { getSettlement, recordSettlement, settlementEvidenceUrl, type SettlementReadResult } from '@/components/settlement/settlement-api';
import { todayInTaipei } from '@/components/settlement/settlement-form';
import { AreaRow, TextRow } from '../repairs/RepairFields';
import { formatTaipei } from '@/lib/case-display';
import { SETTLEMENT_NOTE_MAX, UNSETTLED_REASON_MAX, UNSETTLED_REASON_PRIVACY_HINT, type SettlementRecord } from '@/lib/case-settlement/types';
import { SETTLEMENT_TEXT, settlementMethodLabel } from '@/lib/labels/case-settlement-labels';
import { shortUlid } from '@/lib/pg/ulid';
import CaseCancelPeriods from './CaseCancelPeriods';
import { cancelPeriodsTerminationDate } from './cancel-periods';
import { emptyCloseForm, firstCloseError, toCloseFormData, validateClose, type CloseForm } from './settlement-close';

// 新版案件詳情「結算」頁籤（#1043，規格 #1028 R2，API 在 #1038）。業者在系統外結算與返還押金，回這裡記一筆紀錄，案件就結案。
// 讀 GET /api/cases/[id]/settlement：meta.canClose 決定顯示結案表單，meta.canCancelPeriods 加 meta.terminationDate 決定顯示取消應收期別，meta.unsettledReasonRequired 決定顯示「未結原因」欄。
// 押金餘額不是 0 時未結原因必填（最多 200 字），欄位旁必須顯示 UNSETTLED_REASON_PRIVACY_HINT：原因寫進案件事件，之後刪不掉。
// 結案是重大操作：檢查通過後先開確認視窗，確認前不呼叫 API；結案後案件變成唯讀。
// 伺服器回 422 unsettled_reason_required（讀取之後押金餘額變了）時，補顯示未結原因欄並保留已填的內容。
// 平台只記錄，不經手款項。成功後重新讀取頁面：案件狀態與下一步會更新。

export type SettlementLoad = { status: 'loading' } | { status: 'unavailable' } | ({ status: 'ready' } & SettlementReadResult);

export interface CaseSettlementProps {
  caseId: string;
  caseState: string;
}

export interface CloseSubmit {
  busy: boolean;
  failure: string | null;
  subleases: { ids: string[]; total: number } | null;
  /** 伺服器要求未結原因，但讀取時沒要求（押金餘額在這段時間改變）。 */
  reasonRequiredByServer: boolean;
  /** 回 false 代表失敗。表單與輸入保留。 */
  onSubmit: (data: FormData) => Promise<boolean>;
}

function SectionHead({ title }: { title: string }) {
  return <h2 className="flex min-h-9 items-center text-sm font-medium">{title}</h2>;
}

/** 頁籤內容的畫面。不碰網路，讀到什麼就畫什麼，方便測試。 */
export function SettlementBody({ caseId, caseState, load, submit, today, notice }: CaseSettlementProps & { load: SettlementLoad; submit: CloseSubmit; today?: string; notice?: string | null }) {
  if (load.status === 'loading') {
    return (
      <p role="status" className="text-sm text-muted-foreground">
        {SETTLEMENT_TEXT.loading}
      </p>
    );
  }
  if (load.status === 'unavailable') {
    return (
      <section aria-label="結算">
        <SectionHead title="結算" />
        <p className="border-t py-3 text-sm font-medium">目前無法操作</p>
      </section>
    );
  }
  if (load.record) {
    return (
      <>
        {notice && (
          <p role="status" className="pb-2 text-sm">
            {notice}
          </p>
        )}
        <RecordView caseId={caseId} record={load.record} />
      </>
    );
  }
  // 提前終止的案件：結案前取消終止日之後的應收期別（#1043，R14）。取消的權限與結案分開判斷（#1196）：
  // canCancelPeriods 是 true 而且有終止日才顯示；到期的案件沒有終止日，這一區不出現。
  const cancelDate = cancelPeriodsTerminationDate(load);
  if (load.canClose) {
    return (
      <div className="flex flex-col gap-8">
        {cancelDate && <CaseCancelPeriods key={cancelDate} caseId={caseId} terminationDate={cancelDate} forOwner={load.cancelForOwner === true} />}
        <CloseForm submit={submit} reasonRequired={load.unsettledReasonRequired === true || submit.reasonRequiredByServer} today={today} />
      </div>
    );
  }
  if (cancelDate) {
    return <CaseCancelPeriods key={cancelDate} caseId={caseId} terminationDate={cancelDate} forOwner={load.cancelForOwner === true} />;
  }
  const reason = caseState === 'settling' ? SETTLEMENT_TEXT.noPermission : caseState === 'closed' ? SETTLEMENT_TEXT.closedWithoutRecord : SETTLEMENT_TEXT.notYetSettling;
  return (
    <section aria-label="結算">
      <SectionHead title="結算" />
      <p className="border-t py-3 text-sm text-muted-foreground">{reason}</p>
    </section>
  );
}

/** 結案後的唯讀顯示：結算日、備註、方式、記錄時間，有證明檔時附下載連結。 */
function RecordView({ caseId, record }: { caseId: string; record: SettlementRecord }) {
  const rows: { label: string; value: React.ReactNode }[] = [
    { label: SETTLEMENT_TEXT.recordSettledOn, value: record.settledOn },
    { label: SETTLEMENT_TEXT.recordMethod, value: settlementMethodLabel(record.method) },
    { label: SETTLEMENT_TEXT.recordNote, value: <span className="whitespace-pre-wrap break-words">{record.note}</span> },
    { label: SETTLEMENT_TEXT.recordRecordedAt, value: formatTaipei(record.recordedAt) },
    {
      label: SETTLEMENT_TEXT.recordEvidence,
      value: record.hasEvidence ? (
        <a href={settlementEvidenceUrl(caseId)} download className="underline underline-offset-2">
          {record.evidenceName ? SETTLEMENT_TEXT.evidenceDownload(record.evidenceName) : SETTLEMENT_TEXT.evidenceDownloadFallback}
        </a>
      ) : (
        SETTLEMENT_TEXT.recordNoEvidence
      ),
    },
  ];
  return (
    <section aria-label={SETTLEMENT_TEXT.recordTitle}>
      <SectionHead title={SETTLEMENT_TEXT.recordTitle} />
      <dl className="grid gap-x-6 gap-y-3 border-t py-3 text-sm sm:grid-cols-[8rem_1fr]">
        {rows.map((r) => (
          <div key={r.label} className="contents">
            <dt className="text-muted-foreground">{r.label}</dt>
            <dd>{r.value}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

/** 記錄表單。欄位錯誤在按下按鈕後才顯示。通過檢查後才開確認視窗。 */
function CloseForm({ submit, reasonRequired, today }: { submit: CloseSubmit; reasonRequired: boolean; today?: string }) {
  const scope = useId();
  const [todayValue] = useState(() => today ?? todayInTaipei());
  const [form, setForm] = useState<CloseForm>(() => emptyCloseForm(todayValue));
  const [submitted, setSubmitted] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const errors = submitted ? validateClose(form, todayValue, reasonRequired) : {};
  const set = <K extends keyof CloseForm>(name: K) => (value: CloseForm[K]) => setForm((f) => ({ ...f, [name]: value }));
  const noteLength = [...form.note.trim()].length;
  const reasonLength = [...form.unsettledReason.trim()].length;

  const onAsk = () => {
    setSubmitted(true);
    const first = firstCloseError(validateClose(form, todayValue, reasonRequired));
    if (first) {
      document.getElementById(fieldId(scope, first))?.focus();
      return;
    }
    setConfirmOpen(true);
  };
  const onSend = async () => {
    if (submit.busy) return;
    const ok = await submit.onSubmit(toCloseFormData(form, reasonRequired));
    // 失敗時視窗關閉、輸入保留，錯誤顯示在表單上方。成功後案件已結案，這個表單會被唯讀紀錄取代
    if (!ok) setConfirmOpen(false);
  };

  return (
    <section aria-label={SETTLEMENT_TEXT.formTitle}>
      <SectionHead title={SETTLEMENT_TEXT.formTitle} />
      <form
        noValidate
        className="flex max-w-xl flex-col gap-4 border-t py-3 text-sm"
        onSubmit={(e) => {
          e.preventDefault();
          onAsk();
        }}
      >
        <p className="break-words text-muted-foreground">{SETTLEMENT_TEXT.formNotice}</p>
        {submit.failure && (
          <Alert variant="destructive" role="alert">
            <AlertDescription className="break-words">{submit.failure}</AlertDescription>
          </Alert>
        )}
        {submit.subleases && (
          <Alert role="alert">
            <AlertTitle>{SETTLEMENT_TEXT.subleasesTitle}</AlertTitle>
            <AlertDescription>
              <p>{SETTLEMENT_TEXT.subleasesLead(submit.subleases.total)}</p>
              {submit.subleases.total > submit.subleases.ids.length && <p>{SETTLEMENT_TEXT.subleasesTruncated(submit.subleases.ids.length, submit.subleases.total)}</p>}
              <ul className="mt-1 list-disc pl-5">
                {submit.subleases.ids.map((id) => (
                  <li key={id}>
                    <Link href={`/cases/${id}`} className="underline underline-offset-2">
                      {SETTLEMENT_TEXT.subleaseLink(shortUlid(id) || id)}
                    </Link>
                  </li>
                ))}
              </ul>
            </AlertDescription>
          </Alert>
        )}
        <TextRow scope={scope} name="settledOn" label={SETTLEMENT_TEXT.settledOn} required type="date" hint={SETTLEMENT_TEXT.settledOnHint} value={form.settledOn} error={errors.settledOn} onChange={set('settledOn')} />
        <AreaRow
          scope={scope}
          name="note"
          label={SETTLEMENT_TEXT.note}
          required
          rows={4}
          hint={
            <>
              {SETTLEMENT_TEXT.noteHint}
              <span className="mt-1 block tabular-nums">{SETTLEMENT_TEXT.noteCounter(noteLength, SETTLEMENT_NOTE_MAX)}</span>
            </>
          }
          value={form.note}
          error={errors.note}
          onChange={set('note')}
        />
        {reasonRequired && (
          <AreaRow
            scope={scope}
            name="unsettledReason"
            label="未結原因"
            required
            rows={3}
            hint={
              <>
                押金餘額不是 0，請寫押金沒有結清的原因。仍然可以結案。{UNSETTLED_REASON_PRIVACY_HINT}
                <span className="mt-1 block tabular-nums">
                  {reasonLength}／{UNSETTLED_REASON_MAX} 字
                </span>
              </>
            }
            value={form.unsettledReason}
            error={errors.unsettledReason}
            onChange={set('unsettledReason')}
          />
        )}
        <Field data-invalid={errors.evidence ? true : undefined}>
          <FieldLabel htmlFor={fieldId(scope, 'evidence')}>{SETTLEMENT_TEXT.evidence}</FieldLabel>
          <div className="flex items-center gap-2">
            <Input
              ref={fileRef}
              id={fieldId(scope, 'evidence')}
              name="evidence"
              type="file"
              accept="application/pdf,image/jpeg,image/png"
              {...errorProps(!!errors.evidence, errorId(scope, 'evidence'))}
              onChange={(e) => set('evidence')(e.target.files?.[0] ?? null)}
            />
            {form.evidence && (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => {
                  if (fileRef.current) fileRef.current.value = '';
                  set('evidence')(null);
                }}
              >
                {SETTLEMENT_TEXT.evidenceRemove}
              </Button>
            )}
          </div>
          <FieldDescription>{SETTLEMENT_TEXT.evidenceHint}</FieldDescription>
          {errors.evidence && <FieldError id={errorId(scope, 'evidence')}>{errors.evidence}</FieldError>}
        </Field>
        <div>
          <Button type="submit" disabled={submit.busy} aria-busy={submit.busy}>
            {SETTLEMENT_TEXT.submit}
          </Button>
        </div>
      </form>
      <AlertDialog open={confirmOpen} onOpenChange={(next) => !submit.busy && setConfirmOpen(next)}>
        <AlertDialogContent size="sm">
          <AlertDialogHeader>
            <AlertDialogTitle>{SETTLEMENT_TEXT.confirmTitle}</AlertDialogTitle>
            <AlertDialogDescription className="break-words">
              {SETTLEMENT_TEXT.confirmBody}
              {reasonRequired && '未結原因會寫進案件紀錄，寫入後無法刪除。'}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={submit.busy}>{SETTLEMENT_TEXT.confirmCancel}</AlertDialogCancel>
            <AlertDialogAction
              disabled={submit.busy}
              aria-busy={submit.busy}
              onClick={(e) => {
                e.preventDefault();
                void onSend();
              }}
            >
              {submit.busy ? '記錄中…' : SETTLEMENT_TEXT.confirmOk}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  );
}

export default function CaseSettlement(props: CaseSettlementProps) {
  const { caseId } = props;
  const router = useRouter();
  const [load, setLoad] = useState<SettlementLoad>({ status: 'loading' });
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [subleases, setSubleases] = useState<{ ids: string[]; total: number } | null>(null);
  const [reasonRequiredByServer, setReasonRequiredByServer] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  // 連點時狀態還沒更新，用 ref 擋住第二次送出
  const sending = useRef(false);
  const [, startRefresh] = useTransition();

  const reload = useCallback(async () => {
    const result = await getSettlement(caseId);
    setLoad(result.ok ? { status: 'ready', ...result.data } : { status: 'unavailable' });
  }, [caseId]);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- 載入資料後設定狀態是這個元件的用途
    void reload();
  }, [reload]);

  const onSubmit = async (data: FormData): Promise<boolean> => {
    if (sending.current) return false;
    sending.current = true;
    setBusy(true);
    setFailure(null);
    setSubleases(null);
    const result = await recordSettlement(caseId, data);
    sending.current = false;
    setBusy(false);
    if (!result.ok) {
      setFailure(result.message);
      setSubleases(result.subleases ?? null);
      if (result.code === 'unsettled_reason_required') setReasonRequiredByServer(true);
      return false;
    }
    setNotice(SETTLEMENT_TEXT.recorded);
    await reload();
    startRefresh(() => router.refresh());
    return true;
  };

  return <SettlementBody {...props} load={load} submit={{ busy, failure, subleases, reasonRequiredByServer, onSubmit }} notice={notice} />;
}
