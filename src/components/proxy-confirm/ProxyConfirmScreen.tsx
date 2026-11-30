import { Alert, Button, Checkbox, Descriptions, Flex, Typography } from 'antd';
import { DoneScreen, FailedScreen, focusOnMount, InvalidScreen, LoadingScreen, PublicFrame, touchTargetClass } from '@/components/public-confirm/PublicScreens';
import type { MandatorContact, MandatorContactKey } from '@/lib/mandator-contact-rules';
import type { ProxyContactView, StandardNotice, ProxyConfirmView } from './api';
import ProxyContactFields, { type ContactErrors } from './ProxyContactFields';
import styles from './ProxyConfirmScreen.module.css';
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

// 代辦申請的公開確認頁畫面（MIL-258 畫面段乙，ADR-0033）。屋主用手機打開業者交給他的連結，讀告知，確認或否認。
// 這個檔案只畫畫面，不呼叫 API，也不持有狀態。狀態與請求在 ProxyConfirmPage.tsx。
// 外殼與載入、無效、失敗、送出後的畫面與紙本簽署的確認頁共用，在 src/components/public-confirm/PublicScreens.tsx。
// 畫面只有六種：載入、可確認、否認的第二步、無效、送出後、載入失敗。每一種對應 ProxyConfirmScreen.test.ts 的一組測試。
// 三份告知與確認文字都完整顯示，不省略、不摺疊、不改寫：屋主讀到的文字就是同意紀錄記的文字。
// 不顯示：物件是否在平台、核對的狀態、別人的申請、連結的期限、謄本。這些資料 API 本來就不回。
// 用詞：用「確認」，不用「電子簽署」，不宣稱確認有電子簽章的效力。

export type AnswerError = { message: string };

export type ScreenState =
  | { phase: 'loading' }
  | { phase: 'invalid'; message: string }
  | { phase: 'failed' }
  | {
      phase: 'ready';
      view: ProxyConfirmView;
      /** 獨立的同意句是否已勾選。 */
      consented: boolean;
      /** choose：看內容並選擇。decline：否認的第二步。 */
      step: 'choose' | 'decline';
      submitting: boolean;
      /** 422、503、網路錯誤等。連結仍然有效，對方能再按一次。 */
      error: AnswerError | null;
      /** 409 之後重新讀取過。顯示提示，請對方從頭再讀一次。 */
      updated: boolean;
      /** 屋主填的三項（MIL-265）。只有委託管理申請會顯示與送出。 */
      contact: MandatorContact;
      contactErrors: ContactErrors;
    }
  | {
      /** 補填頁：屋主已確認過，業者請屋主補填三項（MIL-265）。 */
      phase: 'contact';
      view: ProxyContactView;
      contact: MandatorContact;
      contactErrors: ContactErrors;
      /** 獨立的同意句是否已勾選。補填時屋主要先讀新增的告知，勾選後才能送出。 */
      consented: boolean;
      submitting: boolean;
      error: AnswerError | null;
      /** 409 之後重新讀取過。顯示提示，請對方從頭再讀一次。 */
      updated: boolean;
    }
  | { phase: 'done'; outcome: 'confirmed' | 'declined' | 'filled' };

export interface ScreenHandlers {
  onConsent: (checked: boolean) => void;
  onConfirm: () => void;
  onStartDecline: () => void;
  onSubmitDecline: () => void;
  onBack: () => void;
  onReload: () => void;
  onContactChange: (key: MandatorContactKey, value: string) => void;
  onContactBlur: (key: MandatorContactKey) => void;
  onSubmitContact: () => void;
}

type ReadyState = Extract<ScreenState, { phase: 'ready' }>;

const GATE_HINT_ID = 'proxy-confirm-gate-hint';
const CONTACT_GATE_HINT_ID = 'proxy-contact-gate-hint';

function Summary({ view }: { view: ProxyConfirmView }) {
  const address = view.property.address.trim();
  const building = view.property.building_text?.trim() ?? '';
  return (
    <section aria-labelledby="proxy-confirm-summary-title">
      <Flex vertical gap="small">
        <h2 id="proxy-confirm-summary-title" className="type-section-title">
          {SECTION_TITLES.summary}
        </h2>
        <Descriptions
          bordered
          size="small"
          column={1}
          items={[
            { key: 'practice', label: SUMMARY_LABELS.practice, children: view.practice.name },
            { key: 'taxId', label: SUMMARY_LABELS.taxId, children: view.practice.tax_id },
            { key: 'owner', label: SUMMARY_LABELS.owner, children: view.owner_name },
            ...(address === '' ? [] : [{ key: 'address', label: SUMMARY_LABELS.address, children: address }]),
            ...(building === '' ? [] : [{ key: 'building', label: SUMMARY_LABELS.building, children: building }]),
          ]}
        />
      </Flex>
    </section>
  );
}

/** 既有告知的現行版本。全文原樣顯示，換行照 API 回的文字。 */
function StandardNoticeBlock({ notice }: { notice: StandardNotice }) {
  return (
    <div className={styles.notice}>
      <h3 className="type-section-title">{notice.title}</h3>
      <p className={styles.noticeText}>{notice.text}</p>
    </div>
  );
}

function Notices({ view }: { view: ProxyConfirmView }) {
  return (
    <section aria-labelledby="proxy-confirm-notices-title">
      <Flex vertical gap="small">
        <h2 id="proxy-confirm-notices-title" className="type-section-title">
          {SECTION_TITLES.notices}
        </h2>
        <Typography.Paragraph className={styles.intro}>{NOTICE_INTRO}</Typography.Paragraph>
        <div className={styles.notice}>
          <h3 className="type-section-title">{NOTICE_TITLE}</h3>
          <div className={styles.noticeParagraphs}>
            {view.notice.paragraphs.map((paragraph, index) => (
              <p key={index}>{paragraph}</p>
            ))}
          </div>
        </div>
        <StandardNoticeBlock notice={view.transcript_notice} />
        <StandardNoticeBlock notice={view.principal_notice} />
      </Flex>
    </section>
  );
}

function Statement({ view }: { view: ProxyConfirmView }) {
  return (
    <section aria-labelledby="proxy-confirm-statement-title">
      <Flex vertical gap="small">
        <h2 id="proxy-confirm-statement-title" className="type-section-title">
          {SECTION_TITLES.statement}
        </h2>
        <div className={styles.statement}>
          {view.statement.sentences.map((sentence, index) => (
            <p key={index}>{sentence}</p>
          ))}
        </div>
      </Flex>
    </section>
  );
}

function ChoicePanel({ state, handlers }: { state: ReadyState; handlers: ScreenHandlers }) {
  const { view, consented, submitting, error } = state;
  return (
    <Flex vertical gap="middle">
      <h2 className="type-section-title">{SECTION_TITLES.consent}</h2>
      <Typography.Paragraph className={styles.intro}>{CONSENT_INTRO}</Typography.Paragraph>
      <div className={styles.consent}>
        <Checkbox checked={consented} disabled={submitting} onChange={(event) => handlers.onConsent(event.target.checked)}>
          {view.statement.consent_sentence}
        </Checkbox>
      </div>
      {error && <Alert type="error" showIcon title={error.message} />}
      <Flex vertical gap="small">
        <Button
          type="primary"
          size="large"
          block
          autoInsertSpace={false}
          className={touchTargetClass}
          disabled={!consented}
          loading={submitting}
          aria-describedby={consented ? undefined : GATE_HINT_ID}
          onClick={handlers.onConfirm}
        >
          {CONFIRM_BUTTON_LABEL}
        </Button>
        <Button size="large" block autoInsertSpace={false} className={touchTargetClass} disabled={submitting} onClick={handlers.onStartDecline}>
          {DECLINE_BUTTON_LABEL}
        </Button>
      </Flex>
      {!consented && (
        <Typography.Text id={GATE_HINT_ID} type="secondary" className="type-caption">
          {CONFIRM_GATE_HINT}
        </Typography.Text>
      )}
    </Flex>
  );
}

function DeclinePanel({ state, handlers }: { state: ReadyState; handlers: ScreenHandlers }) {
  const { submitting, error } = state;
  return (
    <Flex vertical gap="middle">
      <h2 className="type-section-title" tabIndex={-1} ref={focusOnMount}>
        {DECLINE_STEP_TITLE}
      </h2>
      <Typography.Paragraph>{DECLINE_STEP_BODY}</Typography.Paragraph>
      {error && <Alert type="error" showIcon title={error.message} />}
      <Flex vertical gap="small">
        <Button type="primary" size="large" block className={touchTargetClass} loading={submitting} onClick={handlers.onSubmitDecline}>
          {SUBMIT_DECLINE_LABEL}
        </Button>
        <Button size="large" block className={touchTargetClass} disabled={submitting} onClick={handlers.onBack}>
          {BACK_LABEL}
        </Button>
      </Flex>
    </Flex>
  );
}

function ReadyScreen({ state, handlers }: { state: ReadyState; handlers: ScreenHandlers }) {
  const { view, updated } = state;
  return (
    <PublicFrame>
      <Flex vertical gap="small">
        <h1 className="type-page-title">{PAGE_TITLE}</h1>
        <Typography.Paragraph>{introText(view.practice.name, view.kind_label)}</Typography.Paragraph>
      </Flex>
      {updated && <Alert type="warning" showIcon title={UPDATED_MESSAGE} />}
      <Summary view={view} />
      <Notices view={view} />
      <Statement view={view} />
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
      <section aria-label={SECTION_TITLES.answer}>
        {state.step === 'decline' ? <DeclinePanel state={state} handlers={handlers} /> : <ChoicePanel state={state} handlers={handlers} />}
      </section>
    </PublicFrame>
  );
}

function ContactScreen({ state, handlers }: { state: Extract<ScreenState, { phase: 'contact' }>; handlers: ScreenHandlers }) {
  const { view, submitting, error, consented, updated } = state;
  const address = view.property_address?.trim() ?? '';
  return (
    <PublicFrame>
      <Flex vertical gap="small">
        <h1 className="type-page-title">{CONTACT_PAGE_TITLE}</h1>
        <Typography.Paragraph>{contactPageIntro(view.practice.name)}</Typography.Paragraph>
      </Flex>
      {updated && <Alert type="warning" showIcon title={UPDATED_MESSAGE} />}
      <Descriptions
        bordered
        size="small"
        column={1}
        items={[
          { key: 'practice', label: SUMMARY_LABELS.practice, children: view.practice.name },
          { key: 'owner', label: SUMMARY_LABELS.owner, children: view.owner_name },
          ...(address === '' ? [] : [{ key: 'address', label: SUMMARY_LABELS.address, children: address }]),
        ]}
      />
      <section aria-labelledby="proxy-contact-notice-title">
        <Flex vertical gap="small">
          <h2 id="proxy-contact-notice-title" className="type-section-title">
            {SECTION_TITLES.notices}
          </h2>
          <div className={styles.notice}>
            <h3 className="type-section-title">{CONTACT_NOTICE_TITLE}</h3>
            <div className={styles.noticeParagraphs}>
              {view.notice.lines.map((line, index) => (
                <p key={index}>{line}</p>
              ))}
            </div>
          </div>
        </Flex>
      </section>
      <ProxyContactFields
        title={CONTACT_SECTION_TITLE}
        intro={contactIntro(view.practice.name)}
        contact={state.contact}
        errors={state.contactErrors}
        disabled={submitting}
        onChange={handlers.onContactChange}
        onBlur={handlers.onContactBlur}
      />
      <div className={styles.consent}>
        <Checkbox checked={consented} disabled={submitting} onChange={(event) => handlers.onConsent(event.target.checked)}>
          {view.consent_sentence}
        </Checkbox>
      </div>
      {error && <Alert type="error" showIcon title={error.message} />}
      <Button
        type="primary"
        size="large"
        block
        autoInsertSpace={false}
        className={touchTargetClass}
        disabled={!consented}
        loading={submitting}
        aria-describedby={consented ? undefined : CONTACT_GATE_HINT_ID}
        onClick={handlers.onSubmitContact}
      >
        {CONTACT_SUBMIT_LABEL}
      </Button>
      {!consented && (
        <Typography.Text id={CONTACT_GATE_HINT_ID} type="secondary" className="type-caption">
          {CONTACT_SUBMIT_GATE_HINT}
        </Typography.Text>
      )}
    </PublicFrame>
  );
}

export default function ProxyConfirmScreen({ state, handlers }: { state: ScreenState; handlers: ScreenHandlers }) {
  switch (state.phase) {
    case 'loading':
      return <LoadingScreen />;
    case 'invalid':
      return <InvalidScreen message={state.message} />;
    case 'failed':
      return <FailedScreen onReload={handlers.onReload} />;
    case 'done':
      return <DoneScreen title={DONE_TITLES[state.outcome]} />;
    case 'ready':
      return <ReadyScreen state={state} handlers={handlers} />;
    case 'contact':
      return <ContactScreen state={state} handlers={handlers} />;
  }
}
