'use client';

import { useEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import BusyIcon from '@/components/auth/BusyIcon';
import { TOUCH_TARGET, WRAP, OfficialRows } from '@/components/public-confirm/OfficialScreens';
import { Alert, AlertDescription, AlertTitle } from '@/components/reui/official/ui/alert';
import { StatusTag } from '@/components/reui/blocks/tasks/status-tag';
import { Button } from '@/components/reui/official/ui/button';
import { Checkbox } from '@/components/reui/official/ui/checkbox';
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from '@/components/reui/official/ui/field';
import { Input } from '@/components/reui/official/ui/input';
import { Skeleton } from '@/components/reui/official/ui/skeleton';
import { Textarea } from '@/components/reui/official/ui/textarea';
import { NOTICE_STALE_TEXT, hasNoticeVersion } from '@/lib/labels/consent-notice-labels';
import { objectButtonLabel, TRANSCRIPT_NOTE } from '@/lib/mandate-requests/owner-flow-texts';
import { formatFileSize, formatTaipeiDate, formatTaipeiDateTime } from '@/lib/ownership/format';
import {
  TRANSCRIPT_ACCEPT,
  TRANSCRIPT_FILE_RULE_TEXT,
  TRUST_FIELD_LABELS,
  TRUST_FIELD_MAX,
  TRUST_FIELDS,
  type TrustField,
} from '@/lib/ownership/forms';
import { AWAITING_REVIEW_MESSAGE, NOT_SUBMITTED_MESSAGE } from '@/lib/ownership/messages';
import { taipeiToday } from '@/lib/ownership/roster';
import {
  acquiredAtError,
  buildTranscriptBody,
  claimedOwnerError,
  postTranscript,
  sendConsent,
  transcriptFileError,
  trustFieldError,
  TRUST_FORM_NAMES,
  type TranscriptFieldName,
} from '@/lib/ownership/transcript-client';
import { consentAgreedText, latestSubmissionTitle, submissionFileText, trustCountText } from '@/lib/ownership/transcript-texts';
import { trustDescriptionItems } from '@/components/ownership/trust';
import { statusPresentation } from '@/lib/status-presentation';
import type { OwnerRequestStep, OwnershipSubmissionView, PropertyOwnership, RegistrationStep } from '@/lib/types';
import { REGISTRATION_STEP, useOwnerTranscript } from '../flow/useOwnerTranscript';
import { Notice, Section, submitterValue, useRefocusWhenIdle } from './bits';
import { SECTION_TEXT, TRANSCRIPT_TEXT } from './texts';

// 步驟 1 的謄本入口，官方元件的版本（MIL-224 決定 3、#1538）：出租權源文件的狀態、個資告知與謄本上傳。
// 個資告知、同意、上傳與核對結果是同一份規則，與物件頁的區塊（OwnershipPanel）共用 lib/ownership/transcript-client.ts。
// 規則：
// - 個資告知必須先同意，上傳表單才能用。沒有同意時，表單整個停用。
// - 文字全部來自 API 回傳的固定訊息，不讓登錄的一方分辨別的組織是否登錄過同一個建號。
// - 謄本原檔只在審核台顯示。這裡只列檔名與大小。
// - 表單用原生送出鈕；欄位離開時檢查、送出後檢查；失敗後焦點移到第一個有錯的欄位，伺服端的錯誤也一樣。
// - 動作失敗的提示放在觸發它的按鈕旁邊（role="alert"，按鈕用 aria-describedby 關聯），再按一次時先清除。成功的提示交給父層唯一的 status 區塊。
//   送出謄本成功後表單消失，焦點移到本區塊的標題，那裡已有核對中的說明。
// - 一個畫面至多一顆主要按鈕：這裡的按鈕都是次要按鈕。
// - 檔案用原生的檔案欄位，只用鍵盤就能選；類型與大小的提示和上限取自規則層。

export interface TranscriptPanelProps {
  propertyId: string;
  step: OwnerRequestStep;
  /** 送件成功或狀態改變後呼叫，父層重讀申請與選單。 */
  onChanged: () => void;
  /** 動作成功的提示。父層放在頁面上唯一的 status 區塊。 */
  onSuccess: (text: string) => void;
  /** 狀態已經改變、表單可能跟著消失的提示（送出謄本得到 409）。父層放在標題下方一直在頁面上的 alert 區塊，並把焦點移到頁面標題。其他失敗的提示在這個區塊自己的按鈕旁邊。 */
  onAlert: (text: string) => void;
  /** 動作開始時呼叫：父層清掉先前的成功與失敗提示。 */
  onStart: () => void;
}

type PanelCallbacks = Pick<TranscriptPanelProps, 'onSuccess' | 'onAlert' | 'onStart'>;

export default function TranscriptPanel({ propertyId, step, onChanged, onSuccess, onAlert, onStart }: TranscriptPanelProps) {
  const { ownership, failed, reload } = useOwnerTranscript(propertyId);
  const headingRef = useRef<HTMLHeadingElement>(null);
  return (
    <Section id="owner-transcript" title={SECTION_TEXT.transcript} headingRef={headingRef}>
      <p className={`${WRAP} text-sm`}>{TRANSCRIPT_NOTE}</p>
      {ownership ? (
        <OwnershipView
          ownership={ownership}
          registrationStep={REGISTRATION_STEP[step]}
          headingRef={headingRef}
          onSuccess={onSuccess}
          onAlert={onAlert}
          onStart={onStart}
          onChanged={() => {
            void reload();
            onChanged();
          }}
        />
      ) : failed ? (
        <Notice kind="error" live title={TRANSCRIPT_TEXT.loadFailed} />
      ) : (
        <div role="progressbar" aria-busy="true" aria-label={TRANSCRIPT_TEXT.loading} className="flex flex-col gap-2">
          <Skeleton className="h-5 w-40" />
          <Skeleton className="h-16 w-full" />
        </div>
      )}
    </Section>
  );
}

export function OwnershipView({ ownership: loaded, registrationStep, onChanged, onSuccess, onAlert, onStart, headingRef }: { ownership: PropertyOwnership; registrationStep: RegistrationStep | undefined; onChanged: () => void; headingRef?: RefObject<HTMLElement | null> } & PanelCallbacks) {
  // 同意告知後，API 回傳新的狀態，先顯示它。父頁重新載入、傳進新的 loaded 後，改用新的 loaded
  const [override, setOverride] = useState<{ source: PropertyOwnership; value: PropertyOwnership } | null>(null);
  const ownership = override && override.source === loaded ? override.value : loaded;
  const showForm = ownership.can_submit;
  const badge = registrationStep ? statusPresentation('registrationStep', registrationStep) : statusPresentation('propertyVerification', ownership.verification_status);

  return (
    <div className="flex flex-col gap-4">
      <StatusAlert ownership={ownership} />
      <div className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <h3 className="text-base font-medium">{TRANSCRIPT_TEXT.panelTitle}</h3>
          <StatusTag status={badge} />
        </div>
        <StatusBlock ownership={ownership} registration={registrationStep !== undefined} />
      </div>
      {showForm && !ownership.consent.agreed && <ConsentBlock ownership={ownership} onStart={onStart} onChange={(value) => setOverride({ source: loaded, value })} />}
      {showForm && <TranscriptForm ownership={ownership} onSubmitted={onChanged} onSuccess={onSuccess} onAlert={onAlert} onStart={onStart} headingRef={headingRef} />}
    </div>
  );
}

function StatusAlert({ ownership }: { ownership: PropertyOwnership }) {
  const { node_status: nodeStatus, messages } = ownership;
  if (nodeStatus === null || nodeStatus === 'lapsed') return null;
  if (nodeStatus === 'failed') {
    return (
      <Alert variant="destructive">
        <AlertTitle>{TRANSCRIPT_TEXT.failedTitle}</AlertTitle>
        <AlertDescription className={WRAP}>
          <ul className="list-disc pl-5">
            {messages.map((m) => (
              <li key={m}>{m}</li>
            ))}
          </ul>
          <p>{TRANSCRIPT_TEXT.failedHint}</p>
        </AlertDescription>
      </Alert>
    );
  }
  if (nodeStatus === 'verified') return <Notice kind="success" title={TRANSCRIPT_TEXT.verifiedTitle}>{ownership.verified_note ?? messages[0]}</Notice>;
  return <Notice kind="info" title={messages[0] ?? AWAITING_REVIEW_MESSAGE}>{TRANSCRIPT_TEXT.awaitingHint}</Notice>;
}

function StatusBlock({ ownership, registration }: { ownership: PropertyOwnership; registration: boolean }) {
  const { node_status: nodeStatus, submission } = ownership;
  if (nodeStatus === null || nodeStatus === 'lapsed') {
    return <p className={`${WRAP} text-sm text-muted-foreground`}>{!ownership.has_key ? (registration ? TRANSCRIPT_TEXT.noKeyRegistration : TRANSCRIPT_TEXT.noKey) : NOT_SUBMITTED_MESSAGE}</p>;
  }
  return submission ? <SubmissionSummary ownership={ownership} submission={submission} /> : null;
}

function SubmissionSummary({ ownership, submission }: { ownership: PropertyOwnership; submission: OwnershipSubmissionView }) {
  const checked = ownership.node_status === 'verified' || ownership.node_status === 'failed';
  const trustRows = trustDescriptionItems(submission.trust).map((item) => ({ key: item.key, label: item.label, value: item.children }));
  return (
    <div className="flex flex-col gap-2">
      <h4 className="text-sm font-medium">{latestSubmissionTitle(submission.seq)}</h4>
      <OfficialRows
        rows={[
          { key: 'owner', label: TRANSCRIPT_TEXT.summaryOwner, value: submission.claimed_owner_name },
          { key: 'acquired', label: TRANSCRIPT_TEXT.summaryAcquired, value: formatTaipeiDate(submission.acquired_at) },
          { key: 'file', label: TRANSCRIPT_TEXT.summaryFile, value: submissionFileText(submission.file_name, formatFileSize(submission.byte_size)) },
          { key: 'submitted', label: TRANSCRIPT_TEXT.summarySubmitted, value: formatTaipeiDateTime(submission.submitted_at) },
          ...trustRows,
          ...(checked
            ? [
                { key: 'checked', label: TRANSCRIPT_TEXT.summaryChecked, value: formatTaipeiDateTime(ownership.checked_at) },
                { key: 'holder', label: TRANSCRIPT_TEXT.summaryHolder, value: ownership.holder_masked ?? '—' },
              ]
            : []),
        ]}
      />
    </div>
  );
}

function ConsentBlock({ ownership, onChange, onStart }: { ownership: PropertyOwnership; onChange: (next: PropertyOwnership) => void; onStart: () => void }) {
  const [busy, setBusy] = useState<'agree' | 'object' | null>(null);
  const [objected, setObjected] = useState(false);
  const [stale, setStale] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const agreeRef = useRef<HTMLButtonElement>(null);
  const version = ownership.consent.version;
  useRefocusWhenIdle(busy !== null, agreeRef);

  const send = async (decision: 'agree' | 'object') => {
    onStart();
    setBusy(decision);
    setError(null);
    try {
      const outcome = await sendConsent(ownership.property_id, decision, version);
      if (!outcome) return;
      if (outcome.kind === 'stale') {
        // 告知版本過期（MIL-262）：換成新的告知，清掉先前的答案。重讀斷線時顯示斷線的固定文字
        setObjected(false);
        setStale(true);
        if (outcome.ownership) onChange(outcome.ownership);
        setError(outcome.error);
        return;
      }
      if (outcome.kind === 'failed') {
        setError(outcome.message);
        return;
      }
      setStale(false);
      setObjected(decision === 'object');
      onChange(outcome.ownership);
    } finally {
      setBusy(null);
    }
  };

  const disabled = busy !== null || !hasNoticeVersion(version);
  return (
    <div className="flex flex-col gap-3">
      <h3 className="text-base font-medium">{TRANSCRIPT_TEXT.consentTitle}</h3>
      <h4 className="text-sm font-medium">{ownership.consent.title}</h4>
      <p className={`${WRAP} whitespace-pre-line rounded-xl border p-4 text-base`}>{ownership.consent.text}</p>
      {stale && <Notice kind="warning" title={NOTICE_STALE_TEXT} />}
      {objected && <Notice kind="info" title={TRANSCRIPT_TEXT.objected} />}
      {error && <Notice id={CONSENT_ERROR_ID} kind="error" live title={error} />}
      <form
        noValidate
        className="flex flex-col gap-2 sm:flex-row"
        onSubmit={(event) => {
          event.preventDefault();
          const decision = submitterValue(event);
          if (decision === 'agree' || decision === 'object') void send(decision);
        }}
      >
        <Button ref={agreeRef} type="submit" name="decision" value="agree" variant="outline" size="lg" className={`${TOUCH_TARGET} w-full sm:w-auto`} disabled={disabled} aria-busy={busy === 'agree' || undefined} aria-describedby={error ? CONSENT_ERROR_ID : undefined}>
          {busy === 'agree' && <BusyIcon />}
          {TRANSCRIPT_TEXT.agree}
        </Button>
        <Button type="submit" name="decision" value="object" variant="outline" size="lg" className={`${TOUCH_TARGET} w-full sm:w-auto`} disabled={disabled} aria-label={objectButtonLabel(TRANSCRIPT_TEXT.object, ownership.consent.title)} aria-busy={busy === 'object' || undefined} aria-describedby={error ? CONSENT_ERROR_ID : undefined}>
          {busy === 'object' && <BusyIcon />}
          {TRANSCRIPT_TEXT.object}
        </Button>
      </form>
    </div>
  );
}

const CONSENT_ERROR_ID = 'transcript-consent-error';
const SUBMIT_ERROR_ID = 'transcript-submit-error';

// ---------------------------------------------------------------------------
// 謄本表單

type Errors = Partial<Record<TranscriptFieldName, string>>;
type TrustValues = Record<TrustField, string>;
const EMPTY_TRUST: TrustValues = { registeredOwner: '', relatedParties: '', registrationStatus: '', leaseClause: '' };
const FIELD_ORDER: TranscriptFieldName[] = ['file', 'claimedOwner', 'acquiredAt', ...TRUST_FIELDS.map((f) => TRUST_FORM_NAMES[f])];
const idOf = (name: string) => `transcript-${name}`;
const AUTO_COMPLETE: Partial<Record<TranscriptFieldName, string>> = { claimedOwner: 'name' };

/** 一個欄位：標籤一直看得到；提示與錯誤用 aria-describedby 關聯；必填用 aria-required。 */
function Labeled({ name, label, hint, error, children }: { name: TranscriptFieldName; label: string; hint?: string; error?: string; children: (props: Record<string, unknown>) => ReactNode }) {
  const describedBy = [error ? `${idOf(name)}-error` : null, hint ? `${idOf(name)}-hint` : null].filter(Boolean).join(' ') || undefined;
  return (
    <Field data-invalid={error ? true : undefined}>
      <FieldLabel htmlFor={idOf(name)}>{label}</FieldLabel>
      {children({ id: idOf(name), name, 'aria-required': true, 'aria-invalid': error ? true : undefined, 'aria-describedby': describedBy, autoComplete: AUTO_COMPLETE[name] ?? 'off' })}
      {hint && (
        <FieldDescription id={`${idOf(name)}-hint`} className={WRAP}>
          {hint}
        </FieldDescription>
      )}
      {error && (
        <FieldError id={`${idOf(name)}-error`} className={WRAP}>
          {error}
        </FieldError>
      )}
    </Field>
  );
}

/**
 * 信託登記的四項資料。長度提示和舊的物件頁區塊相同：
 * 出租權限條款保留 maxLength 並顯示字數計數；其他三項不設 maxLength，超過上限時顯示「…不得超過 N 字」並擋下送出（文字與上限取自規則層的 trustFieldError）。
 */
export function TrustFields({ trust, errors, onChange, onBlur }: { trust: TrustValues; errors: Errors; onChange: (field: TrustField, value: string) => void; onBlur: (field: TrustField) => void }) {
  return (
    <>
      <p className={`${WRAP} text-sm text-muted-foreground`}>{TRANSCRIPT_TEXT.trustIntro}</p>
      {TRUST_FIELDS.map((field) => {
        const name = TRUST_FORM_NAMES[field];
        return (
          <Labeled key={field} name={name} label={TRUST_FIELD_LABELS[field]} hint={field === 'leaseClause' ? trustCountText(trust[field].length, TRUST_FIELD_MAX) : undefined} error={errors[name]}>
            {(props) =>
              field === 'leaseClause' ? (
                <Textarea {...props} rows={3} maxLength={TRUST_FIELD_MAX} value={trust[field]} className="min-h-16" onChange={(event) => onChange(field, event.target.value)} onBlur={() => onBlur(field)} />
              ) : (
                <Input {...props} type="text" value={trust[field]} className={TOUCH_TARGET} onChange={(event) => onChange(field, event.target.value)} onBlur={() => onBlur(field)} />
              )
            }
          </Labeled>
        );
      })}
    </>
  );
}

function TranscriptForm({ ownership, onSubmitted, onSuccess, onAlert, onStart, headingRef }: { ownership: PropertyOwnership; onSubmitted: () => void; headingRef?: RefObject<HTMLElement | null> } & PanelCallbacks) {
  const agreed = ownership.consent.agreed;
  const resubmitting = ownership.node_status === 'failed';
  const [formKey, setFormKey] = useState(0);
  const [today] = useState(() => taipeiToday(new Date()));
  const [file, setFile] = useState<File | null>(null);
  const [claimedOwner, setClaimedOwner] = useState(resubmitting ? (ownership.submission?.claimed_owner_name ?? '') : '');
  const [acquiredAt, setAcquiredAt] = useState('');
  const [hasTrust, setHasTrust] = useState(false);
  const [trust, setTrust] = useState<TrustValues>(EMPTY_TRUST);
  const [errors, setErrors] = useState<Errors>({});
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [focusRequest, setFocusRequest] = useState<{ name: TranscriptFieldName | 'submit'; n: number } | null>(null);
  const submitRef = useRef<HTMLButtonElement>(null);

  // 等畫面換上錯誤之後，把焦點移到第一個有錯的欄位（前端指引 F9）
  useEffect(() => {
    if (!focusRequest) return;
    if (focusRequest.name === 'submit') submitRef.current?.focus();
    else document.getElementById(idOf(focusRequest.name))?.focus();
  }, [focusRequest]);

  const check = (name: TranscriptFieldName, values: { file: File | null; claimedOwner: string; acquiredAt: string; trust: TrustValues }): string | null => {
    if (name === 'file') return transcriptFileError(values.file);
    if (name === 'claimedOwner') return claimedOwnerError(values.claimedOwner);
    if (name === 'acquiredAt') return acquiredAtError(values.acquiredAt, today);
    const field = TRUST_FIELDS.find((f) => TRUST_FORM_NAMES[f] === name);
    return field ? trustFieldError(field, values.trust[field]) : null;
  };
  const current = { file, claimedOwner, acquiredAt, trust };
  const blurCheck = (name: TranscriptFieldName, values = current) => setErrors((previous) => ({ ...previous, [name]: check(name, values) ?? undefined }));
  /** 輸入中只清除已出現的錯誤（F8）。 */
  const clearError = (name: TranscriptFieldName) => setErrors((previous) => (previous[name] ? { ...previous, [name]: undefined } : previous));

  const submit = async () => {
    setSubmitError(null);
    const names = FIELD_ORDER.filter((name) => name === 'file' || name === 'claimedOwner' || name === 'acquiredAt' || hasTrust);
    const found: Errors = {};
    for (const name of names) {
      const message = check(name, current);
      if (message) found[name] = message;
    }
    setErrors(found);
    const first = names.find((name) => found[name]);
    if (first) {
      setFocusRequest((previous) => ({ name: first, n: (previous?.n ?? 0) + 1 }));
      return;
    }
    const body = buildTranscriptBody({ file: file as File, claimedOwner, acquiredAt, hasTrust, trust });
    onStart();
    setSubmitting(true);
    try {
      const outcome = await postTranscript(ownership.property_id, body);
      if (outcome.kind === 'ok') {
        onSuccess(outcome.message);
        setFile(null);
        setClaimedOwner('');
        setAcquiredAt('');
        setHasTrust(false);
        setTrust(EMPTY_TRUST);
        setErrors({});
        setFormKey((key) => key + 1);
        onSubmitted();
        // 表單接著消失：焦點移到謄本區塊的標題，那裡已有核對中的說明
        headingRef?.current?.focus();
        return;
      }
      if (outcome.kind === 'field_errors') {
        setErrors(outcome.errors);
        const firstServer = FIELD_ORDER.find((name) => outcome.errors[name]);
        if (firstServer) setFocusRequest((previous) => ({ name: firstServer, n: (previous?.n ?? 0) + 1 }));
        return;
      }
      if (outcome.kind === 'changed') {
        // 狀態已經變了（例如別的視窗已送出）：重讀之後表單可能跟著消失，提示放在父層標題下方，焦點移到頁面標題
        onAlert(outcome.message);
        onSubmitted();
        return;
      }
      setSubmitError(outcome.message);
      setFocusRequest((previous) => ({ name: 'submit', n: (previous?.n ?? 0) + 1 }));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="flex flex-col gap-3">
      <h3 className="text-base font-medium">{resubmitting ? TRANSCRIPT_TEXT.resubmitTitle : TRANSCRIPT_TEXT.uploadTitle}</h3>
      <p className="text-sm text-muted-foreground">{agreed ? consentAgreedText(ownership.consent.title) : TRANSCRIPT_TEXT.consentNeeded}</p>
      <form
        key={formKey}
        noValidate
        aria-busy={submitting || undefined}
        onSubmit={(event) => {
          event.preventDefault();
          if (!submitting) void submit();
        }}
      >
        <fieldset disabled={!agreed || submitting} className="m-0 min-w-0 border-0 p-0">
          <FieldGroup>
            <Labeled name="file" label={TRANSCRIPT_TEXT.fileLabel} hint={`${TRANSCRIPT_TEXT.fileHintPrefix}${TRANSCRIPT_FILE_RULE_TEXT}。`} error={errors.file}>
              {(props) => (
                <Input
                  {...props}
                  type="file"
                  accept={TRANSCRIPT_ACCEPT}
                  className={`${TOUCH_TARGET} py-2.5`}
                  onChange={(event) => {
                    const next = event.target.files?.[0] ?? null;
                    setFile(next);
                    blurCheck('file', { ...current, file: next });
                  }}
                />
              )}
            </Labeled>
            <Labeled name="claimedOwner" label={TRANSCRIPT_TEXT.claimedOwnerLabel} hint={TRANSCRIPT_TEXT.claimedOwnerHint} error={errors.claimedOwner}>
              {(props) => (
                <Input
                  {...props}
                  type="text"
                  value={claimedOwner}
                  className={TOUCH_TARGET}
                  onChange={(event) => {
                    setClaimedOwner(event.target.value);
                    clearError('claimedOwner');
                  }}
                  onBlur={() => blurCheck('claimedOwner')}
                />
              )}
            </Labeled>
            <Labeled name="acquiredAt" label={TRANSCRIPT_TEXT.acquiredAtLabel} error={errors.acquiredAt}>
              {(props) => (
                <Input
                  {...props}
                  type="date"
                  max={today}
                  value={acquiredAt}
                  className={TOUCH_TARGET}
                  onChange={(event) => {
                    setAcquiredAt(event.target.value);
                    clearError('acquiredAt');
                  }}
                  onBlur={() => blurCheck('acquiredAt')}
                />
              )}
            </Labeled>
            <FieldLabel htmlFor={idOf('hasTrust')} className="min-h-11">
              <Field orientation="horizontal" className="items-start">
                {/* 核取方塊是 <button role="checkbox">，axe 的 button-name 認不得外層 <label> 給的名稱：用 aria-labelledby 指到文字 */}
                <Checkbox id={idOf('hasTrust')} name="hasTrust" aria-labelledby={`${idOf('hasTrust')}-label`} checked={hasTrust} onCheckedChange={(next) => setHasTrust(next === true)} />
                <span id={`${idOf('hasTrust')}-label`} className={`${WRAP} text-sm font-medium`}>
                  {TRANSCRIPT_TEXT.hasTrustLabel}
                </span>
              </Field>
            </FieldLabel>
            {hasTrust && (
              <TrustFields
                trust={trust}
                errors={errors}
                onChange={(field, value) => {
                  setTrust((p) => ({ ...p, [field]: value }));
                  clearError(TRUST_FORM_NAMES[field]);
                }}
                onBlur={(field) => blurCheck(TRUST_FORM_NAMES[field])}
              />
            )}
            {submitError && <Notice id={SUBMIT_ERROR_ID} kind="error" live title={submitError} />}
            <div>
              <Button ref={submitRef} type="submit" variant="outline" size="lg" className={`${TOUCH_TARGET} w-full sm:w-auto`} aria-busy={submitting || undefined} aria-describedby={submitError ? SUBMIT_ERROR_ID : undefined}>
                {submitting && <BusyIcon />}
                {resubmitting ? TRANSCRIPT_TEXT.resubmit : TRANSCRIPT_TEXT.submit}
              </Button>
            </div>
          </FieldGroup>
        </fieldset>
      </form>
    </div>
  );
}
