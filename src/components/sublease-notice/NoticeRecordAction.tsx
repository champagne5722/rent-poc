'use client';

import { useId, useRef, useState } from 'react';
import { Alert, Button, Flex, Input, Modal, Select } from 'antd';
import { NOTICE_METHOD_LABELS, OWNER_NOTICE_RECORD_TEXT } from '@/lib/labels/lease-family-labels';
import { NOTICE_METHODS, NOTICE_RECORD_NOTE_MAX } from '@/lib/sublease-owner-notice/external-record-types';
import {
  emptyNoticeRecordForm,
  firstNoticeRecordError,
  hasNoticeRecordErrors,
  noticeRecordAriaProps,
  todayInTaipei,
  toNoticeRecordFormData,
  validateNoticeRecord,
  type NoticeRecordField,
  type NoticeRecordForm,
} from './notice-record-form';
import styles from './sublease-notice.module.css';

// 「記錄書面通知」的入口與確認視窗（MIL-259 畫面段，條例第 29 條第 3 項）。
// 通知屋主的節點有兩種完成方式：系統寄 email，與業者在系統外書面通知屋主再回來記錄。這裡是第二種的入口。
// 一個按鈕、一個視窗。視窗內是表單，也是確認：記錄後不能修改或刪除，視窗內有這句說明。
// 欄位錯誤在離開欄位或按下「記錄」後才顯示。有錯時焦點移到第一個錯誤欄位，不送出。失敗時不清空輸入。
// 文字寫「已記錄書面通知」，不寫「已送達」：平台只記錄業者說的事實。

export interface RecordState {
  busy: boolean;
  /** 上一次記錄失敗的固定文字。沒有失敗是 null。 */
  failure: string | null;
  /** 送出。成功回 true，視窗關閉。失敗回 false，視窗保持開啟。 */
  onSubmit: (data: FormData) => Promise<boolean>;
  onDismissFailure: () => void;
}

export interface NoticeRecordActionProps {
  record: RecordState;
  /** 沒有義務通知以外的情況都顯示按鈕。已通知（email 已寄出）時降為次要按鈕。 */
  primary: boolean;
}

export default function NoticeRecordAction({ record, primary }: NoticeRecordActionProps) {
  const [open, setOpen] = useState(false);
  const close = () => {
    record.onDismissFailure();
    setOpen(false);
  };
  return (
    <>
      <Button type={primary ? 'primary' : 'default'} onClick={() => setOpen(true)}>
        {OWNER_NOTICE_RECORD_TEXT.button}
      </Button>
      <Modal open={open} title={OWNER_NOTICE_RECORD_TEXT.modalTitle} footer={null} onCancel={close} destroyOnHidden mask={{ closable: false }}>
        <NoticeRecordFormView record={record} onCancel={close} onDone={() => setOpen(false)} />
      </Modal>
    </>
  );
}

export function NoticeRecordFormView({
  record,
  onCancel,
  onDone,
  today,
  initialSubmitted = false,
}: {
  record: RecordState;
  onCancel: () => void;
  onDone: () => void;
  /** 測試用：指定台北時間的今天。 */
  today?: string;
  /** 測試用：一開始就當作已按過「記錄」，顯示所有欄位錯誤。 */
  initialSubmitted?: boolean;
}) {
  const scope = useId();
  const [todayValue] = useState(() => today ?? todayInTaipei());
  const [form, setForm] = useState<NoticeRecordForm>(() => emptyNoticeRecordForm(todayValue));
  const [touched, setTouched] = useState<ReadonlySet<NoticeRecordField>>(new Set());
  const [submitted, setSubmitted] = useState(initialSubmitted);
  const fileRef = useRef<HTMLInputElement>(null);

  const errors = validateNoticeRecord(form, todayValue);
  const shown = (field: NoticeRecordField): string | undefined => (submitted || touched.has(field) ? errors[field] : undefined);
  const touch = (field: NoticeRecordField) => setTouched((prev) => new Set(prev).add(field));
  const idOf = (field: NoticeRecordField) => `${scope}-notice-${field}`;
  const set = <K extends keyof NoticeRecordForm>(field: K, value: NoticeRecordForm[K]) => setForm((f) => ({ ...f, [field]: value }));
  const aria = (field: NoticeRecordField, hint: boolean) => noticeRecordAriaProps(idOf(field), shown(field), hint);

  const submit = async () => {
    setSubmitted(true);
    const found = validateNoticeRecord(form, todayValue);
    if (hasNoticeRecordErrors(found)) {
      const first = firstNoticeRecordError(found);
      if (first) window.setTimeout(() => document.getElementById(idOf(first))?.focus(), 0);
      return;
    }
    if (await record.onSubmit(toNoticeRecordFormData(form))) onDone();
  };

  const clearFile = () => {
    if (fileRef.current) fileRef.current.value = '';
    set('evidence', null);
  };
  const noteLength = [...form.note.trim()].length;

  return (
    <form className={styles.recordForm} noValidate onSubmit={(e) => e.preventDefault()}>
      <Flex vertical gap="middle">
        <Alert type="info" showIcon title={OWNER_NOTICE_RECORD_TEXT.modalNotice} />
        {record.failure && <Alert type="error" showIcon title={record.failure} closable onClose={record.onDismissFailure} />}

        <div className={styles.field}>
          <label htmlFor={idOf('notifiedOn')} className={styles.fieldLabel}>
            {OWNER_NOTICE_RECORD_TEXT.notifiedOn}
          </label>
          <Input
            id={idOf('notifiedOn')}
            name="notifiedOn"
            type="date"
            max={todayValue}
            className={styles.dateInput}
            value={form.notifiedOn}
            status={shown('notifiedOn') ? 'error' : undefined}
            {...aria('notifiedOn', true)}
            onChange={(e) => set('notifiedOn', e.target.value)}
            onBlur={() => touch('notifiedOn')}
          />
          <Hint id={`${idOf('notifiedOn')}-hint`} text={OWNER_NOTICE_RECORD_TEXT.notifiedOnHint} />
          <FieldError id={`${idOf('notifiedOn')}-error`} text={shown('notifiedOn')} />
        </div>

        <div className={styles.field}>
          <label htmlFor={idOf('method')} className={styles.fieldLabel}>
            {OWNER_NOTICE_RECORD_TEXT.method}
          </label>
          <Select
            id={idOf('method')}
            className={styles.methodSelect}
            placeholder={OWNER_NOTICE_RECORD_TEXT.methodPlaceholder}
            value={form.method ?? undefined}
            status={shown('method') ? 'error' : undefined}
            {...aria('method', false)}
            options={NOTICE_METHODS.map((m) => ({ value: m, label: NOTICE_METHOD_LABELS[m] }))}
            onChange={(value) => {
              set('method', value);
              touch('method');
            }}
            onBlur={() => touch('method')}
          />
          <FieldError id={`${idOf('method')}-error`} text={shown('method')} />
        </div>

        <div className={styles.field}>
          <label htmlFor={idOf('note')} className={styles.fieldLabel}>
            {OWNER_NOTICE_RECORD_TEXT.note}
          </label>
          <Input.TextArea
            id={idOf('note')}
            name="note"
            rows={3}
            value={form.note}
            status={shown('note') ? 'error' : undefined}
            {...aria('note', true)}
            onChange={(e) => set('note', e.target.value)}
            onBlur={() => touch('note')}
          />
          <Hint id={`${idOf('note')}-hint`} text={OWNER_NOTICE_RECORD_TEXT.noteHint} />
          <span className={`${styles.counter} type-caption`}>{OWNER_NOTICE_RECORD_TEXT.noteCounter(noteLength, NOTICE_RECORD_NOTE_MAX)}</span>
          <FieldError id={`${idOf('note')}-error`} text={shown('note')} />
        </div>

        <div className={styles.field}>
          <label htmlFor={idOf('evidence')} className={styles.fieldLabel}>
            {OWNER_NOTICE_RECORD_TEXT.evidence}
          </label>
          <div className={styles.fileRow}>
            <input
              ref={fileRef}
              id={idOf('evidence')}
              name="evidence"
              type="file"
              accept="application/pdf"
              className={styles.fileInput}
              {...aria('evidence', true)}
              onChange={(e) => {
                set('evidence', e.target.files?.[0] ?? null);
                touch('evidence');
              }}
            />
            {form.evidence && (
              <Button type="link" size="small" onClick={clearFile}>
                {OWNER_NOTICE_RECORD_TEXT.evidenceRemove}
              </Button>
            )}
          </div>
          <Hint id={`${idOf('evidence')}-hint`} text={OWNER_NOTICE_RECORD_TEXT.evidenceHint} />
          <FieldError id={`${idOf('evidence')}-error`} text={shown('evidence')} />
        </div>

        <p className={`${styles.confirmNote} type-caption`}>{OWNER_NOTICE_RECORD_TEXT.confirmNote}</p>

        <div className={styles.recordActions}>
          <Button onClick={onCancel} disabled={record.busy}>
            {OWNER_NOTICE_RECORD_TEXT.cancel}
          </Button>
          <Button type="primary" loading={record.busy} onClick={() => void submit()}>
            {OWNER_NOTICE_RECORD_TEXT.ok}
          </Button>
        </div>
      </Flex>
    </form>
  );
}

function FieldError({ id, text }: { id: string; text: string | undefined }) {
  if (!text) return null;
  return (
    <span id={id} className={`${styles.fieldError} type-caption`}>
      {text}
    </span>
  );
}

function Hint({ id, text }: { id: string; text: string }) {
  return (
    <span id={id} className={`${styles.fieldHint} type-caption`}>
      {text}
    </span>
  );
}
