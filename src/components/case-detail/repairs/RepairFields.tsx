'use client';

import type { ReactNode } from 'react';
import { Field, FieldDescription, FieldError, FieldLabel } from '@/components/reui/ui/field';
import { Input } from '@/components/reui/ui/input';
import { NativeSelect, NativeSelectOption } from '@/components/reui/ui/native-select';
import { Textarea } from '@/components/reui/ui/textarea';
import { errorProps } from '@/components/field-error';
import { errorId, fieldId } from '@/components/repairs/form-state';

// 修繕表單的欄位：ReUI 的 Field、Input、Textarea、NativeSelect 組合，錯誤用 aria-invalid 與 aria-describedby 連到欄位（usability-baseline）。

interface BaseProps {
  scope: string;
  name: string;
  label: string;
  required?: boolean;
  hint?: ReactNode;
  error?: string;
}

function Shell({ scope, name, label, required, hint, error, children }: BaseProps & { children: ReactNode }) {
  return (
    <Field data-invalid={error ? true : undefined}>
      <FieldLabel htmlFor={fieldId(scope, name)}>
        {label}
        {required && <span aria-hidden="true"> *</span>}
      </FieldLabel>
      {children}
      {hint && <FieldDescription>{hint}</FieldDescription>}
      {error && <FieldError id={errorId(scope, name)}>{error}</FieldError>}
    </Field>
  );
}

export function TextRow(props: BaseProps & { value: string; onChange: (v: string) => void; type?: 'text' | 'date'; inputMode?: 'numeric'; suffix?: string }) {
  const { scope, name, value, onChange, type = 'text', inputMode, required, error } = props;
  return (
    <Shell {...props}>
      <Input id={fieldId(scope, name)} name={name} type={type} inputMode={inputMode} value={value} autoComplete="off" aria-required={required || undefined} {...errorProps(!!error, errorId(scope, name))} onChange={(e) => onChange(e.target.value)} />
    </Shell>
  );
}

export function AreaRow(props: BaseProps & { value: string; onChange: (v: string) => void; rows?: number }) {
  const { scope, name, value, onChange, rows = 3, required, error } = props;
  return (
    <Shell {...props}>
      <Textarea id={fieldId(scope, name)} name={name} rows={rows} value={value} autoComplete="off" aria-required={required || undefined} {...errorProps(!!error, errorId(scope, name))} onChange={(e) => onChange(e.target.value)} />
    </Shell>
  );
}

export function SelectRow(props: BaseProps & { value: string; onChange: (v: string) => void; options: readonly { value: string; label: string }[]; emptyLabel?: string }) {
  const { scope, name, value, onChange, options, emptyLabel = '請選擇', required, error } = props;
  return (
    <Shell {...props}>
      <NativeSelect id={fieldId(scope, name)} name={name} value={value} aria-required={required || undefined} {...errorProps(!!error, errorId(scope, name))} onChange={(e) => onChange(e.target.value)}>
        <NativeSelectOption value="">{emptyLabel}</NativeSelectOption>
        {options.map((o) => (
          <NativeSelectOption key={o.value} value={o.value}>
            {o.label}
          </NativeSelectOption>
        ))}
      </NativeSelect>
    </Shell>
  );
}
