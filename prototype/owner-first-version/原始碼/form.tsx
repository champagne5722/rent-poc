// 表單只有一種寫法：欄位用資料定義，對話框和整頁共用同一個檢查與錯誤顯示。
import { useRef, useState, type ReactNode } from 'react';
import { PaperclipIcon, XIcon } from 'lucide-react';
import { Alert, AlertTitle } from '@/components/reui/official/ui/alert';
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/reui/official/ui/alert-dialog';
import { Button } from '@/components/reui/official/ui/button';
import { Checkbox } from '@/components/reui/official/ui/checkbox';
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/reui/official/ui/dialog';
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel, FieldLegend, FieldSeparator, FieldSet } from '@/components/reui/official/ui/field';
import { Item, ItemContent, ItemDescription, ItemGroup, ItemTitle } from '@/components/reui/official/ui/item';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/reui/official/ui/select';
import { BAD_DATE, DateField, OneField, toDate } from '../../asset-screens/原始碼/fields';
import { Basis } from './law';
import type { LawKey } from './laws';
import { amount, type Values } from './store';

export interface Option {
  value: string;
  label: string;
  note?: string;
  /** 不能選的原因。 */
  off?: string;
}
export interface FieldDef {
  id: string;
  label: string;
  kind: 'text' | 'email' | 'date' | 'money' | 'number' | 'select' | 'radio' | 'checks' | 'file';
  options?: readonly Option[];
  hint?: string | ((v: Values) => string | undefined);
  placeholder?: string;
  /** 可以不填。 */
  optional?: boolean;
  /** 金額可以是 0。 */
  zero?: boolean;
  /** 沒填時寫什麼。 */
  missing?: string;
  /** 和前後的欄位並排。 */
  half?: boolean;
  show?: (v: Values) => boolean;
}
export interface GroupDef {
  legend?: string;
  fields: readonly FieldDef[];
}
/** 日期欄位：進去之後第一次按，選取整個日期，直接打字會取代原本的。再按一次才放游標。和 asset-page-layouts 的修正相同。 */
function useRetype() {
  const fresh = useRef(false);
  return {
    onFocus: (e: React.FocusEvent<HTMLInputElement>) => {
      fresh.current = true;
      e.currentTarget.select();
    },
    onKeyDown: () => {
      fresh.current = false;
    },
    onMouseDown: (e: React.MouseEvent<HTMLInputElement>) => {
      if (fresh.current && document.activeElement === e.currentTarget) e.preventDefault();
    },
    onClick: (e: React.MouseEvent<HTMLInputElement>) => {
      const box = e.currentTarget;
      if (fresh.current && box.selectionStart === box.selectionEnd) box.select();
      fresh.current = false;
    },
  };
}
type Errors = Record<string, string>;
export type Check = (v: Values) => Errors;

const EMAIL = /^[^@\s,;]+@[^@\s,;]+\.[^@\s,;.]+$/;
const shown = (fields: readonly FieldDef[], v: Values) => fields.filter((f) => !f.show || f.show(v));

function errorsOf(fields: readonly FieldDef[], v: Values, check?: Check): Errors {
  const e: Errors = {};
  for (const f of shown(fields, v)) {
    const text = (v[f.id] ?? '').trim();
    if (!text) {
      if (!f.optional) e[f.id] = f.missing ?? (['select', 'radio', 'checks'].includes(f.kind) ? `還沒選${f.label}。` : f.kind === 'file' ? `還沒放${f.label}。` : `還沒填${f.label.replace(/（元）$/, '')}。`);
    } else if (f.kind === 'date' && !toDate(text)) e[f.id] = BAD_DATE;
    else if (f.kind === 'email' && !EMAIL.test(text)) e[f.id] = 'Email 格式不對，要像 name@example.com。';
    else if (f.kind === 'money' || f.kind === 'number') {
      const n = amount(text);
      if (!Number.isInteger(n) || n < 0 || (n === 0 && !f.zero)) e[f.id] = f.zero ? '請填數字，沒有就填 0。' : '請填大於 0 的整數。';
    }
  }
  // 欄位自己沒問題時，才看欄位之間對不對
  return { ...(check && Object.keys(e).length === 0 ? check(tidy(fields, v)) : check ? pick(check(tidy(fields, v)), e, v) : {}), ...e };
}
/** 還有欄位沒填好時，只留兩邊都已經填了的那些檢查。 */
const pick = (found: Errors, own: Errors, v: Values): Errors => Object.fromEntries(Object.entries(found).filter(([k, m]) => m && !own[k] && (v[k] ?? '').trim()));
/** 日期統一成年-月-日，去掉前後空格。 */
export const tidy = (fields: readonly FieldDef[], v: Values): Values => Object.fromEntries(Object.entries(v).map(([k, text]) => [k, fields.find((f) => f.id === k)?.kind === 'date' ? toDate(text) || text : text.trim()]));

function FileField({ f, value, error, onChange }: { f: FieldDef; value: string; error?: string; onChange: (text: string) => void }) {
  const input = useRef<HTMLInputElement>(null);
  const hint = typeof f.hint === 'string' ? f.hint : undefined;
  return (
    <Field data-invalid={error ? true : undefined}>
      <FieldLabel htmlFor={f.id}>
        {f.label}
        {f.optional && <span className="font-normal text-muted-foreground">（選填）</span>}
      </FieldLabel>
      <div className="flex items-center gap-2">
        {/* 只讀檔名，檔案不會離開這台電腦 */}
        <input ref={input} type="file" aria-label={f.label} tabIndex={-1} className="sr-only" onChange={(e) => e.target.files?.[0] && onChange(e.target.files[0].name)} />
        <Button id={f.id} type="button" variant="outline" aria-describedby={error ? `${f.id}-error` : undefined} onClick={() => input.current?.click()}>
          <PaperclipIcon data-icon="inline-start" />
          {value ? '換一個檔案' : '選檔案'}
        </Button>
        {value && (
          <>
            <span className="min-w-0 wrap-anywhere">{value}</span>
            <Button type="button" size="icon" variant="ghost" aria-label={`拿掉 ${value}`} onClick={() => onChange('')}>
              <XIcon />
            </Button>
          </>
        )}
      </div>
      {hint && !error && <FieldDescription>{hint}</FieldDescription>}
      {error && <FieldError id={`${f.id}-error`}>{error}</FieldError>}
    </Field>
  );
}

const CARD = 'cursor-pointer has-checked:border-primary has-checked:bg-muted/50 has-data-checked:border-primary has-data-checked:bg-muted/50 has-focus-visible:ring-3 has-focus-visible:ring-ring/30';
const OFF = 'cursor-not-allowed opacity-60';

function Choices({ f, value, error, onChange }: { f: FieldDef; value: string; error?: string; onChange: (text: string) => void }) {
  const many = f.kind === 'checks';
  const on = many ? value.split(',').filter(Boolean) : [value];
  return (
    <div className="flex flex-col gap-2">
      {/* 問題一定看得到，不能只給報讀軟體聽 */}
      <p id={`${f.id}-label`} className="text-sm font-medium">
        {f.label}
        {f.optional && <span className="font-normal text-muted-foreground">（選填）</span>}
      </p>
      <ItemGroup id={f.id} tabIndex={-1} role={many ? 'group' : 'radiogroup'} aria-labelledby={`${f.id}-label`} className="-mx-1 w-[calc(100%+0.5rem)] max-h-80 overflow-y-auto p-1 outline-none">
        {f.options!.map((o) => (
          <Item key={o.value} asChild size="sm" variant="outline" className={`shrink-0 ${o.off ? OFF : CARD}`}>
            <label>
              {many ? (
                <Checkbox aria-label={o.label} disabled={!!o.off} checked={on.includes(o.value)} onCheckedChange={(yes) => onChange(f.options!.map((x) => x.value).filter((x) => (x === o.value ? yes : on.includes(x))).join(','))} />
              ) : (
                <input type="radio" name={f.id} value={o.value} aria-label={o.label} disabled={!!o.off} checked={value === o.value} onChange={() => onChange(o.value)} className="size-4 accent-primary outline-none" />
              )}
              <ItemContent>
                <ItemTitle>{o.label}</ItemTitle>
                {(o.off ?? o.note) && <ItemDescription>{o.off ?? o.note}</ItemDescription>}
              </ItemContent>
            </label>
          </Item>
        ))}
      </ItemGroup>
      {error && <FieldError id={`${f.id}-error`}>{error}</FieldError>}
    </div>
  );
}

function OneInput({ f, v, error, onText, onDone }: { f: FieldDef; v: Values; error?: string; onText: (text: string) => void; onDone: (text: string) => void }) {
  const value = v[f.id] ?? '';
  const retype = useRetype();
  const hint = typeof f.hint === 'function' ? f.hint(v) : f.hint;
  const name = f.label + (f.optional ? '（選填）' : '');
  if (f.kind === 'file') return <FileField f={f} value={value} error={error} onChange={onText} />;
  if (f.kind === 'radio' || f.kind === 'checks') return <Choices f={f} value={value} error={error} onChange={onText} />;
  if (f.kind === 'date') return <DateField {...retype} id={f.id} label={name} value={value} error={error} hint={hint} onText={onText} onDone={onDone} />;
  if (f.kind === 'select')
    return (
      <Field data-invalid={error ? true : undefined}>
        <FieldLabel htmlFor={f.id}>{name}</FieldLabel>
        <Select value={value} onValueChange={onText}>
          <SelectTrigger id={f.id} aria-invalid={error ? true : undefined} aria-describedby={error ? `${f.id}-error` : undefined} className="w-full">
            <SelectValue placeholder={f.placeholder ?? '請選'} />
          </SelectTrigger>
          <SelectContent>
            {f.options!.map((o) => (
              <SelectItem key={o.value} value={o.value} disabled={!!o.off}>
                {o.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        {hint && !error && <FieldDescription>{hint}</FieldDescription>}
        {error && <FieldError id={`${f.id}-error`}>{error}</FieldError>}
      </Field>
    );
  const digits = f.kind === 'money' || f.kind === 'number';
  return <OneField id={f.id} label={name} aria-required={!f.optional} type={f.kind === 'email' ? 'email' : 'text'} inputMode={digits ? 'numeric' : undefined} className={digits ? 'tabular-nums' : undefined} placeholder={f.placeholder} hint={hint} value={value} error={error} onChange={(e) => onText(e.target.value)} onBlur={() => onDone(value)} />;
}

/** 表單的狀態：打字時只清掉改好的錯誤，離開欄位或送出時才出新的。 */
function useForm(fields: readonly FieldDef[], v: Values, setV: (v: Values) => void, check?: Check, fill?: (v: Values, changed: string) => Values) {
  const [errors, setErrors] = useState<Errors>({});
  const [failure, setFailure] = useState('');
  const change = (id: string, text: string, done: boolean) => {
    let next = { ...v, [id]: text };
    if (fill) next = fill(next, id);
    if (JSON.stringify(next) !== JSON.stringify(v)) {
      setV(next);
      setFailure('');
    }
    const now = errorsOf(fields, next, check);
    setErrors((prev) => Object.fromEntries([...new Set([...Object.keys(prev), ...(done && text.trim() ? [id] : [])])].filter((k) => now[k]).map((k) => [k, now[k]])));
  };
  const submit = (go: (v: Values) => string | void) => {
    const found = errorsOf(fields, v, check);
    setErrors(found);
    const first = shown(fields, v).find((f) => found[f.id]);
    if (first) {
      const el = document.getElementById(first.id);
      (el?.matches('[role=radiogroup], [role=group]') ? el.querySelector<HTMLElement>('input:not(:disabled), button:not(:disabled)') : el)?.focus();
      return;
    }
    setFailure(go(tidy(fields, v)) || '');
  };
  const row = (f: FieldDef) => <OneInput key={f.id} f={f} v={v} error={errors[f.id]} onText={(text) => change(f.id, text, !['text', 'email', 'date', 'money', 'number'].includes(f.kind))} onDone={(text) => change(f.id, text, true)} />;
  return { failure, submit, row };
}

/** 並排的欄位兩個一列。 */
function Rows({ fields, v, row }: { fields: readonly FieldDef[]; v: Values; row: (f: FieldDef) => ReactNode }) {
  const list = shown(fields, v);
  const out: ReactNode[] = [];
  for (let i = 0; i < list.length; i++) {
    if (list[i].half && list[i + 1]?.half) {
      out.push(
        <div key={list[i].id} className="grid grid-cols-1 items-start gap-4 sm:grid-cols-2">
          {row(list[i])}
          {row(list[++i])}
        </div>,
      );
    } else out.push(row(list[i]));
  }
  return <>{out}</>;
}

/** 開始或記下一件事的對話框。沒有欄位時是確認框。 */
export interface Ask {
  title: string;
  text: string;
  lines?: readonly string[];
  /** 依據哪些法律，收起來放在最下面。 */
  law?: readonly LawKey[];
  fields?: readonly FieldDef[];
  init?: Values;
  check?: Check;
  /** 改了一欄，跟著帶入別欄。 */
  fill?: (v: Values, changed: string) => Values;
  /** 送出那顆寫什麼。選項不同、做的事也不同時，跟著選項換。 */
  ok: string | ((v: Values) => string);
  cancel?: string;
  /** 只是看內容，沒有要做什麼。 */
  view?: boolean;
  /** 看內容時，左邊那顆按鈕要做的事。 */
  onCancel?: () => void;
  /** 回一句話表示擋下的原因。 */
  go: (v: Values) => string | void;
}
const Lines = ({ lines }: { lines?: readonly string[] }) =>
  lines?.length ? (
    <ul className="flex flex-col gap-1 text-sm">
      {lines.map((line) => (
        <li key={line} className="wrap-anywhere">
          {line.replace(/(\d) 元/g, '$1\u00a0元')}
        </li>
      ))}
    </ul>
  ) : null;
const Failure = ({ text }: { text: string }) =>
  text ? (
    <Alert variant="destructive">
      <AlertTitle className="line-clamp-none">{text}</AlertTitle>
    </Alert>
  ) : null;

export function AskDialog({ ask, onClose }: { ask: Ask; onClose: () => void }) {
  const fields = ask.fields ?? [];
  const [v, setV] = useState<Values>(ask.init ?? {});
  const ok = typeof ask.ok === 'string' ? ask.ok : ask.ok(v);
  const { failure, submit, row } = useForm(fields, v, setV, ask.check, ask.fill);
  // 關掉時焦點回到開它的那顆按鈕；按鈕已經不在時交給瀏覽器
  const [opener] = useState(() => document.activeElement as HTMLElement | null);
  const back = (e: Event) => {
    e.preventDefault();
    if (opener?.isConnected) opener.focus();
  };
  const send = () =>
    submit((values) => {
      const why = ask.go(values);
      if (!why) onClose();
      return why;
    });
  if (ask.view)
    return (
      <Dialog open onOpenChange={(open) => !open && onClose()}>
        <DialogContent showCloseButton={false} onCloseAutoFocus={back}>
          <DialogHeader>
            <DialogTitle className="wrap-anywhere">{ask.title}</DialogTitle>
            <DialogDescription className="wrap-anywhere">{ask.text}</DialogDescription>
          </DialogHeader>
          <Lines lines={ask.lines} />
          <Basis of={ask.law} />
          <DialogFooter>
            {ask.onCancel && (
              <Button
                variant="outline"
                onClick={() => {
                  ask.onCancel!();
                  onClose();
                }}
              >
                {ask.cancel}
              </Button>
            )}
            <Button onClick={onClose}>{ok}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    );
  if (!fields.length)
    return (
      <AlertDialog open onOpenChange={(open) => !open && onClose()}>
        <AlertDialogContent onCloseAutoFocus={back}>
          <AlertDialogHeader>
            <AlertDialogTitle className="wrap-anywhere">{ask.title}</AlertDialogTitle>
            <AlertDialogDescription className="wrap-anywhere">{ask.text}</AlertDialogDescription>
          </AlertDialogHeader>
          <Lines lines={ask.lines} />
          <Basis of={ask.law} />
          <Failure text={failure} />
          <AlertDialogFooter>
            <AlertDialogCancel>{ask.cancel ?? '先不要'}</AlertDialogCancel>
            <AlertDialogAction
              onClick={(e) => {
                e.preventDefault();
                send();
              }}
            >
              {ok}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    );
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent showCloseButton={false} onCloseAutoFocus={back}>
        <DialogHeader>
          <DialogTitle className="wrap-anywhere">{ask.title}</DialogTitle>
          <DialogDescription className="wrap-anywhere">{ask.text}</DialogDescription>
        </DialogHeader>
        <form
          noValidate
          className="flex flex-col gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            send();
          }}
        >
          <Lines lines={ask.lines} />
          <Rows fields={fields} v={v} row={row} />
          <Basis of={ask.law} />
          <Failure text={failure} />
          <DialogFooter>
            <DialogClose asChild>
              <Button type="button" variant="outline">
                {ask.cancel ?? '取消'}
              </Button>
            </DialogClose>
            <Button type="submit">{ok}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** 整頁的表單。內容跟著狀態走，離開再回來不用重填。 */
export function FormBody({ name, groups, value, onValue, check, fill, ok, cancel, go }: { name: string; groups: readonly GroupDef[]; value: Values; onValue: (v: Values) => void; check?: Check; fill?: (v: Values, changed: string) => Values; ok: string; cancel?: ReactNode; go: (v: Values) => string | void }) {
  const fields = groups.flatMap((g) => g.fields);
  const { failure, submit, row } = useForm(fields, value, onValue, check, fill);
  const list = groups.filter((g) => shown(g.fields, value).length);
  return (
    <form
      noValidate
      aria-label={name}
      className="flex flex-col gap-6"
      onSubmit={(e) => {
        e.preventDefault();
        submit(go);
      }}
    >
      <FieldGroup>
        {list.map((g, i) => (
          <div key={g.legend ?? i} className="contents">
            {i > 0 && <FieldSeparator />}
            <FieldSet>
              {g.legend && <FieldLegend>{g.legend}</FieldLegend>}
              <Rows fields={g.fields} v={value} row={row} />
            </FieldSet>
          </div>
        ))}
      </FieldGroup>
      <Failure text={failure} />
      <div data-slot="form-actions" className="flex flex-wrap gap-2">
        <Button type="submit">{ok}</Button>
        {cancel}
      </div>
    </form>
  );
}
