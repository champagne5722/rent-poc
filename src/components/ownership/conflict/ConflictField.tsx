import type { ReactNode } from 'react';
import styles from './Conflict.module.css';

// 個案畫面的表單欄位外框（MIL-225 畫面段二）。每個輸入都有 label，說明與錯誤用 aria-describedby 關聯到輸入。
// 單一輸入用 label 加 htmlFor。一組選項（radio）用 fieldset 加 legend，aria-describedby 放在 fieldset。
// 錯誤用文字說明，不只靠顏色。外框只排版，不畫外觀。

export const errorIdOf = (id: string): string => `${id}-error`;
export const hintIdOf = (id: string): string => `${id}-hint`;

/** 輸入要引用的說明 id。沒有說明與錯誤時回 undefined，不留空的 aria-describedby。 */
export function describedBy(id: string, parts: { error?: string | null; hint?: string | null }): string | undefined {
  const ids = [parts.hint ? hintIdOf(id) : null, parts.error ? errorIdOf(id) : null].filter((x): x is string => x !== null);
  return ids.length > 0 ? ids.join(' ') : undefined;
}

interface FieldProps {
  /** 輸入（或 fieldset）的 id。錯誤與說明的 id 由它推出。 */
  id: string;
  label: ReactNode;
  error?: string | null;
  hint?: string | null;
  /** 一組選項。用 fieldset 與 legend，id 放在 fieldset。 */
  group?: boolean;
  className?: string;
  children: ReactNode;
}

export default function ConflictField({ id, label, error = null, hint = null, group = false, className, children }: FieldProps) {
  const extras = (
    <>
      {hint && (
        <p id={hintIdOf(id)} className={`${styles.hint} type-caption`}>
          {hint}
        </p>
      )}
      {error && (
        <p id={errorIdOf(id)} className={styles.error}>
          {error}
        </p>
      )}
    </>
  );
  const classes = [styles.field, className].filter(Boolean).join(' ');
  if (group) {
    return (
      <fieldset id={id} className={classes} aria-describedby={describedBy(id, { error, hint })} aria-invalid={error ? true : undefined}>
        <legend className={styles.fieldLabel}>{label}</legend>
        {children}
        {extras}
      </fieldset>
    );
  }
  return (
    <div className={classes}>
      <label htmlFor={id} className={styles.fieldLabel}>
        {label}
      </label>
      {children}
      {extras}
    </div>
  );
}

/** 把焦點移到欄位。fieldset 移到第一個可聚焦的輸入。畫面沒有這個欄位時什麼都不做。 */
export function focusField(id: string): void {
  const el = document.getElementById(id);
  if (!el) return;
  const target = el.matches('fieldset') ? el.querySelector<HTMLElement>('input:not([disabled]), textarea, select') : el;
  target?.focus();
  target?.scrollIntoView({ block: 'center' });
}
