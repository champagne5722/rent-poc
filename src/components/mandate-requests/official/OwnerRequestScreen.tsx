'use client';

import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import BusyIcon from '@/components/auth/BusyIcon';
import { OfficialFrame, OfficialRows, TOUCH_TARGET, WRAP } from '@/components/public-confirm/OfficialScreens';
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger } from '@/components/reui/official/ui/alert-dialog';
import { Button } from '@/components/reui/official/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/reui/official/ui/card';
import { Checkbox } from '@/components/reui/official/ui/checkbox';
import { Empty, EmptyContent, EmptyDescription, EmptyHeader } from '@/components/reui/official/ui/empty';
import { Field, FieldLabel, FieldLegend, FieldSet, FieldTitle } from '@/components/reui/official/ui/field';
import { Skeleton } from '@/components/reui/official/ui/skeleton';
import { hasNoticeVersion } from '@/lib/labels/consent-notice-labels';
import { displayCodeText, DRAFT_NOTE, endedAtText, pickedCountText, practiceSummary, requestTitle, toRegistrationLabel, TRANSCRIPT_OUTCOME_TEXT, UNIT_PICK_NOTE, unitCountText, unitLineText, unitMetaText } from '@/lib/mandate-requests/owner-flow-texts';
import { failurePlacements } from '@/lib/mandate-requests/owner-flow-alerts';
import { canPickUnit, linkExpiredText, type UnitChoice } from '@/lib/mandate-requests/owner-steps';
import { backfillView, type NoticeAnswer, type PrincipalNoticeState } from '@/lib/mandate-requests/principal-notice';
import { canEndRequest, draftRows, licenseKindTitles, ownerCanWithdraw, ownerClosedByText, OWNER_END_CONFIRM_TEXT } from '@/lib/mandate-requests/view';
import { formatTaipeiDateTime } from '@/lib/ownership/format';
import type { OwnerMandateRequest, OwnerUnitOptions } from '@/lib/types';
import { useOwnerRequestFlow } from '../flow/useOwnerRequestFlow';
import { Notice, Section, StatusBadge, StepsList, submitterValue, useRefocusWhenIdle } from './bits';
import PrincipalNoticePanel, { BackfillNoticeText } from './PrincipalNoticePanel';
import { FLOW_TEXT, LINK_TEXT, REQUEST_LABELS, SECTION_TEXT } from './texts';
import TranscriptPanel from './TranscriptPanel';

// 屋主確認與送出申請，官方元件的版本（MIL-206、MIL-224、MIL-210、#1538）。屋主連結頁（/request/<碼>）登入並綁定之後顯示它。
// 內容、順序與文字和換畫面之前相同。狀態與動作在 flow/useOwnerRequestFlow.ts，與舊的後台申請詳情共用；這裡只畫畫面。
// 狀態一律用 API 回傳的 status，這裡不算日期。
// 結果提示：成功放在頁面上唯一的 role="status" 區塊，一直在頁面上，讀屏讀得到；動作完成、按鈕消失後，焦點移到頁面標題。
// 失敗的提示放在觸發它的按鈕旁邊（role="alert"，按鈕用 aria-describedby 關聯），再按一次時先清除。375 寬時離按鈕太遠的提示看不到。
// 按鈕因狀態改變而消失時（結束失敗後重讀，狀態已是 ended；送出謄本得到 409，表單跟著消失），提示不能跟著消失：
// 標題下方有一個一直在頁面上的 role="alert" 區塊，放這種提示（位置由 lib 的 failurePlacements 判斷）；送出謄本得到 409 時焦點移到頁面標題。下一次動作開始或成功時清除。
// 一個畫面至多一顆主要按鈕：「送出申請」是主要按鈕，其餘（同意並確認資料、送出謄本、告知的同意）是次要按鈕。
// 二次確認（收回、結束）用官方的 alert-dialog：取消與確認的文字照舊，確認中不關閉，做完（成功或失敗）才關閉，關閉後焦點回到原按鈕（原按鈕還在時）。
// 租賃單位與代填資料的確認用原生表單的送出（F14）。

export interface OwnerRequestScreenProps {
  request: OwnerMandateRequest;
  options?: OwnerUnitOptions | null;
  onChange: (request: OwnerMandateRequest) => void;
  canEnd?: boolean;
  canConsent?: boolean;
  initialNotice?: { state: PrincipalNoticeState | null; answer?: NoticeAnswer };
}

const SUBMIT_FORM_ID = 'owner-submit-form';
const SUBMIT_HINT_ID = 'owner-submit-blocked';
const SUBMIT_ERROR_ID = 'owner-submit-error';
const WITHDRAW_ERROR_ID = 'owner-withdraw-error';
const END_ERROR_ID = 'owner-end-error';
const CONFIRM_ERROR_ID = 'owner-confirm-error';

function UnitRow({ choice, checked, disabled, onChange }: { choice: UnitChoice; checked: boolean; disabled: boolean; onChange: (checked: boolean) => void }) {
  const titleId = `unit-title-${choice.unitId}`;
  const reasonId = `unit-reason-${choice.unitId}`;
  const body = (
    <div className={`${WRAP} flex flex-col gap-0.5`}>
      <span className="font-medium">{choice.name}</span>
      <span className="text-sm text-muted-foreground">
        {unitMetaText(choice.kindText, choice.address)}
      </span>
      {choice.displayCode && <span className="text-sm text-muted-foreground">{displayCodeText(choice.displayCode)}</span>}
    </div>
  );
  if (!canPickUnit(choice)) {
    // 不能選的單位仍列出。核取方塊停用，名稱是它的標籤，原因用 aria-describedby 關聯，讀得到也看得到
    return (
      <div className="flex flex-col gap-2 rounded-xl border p-3 opacity-90">
        <div className="flex items-start gap-3">
          <Checkbox name="unit" value={choice.unitId} checked={false} disabled aria-labelledby={titleId} aria-describedby={choice.reason ? reasonId : undefined} />
          <div id={titleId} className="min-w-0">
            {body}
          </div>
        </div>
        {choice.reason && (
          <p id={reasonId} className={`${WRAP} text-sm`}>
            {choice.reason}
          </p>
        )}
        {choice.needsAction && (
          <Button asChild variant="outline" size="lg" className={`${TOUCH_TARGET} w-full sm:w-auto`}>
            <Link href={`/registrations/${encodeURIComponent(choice.propertyId)}`} aria-label={toRegistrationLabel(choice.name)}>
              {FLOW_TEXT.toRegistration}
            </Link>
          </Button>
        )}
      </div>
    );
  }
  // 整列是標籤：整列都能按，名稱就是看得見的文字
  return (
    <FieldLabel htmlFor={`unit-${choice.unitId}`} className="min-h-11">
      <Field orientation="horizontal" className="items-start">
        <Checkbox id={`unit-${choice.unitId}`} name="unit" value={choice.unitId} aria-labelledby={titleId} checked={checked} disabled={disabled} onCheckedChange={(next) => onChange(next === true)} />
        <FieldTitle id={titleId} className="min-w-0 items-start">
          {body}
        </FieldTitle>
      </Field>
    </FieldLabel>
  );
}

/** 二次確認：確認中不關閉對話框；做完（成功或失敗）才關，焦點回到原按鈕（原按鈕還在時）。失敗的提示放在按鈕旁邊。 */
export function ConfirmAction({ label, title, body, confirmLabel, busy, error, errorId, onConfirm }: { label: string; title: string; body: string; confirmLabel: string; busy: boolean; error: string | null; errorId: string; onConfirm: () => Promise<void> }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="flex flex-col gap-2">
      {error && <Notice id={errorId} kind="error" live title={error} />}
      <div>
        <AlertDialog open={open} onOpenChange={(next) => (busy ? undefined : setOpen(next))}>
          <AlertDialogTrigger asChild>
            <Button type="button" variant="destructive" size="lg" className={`${TOUCH_TARGET} w-full sm:w-auto`} disabled={busy} aria-busy={busy || undefined} aria-describedby={error ? errorId : undefined}>
              {busy && <BusyIcon />}
              {label}
            </Button>
          </AlertDialogTrigger>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>{title}</AlertDialogTitle>
              <AlertDialogDescription>{body}</AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel size="lg" className={TOUCH_TARGET} disabled={busy}>
                {FLOW_TEXT.keepRequest}
              </AlertDialogCancel>
              <AlertDialogAction
                variant="destructive"
                size="lg"
                className={TOUCH_TARGET}
                disabled={busy}
                onClick={(event) => {
                  event.preventDefault();
                  void onConfirm().finally(() => setOpen(false));
                }}
              >
                {confirmLabel}
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      </div>
    </div>
  );
}

/** 標題下方一直在頁面上的結果區塊：頁面上唯一的 polite 區塊（status，放成功提示）與一個 alert 區塊（放按鈕已經不在的失敗提示）。 */
export function ResultRegions({ success, alert }: { success: string | null; alert: string | null }) {
  return (
    <>
      <div role="status" className="empty:hidden">{success && <Notice kind="success" title={success} />}</div>
      <div role="alert" className="empty:hidden">{alert && <Notice kind="error" title={alert} />}</div>
    </>
  );
}

export default function OwnerRequestScreen({ request, options = null, onChange, canEnd = true, canConsent = true, initialNotice }: OwnerRequestScreenProps) {
  const [success, setSuccess] = useState<string | null>(null);
  const [panelAlert, setPanelAlert] = useState<string | null>(null);
  const [titleFocus, setTitleFocus] = useState(0);
  const notify = {
    success: (text: string) => {
      setPanelAlert(null);
      setSuccess(text);
    },
    start: () => {
      setSuccess(null);
      setPanelAlert(null);
    },
  };
  const flow = useOwnerRequestFlow({ request, options, onChange, canConsent, initialNotice, notify });
  const { choices, optionsLoading, stepsView, screen, hasDraft, draftConfirmed, waitingForDraft, transcriptPropertyId, showTranscript, step, pickedUnits, togglePicked, confirming, confirmed, confirmError, submitting, submitError, submitState, withdrawing, withdrawError, ending, endError, noticeReload, setNoticePhase, refreshRequest, reloadAll } = flow;

  // 申請的狀態改變後（送出、收回、結束），原來的按鈕不在了：焦點移到頁面標題
  const titleRef = useRef<HTMLHeadingElement>(null);
  const submitRef = useRef<HTMLButtonElement>(null);
  const confirmRef = useRef<HTMLButtonElement>(null);
  useRefocusWhenIdle(submitting, submitRef);
  useRefocusWhenIdle(confirming !== null, confirmRef);
  // 謄本區塊交上來的「狀態已改變」：提示在標題下方，焦點移到頁面標題
  useEffect(() => {
    if (titleFocus > 0) titleRef.current?.focus();
  }, [titleFocus]);
  const lastStatus = useRef(request.status);
  useEffect(() => {
    if (lastStatus.current === request.status) return;
    lastStatus.current = request.status;
    titleRef.current?.focus();
  }, [request.status]);

  const kinds = licenseKindTitles(request.practice.verified_kinds).join('、') || '—';
  const header = (
    <CardHeader>
      <div className="flex flex-wrap items-center gap-2">
        <CardTitle className="text-base font-medium">
          <h1 ref={titleRef} tabIndex={-1} className="min-w-0 break-words">{requestTitle(request.practice.name, request.kind_label)}</h1>
        </CardTitle>
        <StatusBadge status={request.status} />
      </div>
      <CardDescription className={WRAP}>{practiceSummary(request.practice.tax_id, kinds)}</CardDescription>
    </CardHeader>
  );
  // 失敗的提示：按鈕還在時放按鈕旁邊，按鈕不在了放標題下方的區塊
  const inContent = screen !== 'fill' && screen !== 'expired';
  const placements = failurePlacements({
    withdrawError,
    withdrawVisible: inContent && ownerCanWithdraw(request),
    endError,
    endVisible: inContent && canEndRequest(request) && canEnd,
    panelAlert,
  });
  const live = <ResultRegions success={success} alert={placements.top} />;
  const detailLink =
    request.status !== 'pending_owner' ? (
      <Button asChild variant="outline" size="lg" className={`${TOUCH_TARGET} w-full sm:w-auto`}>
        <Link href={`/requests/${request.id}`}>{LINK_TEXT.detailLink}</Link>
      </Button>
    ) : null;

  if (screen === 'expired') {
    // 連結過期：申請不再往下走。屋主自己的物件與登錄申請都還在（MIL-224）
    const text = linkExpiredText(choices.length > 0);
    return (
      <OfficialFrame>
        <Card>
          {header}
          <CardContent className="flex flex-col gap-4">
            {live}
            <Notice kind="warning" title={text.title}>
              {text.description}
            </Notice>
            {detailLink}
          </CardContent>
        </Card>
      </OfficialFrame>
    );
  }

  if (screen !== 'fill') {
    const submittedUnits = choices.filter((o) => request.unit_ids.includes(o.unitId));
    const backfill = backfillView(request, canConsent);
    const rows = [
      { key: 'practice', label: REQUEST_LABELS.practice, value: request.practice.name },
      { key: 'tax', label: REQUEST_LABELS.taxId, value: request.practice.tax_id },
      { key: 'kinds', label: REQUEST_LABELS.kinds, value: kinds },
      { key: 'kind', label: REQUEST_LABELS.kind, value: request.kind_label },
      { key: 'submitted', label: REQUEST_LABELS.submitted, value: formatTaipeiDateTime(request.submitted_at) },
      ...(request.withdrawn_at ? [{ key: 'withdrawn', label: REQUEST_LABELS.withdrawn, value: formatTaipeiDateTime(request.withdrawn_at) }] : []),
      ...(request.accepted_at ? [{ key: 'accepted', label: REQUEST_LABELS.accepted, value: formatTaipeiDateTime(request.accepted_at) }] : []),
      ...(request.status === 'declined' && request.closed_at ? [{ key: 'declined', label: REQUEST_LABELS.declined, value: formatTaipeiDateTime(request.closed_at) }] : []),
      ...(request.status === 'ended' && request.closed_at ? [{ key: 'ended', label: REQUEST_LABELS.ended, value: endedAtText(formatTaipeiDateTime(request.closed_at), ownerClosedByText(request) ?? '') }] : []),
      ...(request.status === 'pending_practice' && request.deadline ? [{ key: 'deadline', label: REQUEST_LABELS.deadline, value: formatTaipeiDateTime(request.deadline) }] : []),
      {
        key: 'units',
        label: REQUEST_LABELS.units,
        value:
          submittedUnits.length > 0 ? (
            <ul className="flex flex-col gap-0.5">
              {submittedUnits.map((o) => (
                <li key={o.unitId}>{unitLineText(o.name, o.kindText)}</li>
              ))}
            </ul>
          ) : (
            unitCountText(request.unit_ids.length)
          ),
      },
    ];
    return (
      <OfficialFrame>
        <Card>
          {header}
          <CardContent className="flex flex-col gap-6">
            {live}
            {backfill === 'ask' && <PrincipalNoticePanel mode="backfill" requestId={request.id} requestStatus={request.status} canConsent={canConsent} initial={initialNotice} onRecorded={() => void refreshRequest()} onStart={notify.start} />}
            {(backfill === 'not_submitter' || backfill === 'viewer') && <BackfillNoticeText view={backfill} />}
            {stepsView && <StepsList view={stepsView} />}
            <Section id="owner-content" title={SECTION_TEXT.content}>
              <OfficialRows rows={rows} />
            </Section>
            {ownerCanWithdraw(request) && (
              <div className="flex flex-col gap-2">
                <p className={`${WRAP} text-sm text-muted-foreground`}>{FLOW_TEXT.withdrawHint}</p>
                <div>
                  <ConfirmAction label={FLOW_TEXT.withdraw} title={FLOW_TEXT.withdrawTitle} body={FLOW_TEXT.withdrawBody} confirmLabel={FLOW_TEXT.withdraw} busy={withdrawing} error={placements.withdrawBeside} errorId={WITHDRAW_ERROR_ID} onConfirm={flow.withdraw} />
                </div>
              </div>
            )}
            {canEndRequest(request) && canEnd && (
              <div>
                <ConfirmAction label={FLOW_TEXT.end} title={FLOW_TEXT.endTitle} body={OWNER_END_CONFIRM_TEXT} confirmLabel={FLOW_TEXT.end} busy={ending} error={placements.endBeside} errorId={END_ERROR_ID} onConfirm={flow.end} />
              </div>
            )}
            {detailLink}
          </CardContent>
        </Card>
      </OfficialFrame>
    );
  }

  const draft = request.draft;
  const notice = request.consent_notice;
  const noticeReady = hasNoticeVersion(notice?.version);

  return (
    <OfficialFrame>
      <Card>
        {header}
        <CardContent className="flex flex-col gap-6">
          {live}
          {stepsView && <StepsList view={stepsView} />}
          {hasDraft && draft && (
            <Section id="owner-draft" title={SECTION_TEXT.draft}>
              <OfficialRows rows={draftRows(draft)} />
              <p className={`${WRAP} text-sm`}>{DRAFT_NOTE}</p>
              {draftConfirmed ? (
                <Notice kind="success" title={FLOW_TEXT.draftConfirmed}>
                  {confirmed?.existing && <span className="block">{FLOW_TEXT.draftExisting}</span>}
                  {confirmed && TRANSCRIPT_OUTCOME_TEXT[confirmed.transcript] && <span className="block">{TRANSCRIPT_OUTCOME_TEXT[confirmed.transcript]}</span>}
                </Notice>
              ) : (
                <div className="flex flex-col gap-3">
                  {notice && (
                    <div className="flex flex-col gap-2">
                      <h3 className="text-base font-medium">{notice.title}</h3>
                      <p className={`${WRAP} whitespace-pre-line rounded-xl border p-4 text-base`}>{notice.text}</p>
                      <p className={`${WRAP} text-sm text-muted-foreground`}>{request.has_transcript ? FLOW_TEXT.hasTranscript : FLOW_TEXT.noTranscript}</p>
                    </div>
                  )}
                  {confirmError && <Notice id={CONFIRM_ERROR_ID} kind="error" live title={confirmError} />}
                  {/* 兩顆原生送出鈕各帶一個值（F14）；確認中停用並標 aria-busy，失敗後焦點回到第一顆 */}
                  <form
                    noValidate
                    className="flex flex-col gap-2 sm:flex-row"
                    onSubmit={(event) => {
                      event.preventDefault();
                      const consent = submitterValue(event);
                      if (consent !== 'agree' && consent !== 'decline') return;
                      void flow.confirmDraft(consent);
                    }}
                  >
                    <Button ref={confirmRef} type="submit" name="consent" value="agree" size="lg" variant="outline" className={`${TOUCH_TARGET} w-full sm:w-auto`} disabled={confirming !== null || !noticeReady} aria-busy={confirming === 'agree' || undefined} aria-describedby={confirmError ? CONFIRM_ERROR_ID : undefined}>
                      {confirming === 'agree' && <BusyIcon />}
                      {FLOW_TEXT.agreeDraft}
                    </Button>
                    <Button type="submit" name="consent" value="decline" size="lg" variant="outline" className={`${TOUCH_TARGET} w-full sm:w-auto`} disabled={confirming !== null || !noticeReady} aria-busy={confirming === 'decline' || undefined} aria-describedby={confirmError ? CONFIRM_ERROR_ID : undefined}>
                      {confirming === 'decline' && <BusyIcon />}
                      {FLOW_TEXT.declineDraft}
                    </Button>
                  </form>
                </div>
              )}
            </Section>
          )}
          {showTranscript && step && transcriptPropertyId && <TranscriptPanel propertyId={transcriptPropertyId} step={step} onChanged={() => void reloadAll()}
              onSuccess={notify.success}
              onAlert={(text) => {
                setSuccess(null);
                setPanelAlert(text);
                setTitleFocus((n) => n + 1);
              }}
              onStart={notify.start}
            />}
          <Section id="owner-units" title={SECTION_TEXT.units}>
            {choices.length === 0 ? (
              optionsLoading ? (
                <div role="progressbar" aria-busy="true" aria-label={FLOW_TEXT.unitsLoading} className="flex flex-col gap-2">
                  <Skeleton className="h-5 w-40" />
                  <Skeleton className="h-16 w-full" />
                </div>
              ) : (
                <Empty className="border p-6">
                  <EmptyHeader>
                    <EmptyDescription className={WRAP}>{waitingForDraft ? FLOW_TEXT.unitsWaitingDraft : FLOW_TEXT.unitsNone}</EmptyDescription>
                  </EmptyHeader>
                  {!waitingForDraft && (
                    <EmptyContent>
                      <Button asChild variant="outline" size="lg" className={`${TOUCH_TARGET} w-full sm:w-auto`}>
                        <Link href="/properties">{FLOW_TEXT.toProperties}</Link>
                      </Button>
                    </EmptyContent>
                  )}
                </Empty>
              )
            ) : (
              <form
                id={SUBMIT_FORM_ID}
                noValidate
                onSubmit={(event) => {
                  event.preventDefault();
                  if (!submitting && !submitState.disabled) void flow.submit();
                }}
              >
                <FieldSet className="m-0 min-w-0 gap-2 border-0 p-0">
                  <FieldLegend className="sr-only">{SECTION_TEXT.unitGroup}</FieldLegend>
                  {choices.map((choice) => (
                    <UnitRow key={choice.unitId} choice={choice} checked={pickedUnits.includes(choice.unitId)} disabled={submitting} onChange={(checked) => togglePicked(choice.unitId, checked)} />
                  ))}
                </FieldSet>
              </form>
            )}
            <p className={`${WRAP} text-sm`}>{UNIT_PICK_NOTE}</p>
          </Section>
          {submitState.showNotice && <PrincipalNoticePanel mode="submit" requestId={request.id} canConsent={canConsent} reloadKey={noticeReload} initial={initialNotice} onPhaseChange={setNoticePhase} onStart={notify.start} />}
          <div className="flex flex-col gap-3">
            {waitingForDraft && <Notice kind="warning" title={FLOW_TEXT.waitingDraftWarning} />}
            {submitError && <Notice id={SUBMIT_ERROR_ID} kind="error" live title={submitError} />}
            {submitState.hint && (
              <p id={SUBMIT_HINT_ID} className={`${WRAP} text-sm text-muted-foreground`}>
                {submitState.hint}
              </p>
            )}
            <p className="text-sm text-muted-foreground">{pickedCountText(pickedUnits.length)}</p>
            <div>
              <Button
                ref={submitRef}
                type="submit"
                form={SUBMIT_FORM_ID}
                size="lg"
                className={`${TOUCH_TARGET} w-full sm:w-auto`}
                disabled={submitState.disabled || submitting || choices.length === 0}
                aria-busy={submitting || undefined}
                aria-describedby={[submitState.hint ? SUBMIT_HINT_ID : null, submitError ? SUBMIT_ERROR_ID : null].filter(Boolean).join(' ') || undefined}
              >
                {submitting && <BusyIcon />}
                {FLOW_TEXT.submit}
              </Button>
            </div>
          </div>
        </CardContent>
      </Card>
    </OfficialFrame>
  );
}
