'use client';

import { useEffect, useRef, type RefObject } from 'react';
import { CircleAlertIcon, TriangleAlertIcon } from 'lucide-react';
import BusyIcon from '@/components/auth/BusyIcon';
import {
  focusOnMount,
  OfficialDoneScreen,
  OfficialFailedScreen,
  OfficialFrame,
  OfficialInvalidScreen,
  OfficialLoadingScreen,
  OfficialRows,
  OfficialTitle,
  TOUCH_TARGET,
  WRAP,
} from '@/components/public-confirm/OfficialScreens';
import { Alert, AlertTitle } from '@/components/reui/official/ui/alert';
import { Button } from '@/components/reui/official/ui/button';
import { Card, CardContent, CardDescription, CardHeader } from '@/components/reui/official/ui/card';
import { Checkbox } from '@/components/reui/official/ui/checkbox';
import { Field, FieldLabel, FieldTitle } from '@/components/reui/official/ui/field';
import type { StandardNotice, ProxyConfirmView } from './api';
import ProxyContactFields from './ProxyContactFields';
import type { ContactState, ReadyState, ScreenHandlers, ScreenState } from './screen-types';
import {
  BACK_LABEL,
  CONFIRM_BUTTON_LABEL,
  CONFIRM_GATE_HINT,
  CONSENT_INTRO,
  CONTACT_PAGE_TITLE,
  CONTACT_SECTION_TITLE,
  CONTACT_NOTICE_TITLE,
  CONTACT_SUBMIT_GATE_HINT,
  CONTACT_SUBMIT_LABEL,
  contactIntro,
  contactPageIntro,
  DECLINE_BUTTON_LABEL,
  DECLINE_STEP_BODY,
  DECLINE_STEP_TITLE,
  DONE_TITLES,
  introText,
  NOTICE_INTRO,
  NOTICE_TITLE,
  PAGE_TITLE,
  SECTION_TITLES,
  SUBMIT_DECLINE_LABEL,
  SUMMARY_LABELS,
  UPDATED_MESSAGE,
} from './texts';

// 代辦申請的公開確認頁畫面，官方元件的版本（MIL-258 畫面段乙，ADR-0033；#1537，ADR-0121 決議 3）。屋主用手機打開業者交給他的連結，讀告知，確認或否認。
// 這個檔案只畫畫面，不呼叫 API，也不持有狀態。狀態與請求在 ProxyConfirmPage.tsx，型別在 screen-types.ts。
// 外殼與載入、無效、失敗、送出後的畫面和紙本簽署的確認頁共用，在 src/components/public-confirm/OfficialScreens.tsx。
// 畫面只有六種：載入、可確認、否認的第二步、無效、送出後、載入失敗，另有補填頁。
// 三份告知與確認文字都完整顯示，不省略、不摺疊、不改寫：屋主讀到的文字就是同意紀錄記的文字。既有告知的換行照 API 的文字（whitespace-pre-line）。
// 手機優先：單欄，點擊目標至少 44 px（按鈕 min-h-11，同意句整列是標籤）。錯誤訊息用 aria-describedby 關聯；換步驟時焦點移到新標題；送出失敗後焦點回到送出鈕。
// 不顯示：物件是否在平台、核對的狀態、別人的申請、連結的期限、謄本。這些資料 API 本來就不回。
// 用詞：用「確認」，不用「電子簽署」，不宣稱確認有電子簽章的效力。

const GATE_HINT_ID = 'proxy-confirm-gate-hint';
const CONTACT_GATE_HINT_ID = 'proxy-contact-gate-hint';
const CONSENT_ID = 'proxy-confirm-consent';
// 核取方塊是 <button role="checkbox">，axe 的 button-name 認不得外層 <label> 給的名稱：用 aria-labelledby 指到句子
const CONSENT_TITLE_ID = 'proxy-confirm-consent-title';
const ERROR_ID = 'proxy-confirm-error';

/** 告知與確認文字的面板：16 px 字級，年長的屋主也讀得到。 */
const PANEL = `${WRAP} flex flex-col gap-2 rounded-xl border p-4 text-base`;

/** 送出失敗（連結仍有效，能再按一次）後，焦點回到送出鈕：送出中按鈕停用，焦點會掉到頁面最上面。鍵盤使用者可以直接再送一次。 */
function useFocusAfterError(ref: RefObject<HTMLButtonElement | null>, error: unknown) {
  useEffect(() => {
    if (error) ref.current?.focus();
  }, [ref, error]);
}

function Summary({ view }: { view: ProxyConfirmView }) {
  const address = view.property.address.trim();
  const building = view.property.building_text?.trim() ?? '';
  return (
    <section aria-labelledby="proxy-confirm-summary-title" className="flex flex-col gap-3">
      <h2 id="proxy-confirm-summary-title" className="text-base font-medium">
        {SECTION_TITLES.summary}
      </h2>
      <OfficialRows
        rows={[
          { key: 'practice', label: SUMMARY_LABELS.practice, value: view.practice.name },
          { key: 'taxId', label: SUMMARY_LABELS.taxId, value: view.practice.tax_id },
          { key: 'owner', label: SUMMARY_LABELS.owner, value: view.owner_name },
          ...(address === '' ? [] : [{ key: 'address', label: SUMMARY_LABELS.address, value: address }]),
          ...(building === '' ? [] : [{ key: 'building', label: SUMMARY_LABELS.building, value: building }]),
        ]}
      />
    </section>
  );
}

/** 既有告知的現行版本。全文原樣顯示，換行照 API 回的文字。 */
function StandardNoticeBlock({ notice }: { notice: StandardNotice }) {
  return (
    <div className={PANEL}>
      <h3 className="text-base font-medium">{notice.title}</h3>
      <p className="m-0 min-w-0 break-words whitespace-pre-line">{notice.text}</p>
    </div>
  );
}

function Notices({ view }: { view: ProxyConfirmView }) {
  return (
    <section aria-labelledby="proxy-confirm-notices-title" className="flex flex-col gap-3">
      <h2 id="proxy-confirm-notices-title" className="text-base font-medium">
        {SECTION_TITLES.notices}
      </h2>
      <p className={WRAP}>{NOTICE_INTRO}</p>
      <div className={PANEL}>
        <h3 className="text-base font-medium">{NOTICE_TITLE}</h3>
        {view.notice.paragraphs.map((paragraph, index) => (
          <p key={index} className={WRAP}>
            {paragraph}
          </p>
        ))}
      </div>
      <StandardNoticeBlock notice={view.transcript_notice} />
      <StandardNoticeBlock notice={view.principal_notice} />
    </section>
  );
}

function Statement({ view }: { view: ProxyConfirmView }) {
  return (
    <section aria-labelledby="proxy-confirm-statement-title" className="flex flex-col gap-3">
      <h2 id="proxy-confirm-statement-title" className="text-base font-medium">
        {SECTION_TITLES.statement}
      </h2>
      <div className={`${PANEL} border-foreground/30 bg-muted`}>
        {view.statement.sentences.map((sentence, index) => (
          <p key={index} className={WRAP}>
            {sentence}
          </p>
        ))}
      </div>
    </section>
  );
}

/** 獨立的同意句：整列都是標籤，點文字也能勾選，點擊區至少 44 px 高。 */
function ConsentRow({ sentence, checked, disabled, onChange }: { sentence: string; checked: boolean; disabled: boolean; onChange: (checked: boolean) => void }) {
  return (
    <FieldLabel htmlFor={CONSENT_ID} className="min-h-11">
      <Field orientation="horizontal" className="items-start">
        <Checkbox id={CONSENT_ID} name="consent" aria-labelledby={CONSENT_TITLE_ID} checked={checked} disabled={disabled} onCheckedChange={(next) => onChange(next === true)} />
        <FieldTitle id={CONSENT_TITLE_ID} className={`${WRAP} text-base`}>
          {sentence}
        </FieldTitle>
      </Field>
    </FieldLabel>
  );
}

function ErrorAlert({ message }: { message: string }) {
  return (
    <Alert variant="destructive" id={ERROR_ID}>
      <CircleAlertIcon aria-hidden />
      <AlertTitle className={WRAP}>{message}</AlertTitle>
    </Alert>
  );
}

function SubmitLabel({ busy, children }: { busy: boolean; children: string }) {
  return (
    <>
      {busy && <BusyIcon />}
      {children}
    </>
  );
}

function ChoicePanel({ state, handlers }: { state: ReadyState; handlers: ScreenHandlers }) {
  const { view, consented, submitting, error } = state;
  const confirmRef = useRef<HTMLButtonElement>(null);
  useFocusAfterError(confirmRef, error);
  return (
    <div className="flex flex-col gap-4">
      <h2 className="text-base font-medium">{SECTION_TITLES.consent}</h2>
      <p className={WRAP}>{CONSENT_INTRO}</p>
      <ConsentRow sentence={view.statement.consent_sentence} checked={consented} disabled={submitting} onChange={handlers.onConsent} />
      {error && <ErrorAlert message={error.message} />}
      <div className="flex flex-col gap-2">
        <Button
          ref={confirmRef}
          type="submit"
          size="lg"
          className={`${TOUCH_TARGET} w-full`}
          disabled={!consented || submitting}
          aria-busy={submitting || undefined}
          aria-describedby={[consented ? null : GATE_HINT_ID, error ? ERROR_ID : null].filter(Boolean).join(' ') || undefined}
        >
          <SubmitLabel busy={submitting}>{CONFIRM_BUTTON_LABEL}</SubmitLabel>
        </Button>
        <Button type="button" variant="outline" size="lg" className={`${TOUCH_TARGET} w-full`} disabled={submitting} onClick={handlers.onStartDecline}>
          {DECLINE_BUTTON_LABEL}
        </Button>
      </div>
      {!consented && (
        <p id={GATE_HINT_ID} className="text-sm text-muted-foreground">
          {CONFIRM_GATE_HINT}
        </p>
      )}
    </div>
  );
}

function DeclinePanel({ state, handlers }: { state: ReadyState; handlers: ScreenHandlers }) {
  const { submitting, error } = state;
  const submitRef = useRef<HTMLButtonElement>(null);
  useFocusAfterError(submitRef, error);
  return (
    <div className="flex flex-col gap-4">
      <h2 className="text-base font-medium" tabIndex={-1} ref={focusOnMount}>
        {DECLINE_STEP_TITLE}
      </h2>
      <p className={WRAP}>{DECLINE_STEP_BODY}</p>
      {error && <ErrorAlert message={error.message} />}
      <div className="flex flex-col gap-2">
        <Button ref={submitRef} type="submit" size="lg" className={`${TOUCH_TARGET} w-full`} disabled={submitting} aria-busy={submitting || undefined} aria-describedby={error ? ERROR_ID : undefined}>
          <SubmitLabel busy={submitting}>{SUBMIT_DECLINE_LABEL}</SubmitLabel>
        </Button>
        <Button type="button" variant="outline" size="lg" className={`${TOUCH_TARGET} w-full`} disabled={submitting} onClick={handlers.onBack}>
          {BACK_LABEL}
        </Button>
      </div>
    </div>
  );
}

function UpdatedAlert() {
  return (
    <Alert>
      <TriangleAlertIcon aria-hidden />
      <AlertTitle className={WRAP}>{UPDATED_MESSAGE}</AlertTitle>
    </Alert>
  );
}

function ReadyScreen({ state, handlers }: { state: ReadyState; handlers: ScreenHandlers }) {
  const { view, updated } = state;
  return (
    <OfficialFrame>
      <Card>
        <CardHeader>
          <OfficialTitle>{PAGE_TITLE}</OfficialTitle>
          <CardDescription className={WRAP}>{introText(view.practice.name, view.kind_label)}</CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-6">
          {updated && <UpdatedAlert />}
          <Summary view={view} />
          <Notices view={view} />
          <Statement view={view} />
          {/* 送出用原生的送出按鈕（F14）。欄位與按鈕同在一個表單：在電話欄按 Enter 只觸發主要送出（確認，或否認的第二步的送出），
              「否認」「回上一步」是 type="button"，不會被觸發。勾選與欄位檢查、重複送出的擋法都在送出的處理裡，Enter 繞不過。 */}
          <form
            noValidate
            className="flex flex-col gap-6"
            onSubmit={(event) => {
              event.preventDefault();
              if (state.step === 'decline') handlers.onSubmitDecline();
              else handlers.onConfirm();
            }}
          >
            {view.kind === 'management' && state.step === 'choose' && (
              <ProxyContactFields
                title={CONTACT_SECTION_TITLE}
                intro={contactIntro(view.practice.name)}
                contact={state.contact}
                errors={state.contactErrors}
                disabled={state.submitting}
                onChange={handlers.onContactChange}
                onBlur={handlers.onContactBlur}
              />
            )}
            <section aria-label={SECTION_TITLES.answer}>{state.step === 'decline' ? <DeclinePanel state={state} handlers={handlers} /> : <ChoicePanel state={state} handlers={handlers} />}</section>
          </form>
        </CardContent>
      </Card>
    </OfficialFrame>
  );
}

function ContactScreen({ state, handlers }: { state: ContactState; handlers: ScreenHandlers }) {
  const { view, submitting, error, consented, updated } = state;
  const address = view.property_address?.trim() ?? '';
  const submitRef = useRef<HTMLButtonElement>(null);
  useFocusAfterError(submitRef, error);
  return (
    <OfficialFrame>
      <Card>
        <CardHeader>
          <OfficialTitle>{CONTACT_PAGE_TITLE}</OfficialTitle>
          <CardDescription className={WRAP}>{contactPageIntro(view.practice.name)}</CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-6">
          {updated && <UpdatedAlert />}
          <OfficialRows
            rows={[
              { key: 'practice', label: SUMMARY_LABELS.practice, value: view.practice.name },
              { key: 'owner', label: SUMMARY_LABELS.owner, value: view.owner_name },
              ...(address === '' ? [] : [{ key: 'address', label: SUMMARY_LABELS.address, value: address }]),
            ]}
          />
          <section aria-labelledby="proxy-contact-notice-title" className="flex flex-col gap-3">
            <h2 id="proxy-contact-notice-title" className="text-base font-medium">
              {SECTION_TITLES.notices}
            </h2>
            <div className={PANEL}>
              <h3 className="text-base font-medium">{CONTACT_NOTICE_TITLE}</h3>
              {view.notice.lines.map((line, index) => (
                <p key={index} className={WRAP}>
                  {line}
                </p>
              ))}
            </div>
          </section>
          {/* 送出用原生的送出按鈕（F14）：在電話欄按 Enter 觸發「送出」。勾選與欄位檢查、重複送出的擋法在送出的處理裡，Enter 繞不過。 */}
          <form
            noValidate
            className="flex flex-col gap-6"
            onSubmit={(event) => {
              event.preventDefault();
              handlers.onSubmitContact();
            }}
          >
            <ProxyContactFields
              title={CONTACT_SECTION_TITLE}
              intro={contactIntro(view.practice.name)}
              contact={state.contact}
              errors={state.contactErrors}
              disabled={submitting}
              onChange={handlers.onContactChange}
              onBlur={handlers.onContactBlur}
            />
            <ConsentRow sentence={view.consent_sentence} checked={consented} disabled={submitting} onChange={handlers.onConsent} />
            {error && <ErrorAlert message={error.message} />}
            <div className="flex flex-col gap-2">
              <Button
                ref={submitRef}
                type="submit"
                size="lg"
                className={`${TOUCH_TARGET} w-full`}
                disabled={!consented || submitting}
                aria-busy={submitting || undefined}
                aria-describedby={[consented ? null : CONTACT_GATE_HINT_ID, error ? ERROR_ID : null].filter(Boolean).join(' ') || undefined}
              >
                <SubmitLabel busy={submitting}>{CONTACT_SUBMIT_LABEL}</SubmitLabel>
              </Button>
              {!consented && (
                <p id={CONTACT_GATE_HINT_ID} className="text-sm text-muted-foreground">
                  {CONTACT_SUBMIT_GATE_HINT}
                </p>
              )}
            </div>
          </form>
        </CardContent>
      </Card>
    </OfficialFrame>
  );
}

export default function ProxyConfirmScreen({ state, handlers }: { state: ScreenState; handlers: ScreenHandlers }) {
  switch (state.phase) {
    case 'loading':
      return <OfficialLoadingScreen />;
    case 'invalid':
      return <OfficialInvalidScreen message={state.message} />;
    case 'failed':
      return <OfficialFailedScreen onReload={handlers.onReload} />;
    case 'done':
      return <OfficialDoneScreen title={DONE_TITLES[state.outcome]} />;
    case 'ready':
      return <ReadyScreen state={state} handlers={handlers} />;
    case 'contact':
      return <ContactScreen state={state} handlers={handlers} />;
  }
}
