'use client';

// 「交付契約全文的日期」區塊（MIL-242 畫面段，MIL-207 審閱期）。建約精靈的確認頁與合約詳情的草稿區共用。
// 租賃、轉租、委託管理必填：交付日之後滿三日（交付日不算），才能線上送簽。包租不擋，能選填。
// 日期欄預設空白，不替使用者填今天，不得晚於今天。錯誤在送出後才顯示。
// 填寫的時間由伺服端寫。可簽日用 review-period 的 reviewSignableOn 算，與伺服器的閘門是同一個函式。
// 沒有任何略過或縮短審閱期的入口。

import { useId, useState, type FormEvent } from 'react';
import { Alert, Button, Card, Descriptions, Flex, Input, Typography } from 'antd';
import {
  REVIEW_DELIVERY_TEXT,
  deliveryDateInputIssue,
  earliestSendText,
  formatFullDate,
  formatRecordedAt,
  reviewDeliveryState,
  type ReviewDeliveryState,
} from '@/lib/labels/review-period-labels';
import type { ContractType } from '@/lib/labels';
import { taipeiDateOf } from '@/lib/review-period';
import { recordReviewDelivery } from './review-delivery-api';
import styles from './review-delivery.module.css';

export interface ReviewDeliveryValue {
  deliveredOn: string | null;
  deliveredAt: string | null;
}

export interface ReviewDeliveryBodyProps {
  state: ReviewDeliveryState;
  deliveredAt: string | null;
  /** 草稿的內容改動，交付日被伺服端清空了。 */
  cleared: boolean;
  value: string;
  onValueChange: (value: string) => void;
  onSubmit: () => void;
  saving: boolean;
  error: string | null;
  /** 狀態說明的 id，送簽按鈕用 aria-describedby 連到它。 */
  statusId: string;
  /** 台北日期的今天，日期欄的上限。 */
  today: string;
  /** 外部讓區塊整個停用，例如草稿儲存中。 */
  disabled?: boolean;
  /** 記錄按鈕的樣式。預設 primary。同一個畫面已有主要動作時傳 default（合約詳情頁，#259）。 */
  submitType?: 'primary' | 'default';
  /** 「內容已改動」的警示畫在區塊內（預設），或由呼叫端併進自己的提示框（委託管理精靈，#261）。 */
  clearedNotice?: 'inline' | 'external';
}

/** 狀態說明的文字。受閘門管的合約沒有交付日時，說明送簽前要先記錄。 */
function statusText(state: ReviewDeliveryState): string {
  if (state.status === 'waiting') return state.blockReason ?? '';
  if (state.status === 'ready') return state.required ? REVIEW_DELIVERY_TEXT.ready : REVIEW_DELIVERY_TEXT.recorded;
  return state.required ? REVIEW_DELIVERY_TEXT.unrecorded : REVIEW_DELIVERY_TEXT.unrecordedOptional;
}

/** 區塊的畫面。不碰網路，讀到什麼就畫什麼，方便測試。 */
export function ReviewDeliveryBody({ state, deliveredAt, cleared, value, onValueChange, onSubmit, saving, error, statusId, today, disabled, submitType = 'primary', clearedNotice = 'inline' }: ReviewDeliveryBodyProps) {
  const inputId = useId();
  const errorId = `${inputId}-error`;
  const recordedAt = formatRecordedAt(deliveredAt);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    onSubmit();
  };
  const rows = state.deliveredOn
    ? [
        { key: 'deliveredOn', label: REVIEW_DELIVERY_TEXT.deliveredOnLabel, children: formatFullDate(state.deliveredOn) },
        ...(state.signableOn
          ? [{ key: 'signableOn', label: REVIEW_DELIVERY_TEXT.signableOnLabel, children: earliestSendText(state.signableOn) }]
          : []),
        ...(recordedAt ? [{ key: 'recordedAt', label: REVIEW_DELIVERY_TEXT.recordedAtLabel, children: recordedAt }] : []),
      ]
    : [];

  return (
    <Card size="small" title={REVIEW_DELIVERY_TEXT.title}>
      <Flex vertical gap="middle" className={styles.body}>
        <Flex vertical gap="small">
          <Typography.Text type="secondary">{REVIEW_DELIVERY_TEXT.help}</Typography.Text>
          <Typography.Text type="secondary">{state.required ? REVIEW_DELIVERY_TEXT.gateRule : REVIEW_DELIVERY_TEXT.optionalNote}</Typography.Text>
        </Flex>
        {cleared && !state.deliveredOn && clearedNotice === 'inline' && <Alert type="warning" showIcon title={REVIEW_DELIVERY_TEXT.cleared} />}
        {rows.length > 0 && <Descriptions column={1} size="small" items={rows} />}
        {!(cleared && !state.deliveredOn) && (
          <p id={statusId} role="status" className={styles.status}>
            {statusText(state)}
          </p>
        )}
        <form className={styles.form} onSubmit={submit} noValidate>
          <div className={styles.field}>
            <label htmlFor={inputId} className={styles.label}>
              {REVIEW_DELIVERY_TEXT.dateLabel}
            </label>
            <Input
              id={inputId}
              name="delivered_on"
              type="date"
              max={today}
              value={value}
              className={styles.dateInput}
              disabled={disabled}
              status={error ? 'error' : undefined}
              aria-invalid={error ? true : undefined}
              aria-describedby={error ? errorId : undefined}
              onChange={(event) => onValueChange(event.target.value)}
            />
          </div>
          <Button type={submitType} htmlType="submit" loading={saving} disabled={disabled} className={styles.submit}>
            {state.deliveredOn ? REVIEW_DELIVERY_TEXT.rerecord : REVIEW_DELIVERY_TEXT.record}
          </Button>
        </form>
        {error && (
          <p id={errorId} role="alert" className={styles.error}>
            {error}
          </p>
        )}
      </Flex>
    </Card>
  );
}

export interface ReviewDeliverySectionProps {
  contractId: string;
  contractType: ContractType;
  deliveredOn: string | null;
  deliveredAt: string | null;
  /** 草稿的內容改動後交付日被清空時為 true，區塊顯示「內容已改動，請重新記錄交付日」。 */
  cleared?: boolean;
  /** 記錄成功後呼叫。呼叫端更新自己持有的交付日。 */
  onRecorded: (value: ReviewDeliveryValue) => void;
  /** 狀態說明的 id。送簽按鈕用 aria-describedby 連到它。 */
  statusId: string;
  disabled?: boolean;
  /** 記錄按鈕的樣式，見 ReviewDeliveryBodyProps。 */
  submitType?: 'primary' | 'default';
  clearedNotice?: 'inline' | 'external';
}

function SectionInner({ contractId, contractType, deliveredOn, deliveredAt, cleared = false, onRecorded, statusId, disabled, submitType, clearedNotice }: ReviewDeliverySectionProps) {
  // 日期欄預設空白，不替使用者填今天。已記錄時帶入記錄的日期，讓使用者在原值上修改
  const [value, setValue] = useState(deliveredOn ?? '');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [today] = useState(() => taipeiDateOf(new Date()));
  const state = reviewDeliveryState({ contractType, deliveredOn, now: new Date() });

  const submit = async () => {
    const issue = deliveryDateInputIssue(value, today);
    if (issue) {
      setError(issue);
      return;
    }
    setError(null);
    setSaving(true);
    const result = await recordReviewDelivery(contractId, value);
    setSaving(false);
    if (!result.ok) {
      setError(result.message);
      return;
    }
    onRecorded({ deliveredOn: result.data.review_delivered_on, deliveredAt: result.data.review_delivered_at });
  };

  return (
    <ReviewDeliveryBody
      state={state}
      deliveredAt={deliveredAt}
      cleared={cleared}
      value={value}
      onValueChange={(next) => {
        setValue(next);
        // 輸入中只清除已出現的錯誤
        if (error) setError(null);
      }}
      onSubmit={() => void submit()}
      saving={saving}
      error={error}
      statusId={statusId}
      today={today}
      disabled={disabled}
      submitType={submitType}
      clearedNotice={clearedNotice}
    />
  );
}

/** 交付日變動（記錄、被清空）時重新掛載，日期欄回到伺服端的值。 */
export default function ReviewDeliverySection(props: ReviewDeliverySectionProps) {
  return <SectionInner key={props.deliveredOn ?? 'none'} {...props} />;
}
