// 表單的欄位：一般欄位與日期欄位。
// 日期不用瀏覽器內建的日期輸入框顯示：它跟著瀏覽器語言變成月／日／年。這裡用文字框固定寫年-月-日，旁邊的按鈕開瀏覽器內建的月曆。
import { useRef, type ComponentProps, type ReactNode } from 'react';
import { CalendarIcon } from 'lucide-react';
import { Button } from '@/components/reui/official/ui/button';
import { Field, FieldDescription, FieldError, FieldLabel } from '@/components/reui/official/ui/field';
import { Input } from '@/components/reui/official/ui/input';

type OneFieldProps = { id: string; label: string; error?: string; hint?: string; after?: ReactNode } & ComponentProps<typeof Input>;

export function OneField({ id, label, error, hint, after, ...input }: OneFieldProps) {
  const described = error ? `${id}-error` : hint ? `${id}-hint` : undefined;
  const box = <Input id={id} name={id} aria-invalid={error ? true : undefined} aria-required aria-describedby={described} autoComplete="off" {...input} />;
  return (
    <Field data-invalid={error ? true : undefined}>
      <FieldLabel htmlFor={id}>{label}</FieldLabel>
      {after ? (
        <div className="flex items-center gap-2">
          {box}
          {after}
        </div>
      ) : (
        box
      )}
      {hint && !error && <FieldDescription id={`${id}-hint`}>{hint}</FieldDescription>}
      {error && <FieldError id={`${id}-error`}>{error}</FieldError>}
    </Field>
  );
}

/** 把 2027/2/10、20270210、2027年2月10日 都整理成 2027-02-10。看不懂或沒有這一天時回空字串。 */
export function toDate(text: string): string {
  const m = text
    .normalize('NFKC')
    .trim()
    .match(/^((?:19|20|21)\d\d)(?:[-/.年]\s*(\d{1,2})[-/.月]\s*(\d{1,2})日?|(\d\d)(\d\d))$/);
  if (!m) return '';
  const iso = `${m[1]}-${(m[2] ?? m[4]).padStart(2, '0')}-${(m[3] ?? m[5]).padStart(2, '0')}`;
  const day = new Date(`${iso}T00:00:00Z`);
  return !Number.isNaN(day.getTime()) && day.toISOString().startsWith(iso) ? iso : '';
}
export const BAD_DATE = '日期看不懂，或沒有這一天。請照年-月-日填，例如 2027-02-10。';

export function DateField({ value, onText, onDone, ...rest }: Omit<OneFieldProps, 'value' | 'onChange' | 'onBlur' | 'after' | 'type'> & { value: string; onText: (text: string) => void; onDone: (date: string) => void }) {
  const calendar = useRef<HTMLInputElement>(null);
  return (
    <OneField
      {...rest}
      value={value}
      placeholder="年-月-日"
      className="tabular-nums"
      onChange={(e) => onText(e.target.value)}
      onBlur={() => onDone(toDate(value) || value)}
      after={
        <div className="relative shrink-0">
          <input ref={calendar} type="date" tabIndex={-1} aria-hidden="true" className="pointer-events-none absolute inset-0 size-full opacity-0" value={toDate(value)} onChange={(e) => e.target.value && onDone(e.target.value)} />
          <Button type="button" size="icon" variant="outline" aria-label={`打開月曆選${rest.label}`} onClick={() => calendar.current?.showPicker()}>
            <CalendarIcon />
          </Button>
        </div>
      }
    />
  );
}
