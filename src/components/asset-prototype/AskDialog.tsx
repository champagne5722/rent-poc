'use client';

import { useRef, useState, type ReactNode } from 'react';
import { Alert, AlertDescription } from '@/components/reui/official/ui/alert';
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/reui/official/ui/alert-dialog';
import { Button } from '@/components/reui/official/ui/button';
import { Checkbox } from '@/components/reui/official/ui/checkbox';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/reui/official/ui/dialog';
import { Field, FieldContent, FieldDescription, FieldError, FieldGroup, FieldLabel, FieldLegend, FieldSet } from '@/components/reui/official/ui/field';
import { Input } from '@/components/reui/official/ui/input';
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '@/components/reui/official/ui/select';
import { ToggleGroup, ToggleGroupItem } from '@/components/reui/official/ui/toggle-group';
import { errorsOf, shownFields, tidy } from '@/lib/design-system/prototype-asset/form';
import type { Values } from '@/lib/design-system/prototype-asset/store';
import type { Ask, Errors, FieldDef } from '@/lib/design-system/prototype-asset/ui';
import Basis from './Basis';

// 開始或記下一件事的對話框。沒有欄位時是官方的確認框（AlertDialog），有欄位或只是看內容時是官方的 Dialog。
// 欄位全部用官方元件：Field、Input、Select、Checkbox、ToggleGroup。樣式不另外寫。

const RESULT = '[data-result]';
const inputId = (id: string) => `ask-${id}`;
/** 打字的欄位：離開時才檢查。選的欄位選了就檢查。 */
const TYPED: readonly FieldDef['kind'][] = ['text', 'email', 'date', 'money', 'number'];

interface OneProps {
  f: FieldDef;
  v: Values;
  error?: string;
  onChange: (text: string) => void;
  onDone: () => void;
}

function Choices({ f, v, error, onChange }: OneProps) {
  const value = v[f.id] ?? '';
  const id = inputId(f.id);
  const options = f.options ?? [];
  const describedBy = error ? `${id}-error` : undefined;
  const legend = (
    <FieldLegend variant="label" id={`${id}-label`}>
      {f.label}
      {f.optional && '（選填）'}
    </FieldLegend>
  );
  if (f.kind === 'checks') {
    const on = value.split(',').filter(Boolean);
    return (
      <FieldSet data-invalid={error ? true : undefined}>
        {legend}
        <FieldGroup data-slot="checkbox-group">
          {options.map((o, i) => (
            <Field key={o.value} orientation="horizontal" data-disabled={o.off ? true : undefined}>
              <Checkbox id={i ? `${id}-${o.value}` : id} disabled={!!o.off} aria-invalid={error ? true : undefined} aria-describedby={describedBy} checked={on.includes(o.value)} onCheckedChange={(yes) => onChange(options.map((x) => x.value).filter((x) => (x === o.value ? yes === true : on.includes(x))).join(','))} />
              <FieldContent>
                <FieldLabel htmlFor={i ? `${id}-${o.value}` : id}>{o.label}</FieldLabel>
                {(o.off ?? o.note) && <FieldDescription>{o.off ?? o.note}</FieldDescription>}
              </FieldContent>
            </Field>
          ))}
        </FieldGroup>
        {error && <FieldError id={`${id}-error`}>{error}</FieldError>}
      </FieldSet>
    );
  }
  const notes = options.filter((o) => o.off ?? o.note);
  return (
    <FieldSet data-invalid={error ? true : undefined}>
      {legend}
      <Field>
        <ToggleGroup id={id} tabIndex={-1} type="single" variant="outline" orientation="vertical" spacing={0} aria-labelledby={`${id}-label`} aria-describedby={[describedBy, notes.length ? `${id}-notes` : undefined].filter(Boolean).join(' ') || undefined} value={value} onValueChange={(next) => next && onChange(next)}>
          {options.map((o) => (
            <ToggleGroupItem key={o.value} value={o.value} disabled={!!o.off} aria-invalid={error ? true : undefined}>
              {o.label}
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
        {notes.length > 0 && (
          <div id={`${id}-notes`} className="flex flex-col gap-1">
            {notes.map((o) => (
              <FieldDescription key={o.value}>{`${o.label}：${o.off ? `不能選，${o.off}` : o.note}。`}</FieldDescription>
            ))}
          </div>
        )}
        {error && <FieldError id={`${id}-error`}>{error}</FieldError>}
      </Field>
    </FieldSet>
  );
}

function OneField(props: OneProps) {
  const { f, v, error, onChange, onDone } = props;
  if (f.kind === 'radio' || f.kind === 'checks') return <Choices {...props} />;
  const value = v[f.id] ?? '';
  const id = inputId(f.id);
  const hint = typeof f.hint === 'function' ? f.hint(v) : f.hint;
  const note = f.kind === 'file' && value ? `已選：${value}` : hint;
  const describedBy = [error && `${id}-error`, note && `${id}-hint`].filter(Boolean).join(' ') || undefined;
  const common = { id, 'aria-invalid': error ? true : undefined, 'aria-required': f.optional ? undefined : true, 'aria-describedby': describedBy } as const;
  const digits = f.kind === 'money' || f.kind === 'number';
  return (
    <Field data-invalid={error ? true : undefined}>
      <FieldLabel htmlFor={id}>
        {f.label}
        {f.optional && '（選填）'}
      </FieldLabel>
      {f.kind === 'select' ? (
        <Select value={value} onValueChange={onChange}>
          <SelectTrigger {...common} className="w-full">
            <SelectValue placeholder={f.placeholder ?? '請選'}>{f.options?.find((o) => o.value === value)?.label}</SelectValue>
          </SelectTrigger>
          <SelectContent position="popper">
            <SelectGroup>
              {f.options?.map((o) => (
                <SelectItem key={o.value} value={o.value} disabled={!!o.off}>
                  {o.label}
                </SelectItem>
              ))}
            </SelectGroup>
          </SelectContent>
        </Select>
      ) : f.kind === 'file' ? (
        // 只讀檔名，檔案不會離開這台電腦
        <Input {...common} type="file" onChange={(e) => onChange(e.target.files?.[0]?.name ?? '')} />
      ) : (
        <Input {...common} type={f.kind === 'email' ? 'email' : 'text'} inputMode={digits ? 'numeric' : undefined} placeholder={f.placeholder ?? (f.kind === 'date' ? '例如：2027-02-10' : undefined)} value={value} onChange={(e) => onChange(e.target.value)} onBlur={onDone} />
      )}
      {note && <FieldDescription id={`${id}-hint`}>{note}</FieldDescription>}
      {error && <FieldError id={`${id}-error`}>{error}</FieldError>}
    </Field>
  );
}

/** 並排的欄位兩個一列。 */
function rowsOf(fields: readonly FieldDef[]): FieldDef[][] {
  const out: FieldDef[][] = [];
  for (let i = 0; i < fields.length; i++) out.push(fields[i].half && fields[i + 1]?.half ? [fields[i], fields[++i]] : [fields[i]]);
  return out;
}

const Lines = ({ lines }: { lines?: readonly string[] }) =>
  lines?.length ? (
    <ul className="flex flex-col gap-1 text-sm">
      {lines.map((line) => (
        <li key={line} className="break-words">
          {line}
        </li>
      ))}
    </ul>
  ) : null;

export default function AskDialog({ ask, onClose }: { ask: Ask; onClose: () => void }) {
  const fields = ask.fields ?? [];
  const [v, setV] = useState<Values>(ask.init ?? {});
  const [errors, setErrors] = useState<Errors>({});
  const [failure, setFailure] = useState('');
  // 關掉時焦點回到開它的那顆按鈕。那顆已經不在時，移到剛才的結果
  const [opener] = useState(() => document.activeElement as HTMLElement | null);
  const did = useRef(false);
  const back = (e: Event) => {
    e.preventDefault();
    const result = document.querySelector<HTMLElement>(RESULT);
    // 做好了，焦點到結果；取消才回到打開它的那顆按鈕
    (did.current && result ? result : opener?.isConnected && opener !== document.body ? opener : result)?.focus();
  };

  /** 打字時只清掉改好的錯誤，離開欄位或選好時才出新的。 */
  const check = (next: Values, id?: string) => {
    const now = errorsOf(fields, next, ask.check);
    setErrors((prev) => Object.fromEntries([...new Set([...Object.keys(prev), ...(id && next[id]?.trim() ? [id] : [])])].filter((k) => now[k]).map((k) => [k, now[k]])));
  };
  const change = (f: FieldDef, text: string) => {
    let next = { ...v, [f.id]: text };
    if (ask.fill) next = ask.fill(next, f.id);
    setV(next);
    setFailure('');
    check(next, TYPED.includes(f.kind) ? undefined : f.id);
  };
  const send = () => {
    const found = errorsOf(fields, v, ask.check);
    setErrors(found);
    const first = shownFields(fields, v).find((f) => found[f.id]);
    if (first) {
      const el = document.getElementById(inputId(first.id));
      (el?.matches('[role=radiogroup], [role=group]') ? el.querySelector<HTMLElement>('button:not(:disabled)') : el)?.focus();
      return;
    }
    const why = ask.go(tidy(fields, v));
    if (why) return setFailure(why);
    did.current = true;
    onClose();
  };

  const ok = typeof ask.ok === 'string' ? ask.ok : ask.ok(v);
  const blocked: ReactNode = failure && (
    <Alert variant="destructive">
      <AlertDescription>{failure}</AlertDescription>
    </Alert>
  );
  const onOpenChange = (open: boolean) => !open && onClose();

  if (!fields.length && !ask.view)
    return (
      <AlertDialog open onOpenChange={onOpenChange}>
        <AlertDialogContent onCloseAutoFocus={back} className="max-h-svh overflow-y-auto">
          <AlertDialogHeader>
            <AlertDialogTitle>{ask.title}</AlertDialogTitle>
            <AlertDialogDescription>{ask.text}</AlertDialogDescription>
          </AlertDialogHeader>
          <Lines lines={ask.lines} />
          <Basis of={ask.law} />
          {blocked}
          <AlertDialogFooter>
            <AlertDialogCancel>{ask.cancel ?? '先不要'}</AlertDialogCancel>
            <AlertDialogAction
              onClick={(e) => {
                // 被擋下時對話框要留著，寫出原因；成功時由 send 關上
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

  /** 只是看內容時，左邊那顆是看完還能做的事，沒有就不放。其他情況左邊固定是「取消」。 */
  const left = ask.view ? ask.onCancel && { label: ask.cancel, run: ask.onCancel } : { label: '取消', run: undefined };
  const footer = (
    <DialogFooter>
      {left && (
        <Button
          type="button"
          variant="outline"
          onClick={() => {
            left.run?.();
            onClose();
          }}
        >
          {left.label}
        </Button>
      )}
      <Button type="submit">{ok}</Button>
    </DialogFooter>
  );
  return (
    <Dialog open onOpenChange={onOpenChange}>
      <DialogContent showCloseButton={false} onCloseAutoFocus={back} className="max-h-svh overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{ask.title}</DialogTitle>
          <DialogDescription>{ask.text}</DialogDescription>
        </DialogHeader>
        <form
          noValidate
          className="flex flex-col gap-6"
          onSubmit={(e) => {
            e.preventDefault();
            if (ask.view) onClose();
            else send();
          }}
        >
          <Lines lines={ask.lines} />
          {fields.length > 0 && (
            <FieldGroup>
              {rowsOf(shownFields(fields, v)).map((row) => {
                const cells = row.map((f) => <OneField key={f.id} f={f} v={v} error={errors[f.id]} onChange={(text) => change(f, text)} onDone={() => check(v, f.id)} />);
                return row.length === 1 ? (
                  cells[0]
                ) : (
                  <div key={row[0].id} className="grid grid-cols-1 items-start gap-4 sm:grid-cols-2">
                    {cells}
                  </div>
                );
              })}
            </FieldGroup>
          )}
          <Basis of={ask.law} />
          {blocked}
          {footer}
        </form>
      </DialogContent>
    </Dialog>
  );
}
