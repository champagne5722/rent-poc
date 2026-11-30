import { Flex, Form, Input, Typography } from 'antd';
import { MANDATOR_CONTACT_FIELD_HINTS, MANDATOR_CONTACT_FIELD_LABELS } from '@/lib/labels/mandator-contact-labels';
import { MANDATOR_CONTACT_KEYS, type MandatorContact, type MandatorContactKey } from '@/lib/mandator-contact-rules';

// 屋主自己填的三個欄位（MIL-265）：戶籍地址、通訊地址、聯絡電話。確認頁與補填頁共用。
// 欄位名稱、提示與規則和委託人本人登入填寫的相同（mandator-contact-labels.ts、mandator-contact-rules.ts）。
// 只畫欄位，不持有狀態：值與錯誤由呼叫端的 reducer 管。地址與電話不寫進 console、網址或標題。

export type ContactErrors = Partial<Record<MandatorContactKey, string>>;

export const emptyContact = (): MandatorContact => ({ registeredAddress: '', mailingAddress: '', phone: '' });

const fieldId = (key: MandatorContactKey) => `proxy-contact-${key}`;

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
    <section aria-labelledby="proxy-contact-title">
      <Flex vertical gap="small">
        <h2 id="proxy-contact-title" className="type-section-title">
          {title}
        </h2>
        <Typography.Paragraph>{intro}</Typography.Paragraph>
        <Form layout="vertical" component="div" disabled={disabled}>
          {MANDATOR_CONTACT_KEYS.map((key) => (
            <Form.Item
              key={key}
              label={MANDATOR_CONTACT_FIELD_LABELS[key]}
              htmlFor={fieldId(key)}
              extra={MANDATOR_CONTACT_FIELD_HINTS[key]}
              required
              validateStatus={errors[key] ? 'error' : undefined}
            >
              {key === 'phone' ? (
                <Input
                  id={fieldId(key)}
                  type="tel"
                  inputMode="tel"
                  size="large"
                  autoComplete={AUTO_COMPLETE[key]}
                  value={contact[key]}
                  aria-invalid={errors[key] ? true : undefined}
                  aria-describedby={errors[key] ? `proxy-contact-error-${key}` : undefined}
                  onChange={(event) => onChange(key, event.target.value)}
                  onBlur={() => onBlur(key)}
                />
              ) : (
                <Input.TextArea
                  id={fieldId(key)}
                  autoSize={{ minRows: 2, maxRows: 4 }}
                  autoComplete={AUTO_COMPLETE[key]}
                  value={contact[key]}
                  aria-invalid={errors[key] ? true : undefined}
                  aria-describedby={errors[key] ? `proxy-contact-error-${key}` : undefined}
                  onChange={(event) => onChange(key, event.target.value)}
                  onBlur={() => onBlur(key)}
                />
              )}
              {errors[key] && (
                <Typography.Text type="danger" id={`proxy-contact-error-${key}`} role="alert">
                  {errors[key]}
                </Typography.Text>
              )}
            </Form.Item>
          ))}
        </Form>
      </Flex>
    </section>
  );
}
