import type { ComponentProps, Ref } from 'react';
import { Field, FieldDescription, FieldError, FieldLabel } from '@/components/reui/official/ui/field';
import { Input } from '@/components/reui/official/ui/input';

// 登入與第一次登入的欄位（#1520）：官方 Field 加 Input。標籤一直看得到；錯誤用 aria-describedby 關聯到輸入框，欄位帶 aria-invalid（官方 forms 規則）。
// 錯誤在送出或離開欄位時才出現，不在輸入中途報錯。必填由 aria-required 告知，標籤前不放星號（這兩個畫面的欄位都是必填，星號只是雜訊）。

export function fieldIds(id: string) {
  return { error: `${id}-error`, description: `${id}-description` };
}

export default function AuthField({
  id,
  label,
  error,
  description,
  inputRef,
  ...input
}: Omit<ComponentProps<'input'>, 'id' | 'ref'> & {
  id: string;
  label: string;
  error?: string | null;
  description?: string;
  inputRef?: Ref<HTMLInputElement>;
}) {
  const ids = fieldIds(id);
  const describedBy = [error ? ids.error : null, description ? ids.description : null].filter(Boolean).join(' ') || undefined;
  return (
    <Field data-invalid={error ? true : undefined}>
      <FieldLabel htmlFor={id}>{label}</FieldLabel>
      <Input id={id} name={id} ref={inputRef} aria-required="true" aria-invalid={error ? true : undefined} aria-describedby={describedBy} {...input} />
      {description && <FieldDescription id={ids.description}>{description}</FieldDescription>}
      {error && <FieldError id={ids.error}>{error}</FieldError>}
    </Field>
  );
}
