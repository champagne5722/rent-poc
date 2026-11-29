'use client';

import { useId, useRef, useState } from 'react';
import { App as AntApp, Alert, Button, Flex, Input, Select, type GetRef } from 'antd';
import type { InspectionView } from '@/lib/inspection-records/types';
import { DEMAND_METHODS } from '@/lib/inspection-records/types';
import { DEMAND_METHOD_LABELS, MOVE_OUT_TEXT } from '@/lib/labels/inspection-labels';
import {
  demandAriaProps,
  emptyDemandForm,
  firstDemandError,
  hasDemandErrors,
  todayInTaipei,
  toDemandBody,
  validateDemand,
  type DemandErrors,
  type DemandField,
  type DemandForm,
} from './demand-form';
import { addDemandNotice } from './inspection-api';
import styles from './inspection.module.css';

// 記催告的表單（MIL-136 畫面段）。條例第 12 條第 1 項：一方未會同，他方定相當期限催告。
// 所定期限沒有預設值。表單旁寫「所定期限由你決定。平台不判斷期限是否相當。」，不顯示建議的天數。
// 欄位錯誤在離開欄位或按下按鈕後才顯示，並用 aria-describedby 關聯。伺服器仍是最後一道檢查。

export interface DemandNoticeFormProps {
  caseId: string;
  inspectionId: string;
  /** 記錄成功後，通知上層換成新的資料。 */
  onChanged: (view: InspectionView) => void;
  /** 測試用：指定台北時間的今天。沒有指定時用現在。 */
  today?: string;
}

export default function DemandNoticeForm({ caseId, inspectionId, onChanged, today }: DemandNoticeFormProps) {
  const { message } = AntApp.useApp();
  const scope = useId();
  const [todayValue] = useState(() => today ?? todayInTaipei());
  const [form, setForm] = useState<DemandForm>(() => emptyDemandForm(todayValue));
  const [touched, setTouched] = useState<ReadonlySet<DemandField>>(new Set());
  const [submitted, setSubmitted] = useState(false);
  const [busy, setBusy] = useState(false);
  const [serverError, setServerError] = useState<string | null>(null);
  const methodRef = useRef<GetRef<typeof Select>>(null);

  const errors: DemandErrors = validateDemand(form, todayValue);
  const shown = (field: DemandField): string | undefined => (submitted || touched.has(field) ? errors[field] : undefined);
  const touch = (field: DemandField) => setTouched((prev) => new Set(prev).add(field));
  const idOf = (field: DemandField) => `${scope}-demand-${field}`;
  const describedBy = (field: DemandField, hint: boolean) => demandAriaProps(idOf(field), shown(field), hint)['aria-describedby'];
  const set = <K extends keyof DemandForm>(field: K, value: DemandForm[K]) => setForm((f) => ({ ...f, [field]: value }));

  const onSubmit = async () => {
    setServerError(null);
    setSubmitted(true);
    const found = validateDemand(form, todayValue);
    if (hasDemandErrors(found)) {
      const first = firstDemandError(found);
      if (first === 'method') window.setTimeout(() => methodRef.current?.focus(), 0);
      else if (first) window.setTimeout(() => document.getElementById(idOf(first))?.focus(), 0);
      return;
    }
    setBusy(true);
    try {
      const result = await addDemandNotice(caseId, inspectionId, toDemandBody(form));
      if (!result.ok) {
        setServerError(result.message);
        return;
      }
      message.success(MOVE_OUT_TEXT.demandAdded);
      setForm(emptyDemandForm(todayValue));
      setTouched(new Set());
      setSubmitted(false);
      onChanged(result.data.view);
    } finally {
      setBusy(false);
    }
  };

  return (
    <form
      className={styles.noticeForm}
      aria-labelledby={`${scope}-demand-title`}
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        void onSubmit();
      }}
    >
      <Flex vertical gap="middle">
        <h4 id={`${scope}-demand-title`} className={`${styles.compareSubtitle} type-body`}>
          {MOVE_OUT_TEXT.demandFormTitle}
        </h4>
        {serverError && <Alert type="error" showIcon title={serverError} closable onClose={() => setServerError(null)} />}

        <div className={styles.dateGrid}>
          <div className={styles.field}>
            <label htmlFor={idOf('noticedOn')} className={styles.fieldLabel}>
              {MOVE_OUT_TEXT.demandNoticedOn}
            </label>
            <Input
              id={idOf('noticedOn')}
              name="noticedOn"
              type="date"
              max={todayValue}
              value={form.noticedOn}
              status={shown('noticedOn') ? 'error' : undefined}
              aria-invalid={shown('noticedOn') ? true : undefined}
              aria-describedby={describedBy('noticedOn', true)}
              onChange={(e) => set('noticedOn', e.target.value)}
              onBlur={() => touch('noticedOn')}
            />
            <Hint id={`${idOf('noticedOn')}-hint`} text={MOVE_OUT_TEXT.demandNoticedHint} />
            <FieldError id={`${idOf('noticedOn')}-error`} text={shown('noticedOn')} />
          </div>
          <div className={styles.field}>
            <label htmlFor={idOf('deadlineOn')} className={styles.fieldLabel}>
              {MOVE_OUT_TEXT.demandDeadlineOn}
            </label>
            <Input
              id={idOf('deadlineOn')}
              name="deadlineOn"
              type="date"
              min={nextDay(todayValue)}
              value={form.deadlineOn}
              status={shown('deadlineOn') ? 'error' : undefined}
              aria-invalid={shown('deadlineOn') ? true : undefined}
              aria-describedby={describedBy('deadlineOn', true)}
              onChange={(e) => set('deadlineOn', e.target.value)}
              onBlur={() => touch('deadlineOn')}
            />
            <Hint id={`${idOf('deadlineOn')}-hint`} text={MOVE_OUT_TEXT.demandDeadlineHint} />
            <FieldError id={`${idOf('deadlineOn')}-error`} text={shown('deadlineOn')} />
          </div>
        </div>

        <div className={styles.field}>
          <label htmlFor={idOf('method')} className={styles.fieldLabel}>
            {MOVE_OUT_TEXT.demandMethod}
          </label>
          <Select
            ref={methodRef}
            id={idOf('method')}
            aria-invalid={demandAriaProps(idOf('method'), shown('method'), false)['aria-invalid']}
            aria-describedby={describedBy('method', false)}
            value={form.method === '' ? undefined : form.method}
            placeholder={MOVE_OUT_TEXT.demandMethodPlaceholder}
            status={shown('method') ? 'error' : undefined}
            options={DEMAND_METHODS.map((m) => ({ value: m, label: DEMAND_METHOD_LABELS[m] }))}
            onChange={(value) => set('method', value)}
            onBlur={() => touch('method')}
          />
          <FieldError id={`${idOf('method')}-error`} text={shown('method')} />
        </div>

        <div className={styles.field}>
          <label htmlFor={idOf('content')} className={styles.fieldLabel}>
            {MOVE_OUT_TEXT.demandContent}
          </label>
          <Input.TextArea
            id={idOf('content')}
            name="content"
            rows={4}
            maxLength={2000}
            value={form.content}
            status={shown('content') ? 'error' : undefined}
            aria-invalid={shown('content') ? true : undefined}
            aria-describedby={describedBy('content', false)}
            onChange={(e) => set('content', e.target.value)}
            onBlur={() => touch('content')}
          />
          <FieldError id={`${idOf('content')}-error`} text={shown('content')} />
        </div>

        <div>
          <Button type="primary" htmlType="submit" loading={busy}>
            {MOVE_OUT_TEXT.demandSubmit}
          </Button>
        </div>
      </Flex>
    </form>
  );
}

/** 隔天，YYYY-MM-DD。所定期限必須在今天之後，日期欄位的 min 用它。 */
function nextDay(date: string): string {
  const [y, m, d] = date.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + 1)).toISOString().slice(0, 10);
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
