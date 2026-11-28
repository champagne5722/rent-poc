'use client';

import { useState, type RefObject } from 'react';
import { Alert, App as AntApp, Button, Input, Radio } from 'antd';
import { useRouter } from 'next/navigation';
import { sendContact } from '@/lib/ownership/conflict-api';
import {
  CONTACT_OUTCOME_MAX,
  contactRequestBody,
  firstContactErrorField,
  initialContactForm,
  validateContactState,
  type ContactErrors,
  type ContactFormState,
} from '@/lib/ownership/conflict-form';
import { CONTACT_CHANNEL_LABELS, CONTACT_TARGET_LABELS } from '@/lib/ownership/conflict-view';
import { CONTACT_CHANNELS, CONTACT_TARGETS, type ContactFormField } from '@/lib/ownership/conflict-forms';
import ConflictField, { describedBy, focusField } from './ConflictField';
import styles from './Conflict.module.css';

// 新增聯絡紀錄的表單（MIL-225 畫面段二）。沿用現有的 POST /api/desk/ownership/[id]/contacts。
// 每個輸入有 label，錯誤用 aria-describedby 關聯。錯誤在按下按鈕後顯示，之後隨輸入更新。送出失敗時表單不清空。

const fetcher: typeof fetch = (input, init) => fetch(input, init);

export const CONTACT_FIELD_IDS: Record<ContactFormField, string> = {
  target: 'contact-target',
  channel: 'contact-channel',
  outcome: 'contact-outcome',
  contactedAt: 'contact-time',
};
export const CONTACT_FAILURE_ID = 'contact-failure';
export const CONTACT_SUBMIT_TEXT = '記下這次聯絡';

const TARGET_OPTIONS = CONTACT_TARGETS.map((value) => ({ value, label: CONTACT_TARGET_LABELS[value] }));
const CHANNEL_OPTIONS = CONTACT_CHANNELS.map((value) => ({ value, label: CONTACT_CHANNEL_LABELS[value] }));

interface FieldsProps {
  state: ContactFormState;
  errors: ContactErrors;
  failure: string | null;
  busy: boolean;
  submitRef?: RefObject<HTMLButtonElement | null>;
  onChange: (next: ContactFormState) => void;
  onSubmit: () => void;
}

/** 表單的畫面。狀態由 ConflictContactForm 管，這裡只負責欄位、label 與錯誤的關聯。 */
export function ContactFields({ state, errors, failure, busy, submitRef, onChange, onSubmit }: FieldsProps) {
  const ids = CONTACT_FIELD_IDS;
  return (
    <div className={styles.form}>
      <h3 className={styles.sectionTitle}>新增聯絡紀錄</h3>
      <ConflictField id={ids.target} label="聯絡的對象" group error={errors.target}>
        <Radio.Group name="contact-target" options={TARGET_OPTIONS} value={state.target} disabled={busy} onChange={(e) => onChange({ ...state, target: e.target.value })} />
      </ConflictField>
      <ConflictField id={ids.channel} label="聯絡的管道" group error={errors.channel}>
        <Radio.Group name="contact-channel" options={CHANNEL_OPTIONS} value={state.channel} disabled={busy} onChange={(e) => onChange({ ...state, channel: e.target.value })} />
      </ConflictField>
      <ConflictField id={ids.outcome} label="聯絡的結果" error={errors.outcome} className={styles.medium}>
        <Input.TextArea
          id={ids.outcome}
          name="contact-outcome"
          rows={3}
          maxLength={CONTACT_OUTCOME_MAX}
          showCount
          value={state.outcome}
          disabled={busy}
          status={errors.outcome ? 'error' : undefined}
          aria-invalid={errors.outcome ? true : undefined}
          aria-describedby={describedBy(ids.outcome, { error: errors.outcome })}
          onChange={(e) => onChange({ ...state, outcome: e.target.value })}
        />
      </ConflictField>
      <ConflictField id={ids.contactedAt} label="聯絡時間" hint="臺北時間。不填就用現在。" error={errors.contactedAt} className={styles.narrow}>
        <Input
          id={ids.contactedAt}
          name="contact-time"
          type="datetime-local"
          value={state.contactedAt}
          disabled={busy}
          status={errors.contactedAt ? 'error' : undefined}
          aria-invalid={errors.contactedAt ? true : undefined}
          aria-describedby={describedBy(ids.contactedAt, { error: errors.contactedAt, hint: '臺北時間。不填就用現在。' })}
          onChange={(e) => onChange({ ...state, contactedAt: e.target.value })}
        />
      </ConflictField>
      {failure && <Alert id={CONTACT_FAILURE_ID} type="error" showIcon role="alert" title={failure} />}
      <div>
        <Button ref={submitRef} onClick={onSubmit} loading={busy} aria-describedby={failure ? CONTACT_FAILURE_ID : undefined}>
          {CONTACT_SUBMIT_TEXT}
        </Button>
      </div>
    </div>
  );
}

export default function ConflictContactForm({ itemId }: { itemId: string }) {
  const { message } = AntApp.useApp();
  const router = useRouter();
  const [state, setState] = useState<ContactFormState>(initialContactForm);
  const [submitted, setSubmitted] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [serverErrors, setServerErrors] = useState<ContactErrors>({});

  const shown: ContactErrors = { ...(submitted ? validateContactState(state, new Date()) : {}), ...serverErrors };

  const change = (next: ContactFormState) => {
    setServerErrors({});
    setFailure(null);
    setState(next);
  };

  const submit = async () => {
    setSubmitted(true);
    const first = firstContactErrorField(validateContactState(state, new Date()));
    if (first) {
      focusField(CONTACT_FIELD_IDS[first]);
      return;
    }
    setBusy(true);
    setFailure(null);
    const result = await sendContact(fetcher, itemId, contactRequestBody(state));
    setBusy(false);
    if (result.kind === 'recorded') {
      message.success('已記下這次聯絡。');
      setState(initialContactForm);
      setSubmitted(false);
      router.refresh();
      return;
    }
    if (result.failure.kind === 'field') {
      const { field, message: text } = result.failure;
      setServerErrors({ [field]: text });
      setTimeout(() => focusField(CONTACT_FIELD_IDS[field]), 0);
      return;
    }
    setFailure(result.failure.message);
  };

  return <ContactFields state={state} errors={shown} failure={failure} busy={busy} onChange={change} onSubmit={() => void submit()} />;
}
