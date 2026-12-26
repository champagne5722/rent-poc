import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from '@/components/reui/official/ui/field';
import { Input } from '@/components/reui/official/ui/input';
import { Textarea } from '@/components/reui/official/ui/textarea';
import { MANDATOR_CONTACT_FIELD_HINTS, MANDATOR_CONTACT_FIELD_LABELS } from '@/lib/labels/mandator-contact-labels';
import { MANDATOR_CONTACT_KEYS, type MandatorContact, type MandatorContactKey } from '@/lib/mandator-contact-rules';
import type { ContactErrors } from './screen-types';

// 屋主自己填的三個欄位（MIL-265）：戶籍地址、通訊地址、聯絡電話。確認頁與補填頁共用，官方元件的版本（#1537）。
// 欄位名稱、提示與規則和委託人本人登入填寫的相同（mandator-contact-labels.ts、mandator-contact-rules.ts）。
// 只畫欄位，不持有狀態：值與錯誤由呼叫端的 reducer 管。地址與電話不寫進 console、網址或標題。
// 標籤一直看得到；提示與錯誤都用 aria-describedby 關聯到欄位；必填用 aria-required 告知，標籤前的星號只給眼睛看。

const fieldId = (key: MandatorContactKey) => `proxy-contact-${key}`;
const hintId = (key: MandatorContactKey) => `proxy-contact-hint-${key}`;
const errorId = (key: MandatorContactKey) => `proxy-contact-error-${key}`;

/** 送出失敗後，把焦點移到第一個有錯誤的欄位（前端指引 F9）。等畫面換上錯誤之後再移。 */
export function focusFirstContactError(errors: ContactErrors): void {
  const first = MANDATOR_CONTACT_KEYS.find((key) => errors[key]);
  if (!first) return;
  requestAnimationFrame(() => document.getElementById(fieldId(first))?.focus());
}

const AUTO_COMPLETE: Record<MandatorContactKey, string> = {
  registeredAddress: 'street-address',
  mailingAddress: 'street-address',
  phone: 'tel',
};

interface Props {
  title: string;
  intro: string;
  contact: MandatorContact;
  errors: ContactErrors;
  disabled: boolean;
  onChange: (key: MandatorContactKey, value: string) => void;
  /** 離開欄位時檢查這一欄（前端指引 F8）。 */
  onBlur: (key: MandatorContactKey) => void;
}

export default function ProxyContactFields({ title, intro, contact, errors, disabled, onChange, onBlur }: Props) {
  return (
    <section aria-labelledby="proxy-contact-title" className="flex flex-col gap-3">
      <h2 id="proxy-contact-title" className="text-base font-medium">
        {title}
      </h2>
      <p className="min-w-0 break-words">{intro}</p>
      <FieldGroup>
        {MANDATOR_CONTACT_KEYS.map((key) => {
          const error = errors[key];
          const common = {
            id: fieldId(key),
            name: key,
            autoComplete: AUTO_COMPLETE[key],
            value: contact[key],
            disabled,
            'aria-required': true as const,
            'aria-invalid': error ? (true as const) : undefined,
            'aria-describedby': [error ? errorId(key) : null, hintId(key)].filter(Boolean).join(' '),
            onBlur: () => onBlur(key),
          };
          return (
            <Field key={key} data-invalid={error ? true : undefined}>
              <FieldLabel htmlFor={fieldId(key)}>
                <span aria-hidden className="text-destructive">
                  *
                </span>
                {MANDATOR_CONTACT_FIELD_LABELS[key]}
              </FieldLabel>
              {key === 'phone' ? (
                <Input {...common} type="tel" inputMode="tel" className="min-h-11" onChange={(event) => onChange(key, event.target.value)} />
              ) : (
                <Textarea {...common} rows={2} className="min-h-16" onChange={(event) => onChange(key, event.target.value)} />
              )}
              <FieldDescription id={hintId(key)} className="min-w-0 break-words">
                {MANDATOR_CONTACT_FIELD_HINTS[key]}
              </FieldDescription>
              {error && (
                <FieldError id={errorId(key)} className="min-w-0 break-words">
                  {error}
                </FieldError>
              )}
            </Field>
          );
        })}
      </FieldGroup>
    </section>
  );
}
