import { Alert, Button, Checkbox, Descriptions, Flex, Input, Typography } from 'antd';
import { DoneScreen, FailedScreen, focusOnMount, InvalidScreen, LoadingScreen, PublicFrame as Frame } from '@/components/public-confirm/PublicScreens';
import {
  ACKNOWLEDGE_LABEL,
  CONFIRM_BUTTON_LABEL,
  CONFIRM_TEXT,
  DECLINE_BUTTON_LABEL,
  DONE_TITLES,
  formatSignedOn,
  gateHint,
  REASON_MAX_LENGTH,
  reasonLabel,
  reviewPrompt,
  SCAN_UNAVAILABLE_HINT,
  seatLine,
} from '@/lib/paper-signing/screen-texts';
import { FRAME_TEXT } from '@/lib/public-confirm/frame-texts';
import { scanPath, type ConfirmationView } from './api';
import type { AnswerError, Review, ScreenHandlers, ScreenState } from './screen-types';
import styles from './ConfirmScreen.module.css';

// 紙本簽署的公開確認頁畫面（MIL-250 畫面段乙，spec MIL-207，ADR-0032）。
// 這個檔案只畫畫面，不呼叫 API，也不持有狀態。狀態與請求在 ConfirmPage.tsx。
// 外殼、載入、無效、失敗與送出後的畫面與代辦申請的確認頁共用，在 src/components/public-confirm/PublicScreens.tsx。
// 畫面只有五種：載入、有效、無效、送出後、錯誤。每一種對應 ConfirmScreen.test.ts 的一組測試。
// 不顯示：物件是否在平台、合約或物件的編號、別的對方的資料、連結的期限。這些資料 API 本來就不回。
// 用詞：用「確認」，不用「電子簽署」，不宣稱確認有電子簽章的效力（ADR-0032 決議 3）。

// 文字與格式在 src/lib/paper-signing/screen-texts.ts，型別在 screen-types.ts：官方元件的畫面（OfficialConfirmScreen，#1537）用同一份。
export { ACKNOWLEDGE_LABEL, CONFIRM_BUTTON_LABEL, DECLINE_BUTTON_LABEL, DONE_TITLES, formatSignedOn, REASON_MAX_LENGTH, SCAN_UNAVAILABLE_HINT };
export type { AnswerError, Review, ScreenHandlers, ScreenState };

function ContractSummary({ view }: { view: ConfirmationView }) {
  const address = view.property_address.trim();
  return (
    <Descriptions
      bordered
      size="small"
      column={1}
      items={[
        { key: 'practice', label: CONFIRM_TEXT.practiceLabel, children: view.practice_name },
        { key: 'a', label: view.party_a.title, children: view.party_a.name },
        { key: 'b', label: view.party_b.title, children: view.party_b.name },
        ...(address === '' ? [] : [{ key: 'address', label: CONFIRM_TEXT.addressLabel, children: address }]),
        { key: 'signed', label: CONFIRM_TEXT.signedOnLabel, children: formatSignedOn(view.signed_on) },
      ]}
    />
  );
}

function AnswerErrorAlert({ error, onReload }: { error: AnswerError; onReload: () => void }) {
  return (
    <Alert
      type="error"
      showIcon
      title={error.message}
      action={
        error.kind === 'stale' ? (
          <Button size="small" onClick={onReload}>
            {FRAME_TEXT.reload}
          </Button>
        ) : undefined
      }
    />
  );
}

function ReviewPanel({ view, review, handlers }: { view: ConfirmationView; review: Review; handlers: ScreenHandlers }) {
  const confirming = review.answer === 'confirmed';
  return (
    <Flex vertical gap="middle">
      <h2 className="type-section-title" tabIndex={-1} ref={focusOnMount}>
        {CONFIRM_TEXT.reviewTitle}
      </h2>
      <Typography.Paragraph>
        {reviewPrompt(review.answer)}
      </Typography.Paragraph>
      {confirming ? (
        <Typography.Paragraph className={styles.statement}>{view.statement.text}</Typography.Paragraph>
      ) : (
        <div>
          <label htmlFor="paper-confirm-reason" className={styles.fieldLabel}>
            {reasonLabel()}
          </label>
          <Input.TextArea
            id="paper-confirm-reason"
            name="reason"
            autoSize={{ minRows: 3, maxRows: 6 }}
            maxLength={REASON_MAX_LENGTH}
            showCount
            value={review.reason}
            disabled={review.submitting}
            onChange={(event) => handlers.onReason(event.target.value)}
          />
        </div>
      )}
      {review.error && <AnswerErrorAlert error={review.error} onReload={handlers.onReload} />}
      <Flex vertical gap="small">
        <Button
          type="primary"
          size="large"
          block
          className={styles.touchTarget}
          loading={review.submitting}
          onClick={handlers.onSubmit}
        >
          {confirming ? CONFIRM_TEXT.submitConfirm : CONFIRM_TEXT.submitDecline}
        </Button>
        <Button size="large" block className={styles.touchTarget} disabled={review.submitting} onClick={handlers.onBack}>
          {CONFIRM_TEXT.back}
        </Button>
      </Flex>
    </Flex>
  );
}

function ChoicePanel({
  view,
  acknowledged,
  handlers,
}: {
  view: ConfirmationView;
  acknowledged: boolean;
  handlers: ScreenHandlers;
}) {
  return (
    <Flex vertical gap="middle">
      <h2 className="type-section-title">{CONFIRM_TEXT.choiceTitle}</h2>
      <Typography.Paragraph className={styles.statement}>{view.statement.text}</Typography.Paragraph>
      <Flex vertical gap="small">
        <Button
          type="primary"
          size="large"
          block
          className={styles.touchTarget}
          disabled={!acknowledged}
          aria-describedby="paper-confirm-gate-hint"
          onClick={() => handlers.onStart('confirmed')}
        >
          {CONFIRM_BUTTON_LABEL}
        </Button>
        <Button
          size="large"
          block
          className={styles.touchTarget}
          disabled={!acknowledged}
          aria-describedby="paper-confirm-gate-hint"
          onClick={() => handlers.onStart('declined')}
        >
          {DECLINE_BUTTON_LABEL}
        </Button>
      </Flex>
      {!acknowledged && (
        <Typography.Text id="paper-confirm-gate-hint" type="secondary" className="type-caption">
          {gateHint()}
        </Typography.Text>
      )}
    </Flex>
  );
}

function ReadyScreen({
  code,
  view,
  acknowledged,
  review,
  handlers,
}: {
  code: string;
  view: ConfirmationView;
  acknowledged: boolean;
  review: Review | null;
  handlers: ScreenHandlers;
}) {
  return (
    <Frame>
      <Flex vertical gap="small">
        <h1 className="type-page-title">{view.document_name}</h1>
        <Typography.Paragraph>{CONFIRM_TEXT.intro}</Typography.Paragraph>
      </Flex>
      <ContractSummary view={view} />
      <Typography.Paragraph strong>{seatLine(view.seat_title)}</Typography.Paragraph>

      <section aria-labelledby="paper-confirm-notice-title">
        <Flex vertical gap="small">
          <h2 id="paper-confirm-notice-title" className="type-section-title">
            {CONFIRM_TEXT.noticeTitle}
          </h2>
          <div className={styles.notice}>
            {view.notice.paragraphs.map((paragraph, index) => (
              <p key={index}>{paragraph}</p>
            ))}
          </div>
          <Checkbox
            checked={acknowledged}
            disabled={review !== null}
            onChange={(event) => handlers.onAcknowledge(event.target.checked)}
          >
            {ACKNOWLEDGE_LABEL}
          </Checkbox>
        </Flex>
      </section>

      <section aria-labelledby="paper-confirm-scan-title">
        <Flex vertical gap="small">
          <h2 id="paper-confirm-scan-title" className="type-section-title">
            {CONFIRM_TEXT.scanTitle}
          </h2>
          <a href={scanPath(code)} target="_blank" rel="noopener noreferrer" className={styles.scanLink}>
            {CONFIRM_TEXT.scanLink}
          </a>
          <Typography.Text type="secondary" className="type-caption">
            {SCAN_UNAVAILABLE_HINT}
          </Typography.Text>
        </Flex>
      </section>

      <section aria-label={CONFIRM_TEXT.sectionLabel}>
        {review ? (
          <ReviewPanel view={view} review={review} handlers={handlers} />
        ) : (
          <ChoicePanel view={view} acknowledged={acknowledged} handlers={handlers} />
        )}
      </section>
    </Frame>
  );
}

export default function ConfirmScreen({ code, state, handlers }: { code: string; state: ScreenState; handlers: ScreenHandlers }) {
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
      return <ReadyScreen code={code} view={state.view} acknowledged={state.acknowledged} review={state.review} handlers={handlers} />;
  }
}
