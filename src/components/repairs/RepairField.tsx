'use client';

import type { ReactNode } from 'react';
import { Input, Select } from 'antd';
import { errorId, fieldId } from '@/lib/repairs/form-state';
import styles from './repairs.module.css';

// 修繕表單的欄位元件（MIL-133 畫面段）。每個欄位有看得見的 label，錯誤文字用 aria-describedby 關聯，
// aria-invalid 與錯誤狀態同步。錯誤在送出之後才顯示，由呼叫端決定傳不傳 error。

interface BaseProps {
  scope: string;
  name: string;
  label: string;
  error?: string;
  hint?: string;
  required?: boolean;
}

const hintId = (scope: string, name: string): string => `${fieldId(scope, name)}-hint`;

function describedBy(props: Pick<BaseProps, 'scope' | 'name' | 'error' | 'hint'>): string | undefined {
  const ids = [props.hint ? hintId(props.scope, props.name) : null, props.error ? errorId(props.scope, props.name) : null].filter((v): v is string => v !== null);
  return ids.length > 0 ? ids.join(' ') : undefined;
}

function Frame({ scope, name, label, error, hint, required, children }: BaseProps & { children: ReactNode }) {
  return (
    <div className={styles.field}>
      <label htmlFor={fieldId(scope, name)} className={styles.fieldLabel}>
        {label}
        {required ? '（必填）' : ''}
      </label>
      {children}
      {hint && (
        <span id={hintId(scope, name)} className={`${styles.fieldHint} type-caption`}>
          {hint}
        </span>
      )}
      {error && (
        <span id={errorId(scope, name)} className={`${styles.fieldError} type-caption`}>
          {error}
        </span>
      )}
    </div>
  );
}

export interface TextFieldProps extends BaseProps {
  value: string;
  onChange: (value: string) => void;
  type?: 'text' | 'date';
  inputMode?: 'text' | 'numeric';
  suffix?: string;
  maxLength?: number;
  autoComplete?: string;
  /** 離開欄位時呼叫。承租人端的表單用它在離開欄位後才顯示錯誤。 */
  onBlur?: () => void;
}

export function TextField({ value, onChange, onBlur, type = 'text', inputMode, suffix, maxLength, autoComplete = 'off', ...base }: TextFieldProps) {
  return (
    <Frame {...base}>
      <Input
        id={fieldId(base.scope, base.name)}
        name={base.name}
        type={type}
        inputMode={inputMode}
        suffix={suffix}
        maxLength={maxLength}
        autoComplete={autoComplete}
        value={value}
        status={base.error ? 'error' : undefined}
        aria-invalid={base.error ? true : undefined}
        aria-describedby={describedBy(base)}
        onChange={(e) => onChange(e.target.value)}
        onBlur={onBlur}
      />
    </Frame>
  );
}

export interface TextAreaFieldProps extends BaseProps {
  value: string;
  onChange: (value: string) => void;
  rows?: number;
  /** 離開欄位時呼叫。 */
  onBlur?: () => void;
}

export function TextAreaField({ value, onChange, onBlur, rows = 3, ...base }: TextAreaFieldProps) {
  return (
    <Frame {...base}>
      <Input.TextArea
        id={fieldId(base.scope, base.name)}
        name={base.name}
        rows={rows}
        value={value}
        status={base.error ? 'error' : undefined}
        aria-invalid={base.error ? true : undefined}
        aria-describedby={describedBy(base)}
        onChange={(e) => onChange(e.target.value)}
        onBlur={onBlur}
      />
    </Frame>
  );
}

export interface SelectFieldProps extends BaseProps {
  value: string;
  onChange: (value: string) => void;
  options: readonly { value: string; label: string }[];
  /** 有值時，選項最前面多一個空值的選項（例如「不指定」）。 */
  emptyLabel?: string;
}

export function SelectField({ value, onChange, options, emptyLabel, ...base }: SelectFieldProps) {
  const all = emptyLabel ? [{ value: '', label: emptyLabel }, ...options] : [...options];
  return (
    <Frame {...base}>
      <Select
        id={fieldId(base.scope, base.name)}
        value={value === '' && !emptyLabel ? undefined : value}
        placeholder={emptyLabel ? undefined : '請選擇'}
        status={base.error ? 'error' : undefined}
        aria-invalid={base.error ? true : undefined}
        aria-describedby={describedBy(base)}
        options={all}
        onChange={(next: string) => onChange(next)}
      />
    </Frame>
  );
}

/**
 * 表單外框。保留原生的送出按鈕（子孫裡 htmlType="submit" 的按鈕），Enter 送出前先檢查輸入法組字。
 * 組字中按 Enter 是選字，不是送出（isComposing 為 true，Safari 另外是 keyCode 229）。
 */
export function RepairForm({ onSubmit, children }: { onSubmit: () => void; children: ReactNode }) {
  return (
    <form
      noValidate
      className={styles.form}
      onSubmit={(e) => {
        e.preventDefault();
        onSubmit();
      }}
      onKeyDown={(e) => {
        if (e.key === 'Enter' && e.target instanceof HTMLInputElement && (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229)) e.preventDefault();
      }}
    >
      {children}
    </form>
  );
}

/** 錯誤摘要：長表單送出失敗時顯示在頂端。每項是欄位的錯誤文字。 */
export function ErrorList({ lines }: { lines: readonly string[] }) {
  return (
    <ul className={styles.errorSummary}>
      {lines.map((line) => (
        <li key={line}>{line}</li>
      ))}
    </ul>
  );
}
