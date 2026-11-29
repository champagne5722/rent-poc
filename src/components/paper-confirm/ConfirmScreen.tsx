import { Alert, Button, Checkbox, Descriptions, Flex, Input, Skeleton, Typography } from 'antd';
import { PRODUCT_NAME } from '@/components/AuthPanel';
import { scanPath, type Answer, type ConfirmationView } from './api';
import styles from './ConfirmScreen.module.css';

// 紙本簽署的公開確認頁畫面（MIL-250 畫面段乙，spec MIL-207，ADR-0032）。
// 這個檔案只畫畫面，不呼叫 API，也不持有狀態。狀態與請求在 ConfirmPage.tsx。
// 畫面只有五種：載入、有效、無效、送出後、錯誤。每一種對應 ConfirmScreen.test.ts 的一組測試。
// 不顯示：物件是否在平台、合約或物件的編號、別的對方的資料、連結的期限。這些資料 API 本來就不回。
// 用詞：用「確認」，不用「電子簽署」，不宣稱確認有電子簽章的效力（ADR-0032 決議 3）。

export const ACKNOWLEDGE_LABEL = '我已閱讀個人資料告知';
export const CONFIRM_BUTTON_LABEL = '這是我簽的契約';
export const DECLINE_BUTTON_LABEL = '我沒有簽這份契約';
export const SCAN_UNAVAILABLE_HINT = '掃描檔打不開時，請向業者索取新的連結。';
export const REASON_MAX_LENGTH = 200;
export const DONE_TITLES: Record<Answer, string> = { confirmed: '已記錄你的確認', declined: '已記錄你的否認' };

export type AnswerError = { kind: 'stale' | 'retry'; message: string };

/** 對方按了其中一個按鈕之後的「再確認一次」步驟。 */
export interface Review {
  answer: Answer;
  reason: string;
  submitting: boolean;
  error: AnswerError | null;
}

export type ScreenState =
  | { phase: 'loading' }
  | { phase: 'invalid'; message: string }
  | { phase: 'failed' }
  | { phase: 'ready'; view: ConfirmationView; acknowledged: boolean; review: Review | null }
  | { phase: 'done'; outcome: Answer };

export interface ScreenHandlers {
  onAcknowledge: (checked: boolean) => void;
  onStart: (answer: Answer) => void;
  onReason: (reason: string) => void;
  onBack: () => void;
  onSubmit: () => void;
  onReload: () => void;
}

/** 元素掛上畫面時，把焦點移進去。步驟換畫面後，讀螢幕的人與鍵盤使用者才會從新內容開始。 */
const focusOnMount = (node: HTMLElement | null) => node?.focus();

function Frame({ children }: { children: React.ReactNode }) {
  return (
    <main className={styles.page}>
      <div className={styles.panel}>
        <Typography.Text strong className={styles.brand}>
          {PRODUCT_NAME}
        </Typography.Text>
        <Flex vertical gap="large">
          {children}
        </Flex>
      </div>
    </main>
  );
}

/** 所有無效連結共用的畫面。不得依原因改字或改版面，文字用 API 回的訊息。 */
export function InvalidScreen({ message }: { message: string }) {
  return (
    <Frame>
      <h1 className="type-page-title">連結無法使用</h1>
      <Alert type="warning" showIcon title={message} />
    </Frame>
  );
}

function FailedScreen({ onReload }: Pick<ScreenHandlers, 'onReload'>) {
  return (
    <Frame>
      <h1 className="type-page-title">暫時無法開啟</h1>
      <Alert type="error" showIcon title="頁面載入失敗，請稍後再試。" />
      <Flex>
        <Button size="large" className={styles.touchTarget} onClick={onReload}>
          重新整理頁面
        </Button>
      </Flex>
    </Frame>
  );
}

function LoadingScreen() {
  return (
    <Frame>
      <div role="progressbar" aria-label="正在開啟確認頁" aria-busy="true">
        <Skeleton active />
      </div>
    </Frame>
  );
}

function DoneScreen({ outcome }: { outcome: Answer }) {
  return (
    <Frame>
      <div role="status">
        <Flex vertical gap="small">
          <h1 className="type-page-title" tabIndex={-1} ref={focusOnMount}>
            {DONE_TITLES[outcome]}
          </h1>
          <Typography.Paragraph>你可以關閉這個頁面。</Typography.Paragraph>
        </Flex>
      </div>
    </Frame>
  );
}

const SIGNED_ON = /^(\d{4})-(\d{2})-(\d{2})$/;

/** 簽署日。YYYY-MM-DD 寫成「2026 年 11 月 1 日」，格式不符時照原文。 */
export function formatSignedOn(value: string): string {
  const match = SIGNED_ON.exec(value);
  if (!match) return value;
  return `${match[1]} 年 ${Number(match[2])} 月 ${Number(match[3])} 日`;
}

function ContractSummary({ view }: { view: ConfirmationView }) {
  const address = view.property_address.trim();
  return (
    <Descriptions
      bordered
      size="small"
      column={1}
      items={[
        { key: 'practice', label: '業者', children: view.practice_name },
        { key: 'a', label: view.party_a.title, children: view.party_a.name },
        { key: 'b', label: view.party_b.title, children: view.party_b.name },
        ...(address === '' ? [] : [{ key: 'address', label: '租賃標的地址', children: address }]),
        { key: 'signed', label: '簽署日', children: formatSignedOn(view.signed_on) },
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
            重新整理頁面
          </Button>
        ) : undefined
      }
    />
  );
}

function ReviewPanel({ view, review, handlers }: { view: ConfirmationView; review: Review; handlers: ScreenHandlers }) {
  const confirming = review.answer === 'confirmed';
  const choice = confirming ? CONFIRM_BUTTON_LABEL : DECLINE_BUTTON_LABEL;
  return (
    <Flex vertical gap="middle">
      <h2 className="type-section-title" tabIndex={-1} ref={focusOnMount}>
        再確認一次
      </h2>
      <Typography.Paragraph>
        你要記錄「{choice}」嗎？送出後不能更改。
      </Typography.Paragraph>
      {confirming ? (
        <Typography.Paragraph className={styles.statement}>{view.statement.text}</Typography.Paragraph>
      ) : (
        <div>
          <label htmlFor="paper-confirm-reason" className={styles.fieldLabel}>
            原因（選填，{REASON_MAX_LENGTH} 字以內）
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
          {confirming ? '送出確認' : '送出否認'}
        </Button>
        <Button size="large" block className={styles.touchTarget} disabled={review.submitting} onClick={handlers.onBack}>
          回上一步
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
      <h2 className="type-section-title">你的確認</h2>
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
          勾選「{ACKNOWLEDGE_LABEL}」後，才能按下按鈕。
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
        <Typography.Paragraph>請讀完下面的內容，再確認這份契約是不是你簽的。</Typography.Paragraph>
      </Flex>
      <ContractSummary view={view} />
      <Typography.Paragraph strong>你是這份契約的{view.seat_title}。</Typography.Paragraph>

      <section aria-labelledby="paper-confirm-notice-title">
        <Flex vertical gap="small">
          <h2 id="paper-confirm-notice-title" className="type-section-title">
            個人資料告知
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
            契約掃描檔
          </h2>
          <a href={scanPath(code)} target="_blank" rel="noopener noreferrer" className={styles.scanLink}>
            開啟契約掃描檔（新分頁）
          </a>
          <Typography.Text type="secondary" className="type-caption">
            {SCAN_UNAVAILABLE_HINT}
          </Typography.Text>
        </Flex>
      </section>

      <section aria-label="確認">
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
      return <DoneScreen outcome={state.outcome} />;
    case 'ready':
      return <ReadyScreen code={code} view={state.view} acknowledged={state.acknowledged} review={state.review} handlers={handlers} />;
  }
}
