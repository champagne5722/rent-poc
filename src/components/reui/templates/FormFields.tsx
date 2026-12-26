'use client';

import { Fragment, useState } from 'react';
import { PlusIcon, XIcon } from 'lucide-react';
import { Button } from '@/components/reui/official/ui/button';
import { Checkbox } from '@/components/reui/official/ui/checkbox';
import { Field, FieldContent, FieldDescription, FieldError, FieldGroup, FieldLabel, FieldLegend, FieldSeparator, FieldSet, FieldTitle } from '@/components/reui/official/ui/field';
import { Input } from '@/components/reui/official/ui/input';
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectTrigger, SelectValue } from '@/components/reui/official/ui/select';
import { Textarea } from '@/components/reui/official/ui/textarea';
import { ToggleGroup, ToggleGroupItem } from '@/components/reui/official/ui/toggle-group';
import { listValue, resolve, visibleFields, type FieldDef, type FormGroupDef, type FormValues } from './form-fields';

// 表單的欄位（#1354、ADR-0119）：整頁的表單（DashboardFormTemplate）與對話框的表單（FormDialogTemplate）共用這一份。
// 版面照官方 Field 的範例（https://ui.shadcn.com/docs/components/radix/field）：FieldGroup 裡一組一個 FieldSet，組與組之間 FieldSeparator，
// 同一排的短欄位用等寬的三欄（官方範例的月、年、CVV 那一排同樣寫法）。元件全部是官方工具裝的，這裡只排版。
// 必填：標籤前有星號（和正式頁 antd Form 的預設相同，正式頁沒有設 requiredMark={false}），控制項帶 aria-required。
// 錯誤：Field 帶 data-invalid，控制項帶 aria-invalid，並用 aria-describedby 關聯到錯誤與提示（官方 forms 規則）。

export interface FormFieldsProps {
  /** 欄位 id 的前綴。同一頁有兩份表單時不撞名。 */
  idPrefix: string;
  groups: readonly FormGroupDef[];
  values: FormValues;
  errors: Readonly<Record<string, string>>;
  /** 送出中：控制項停用。正式頁的登錄表單送出中仍能改欄位，所以預設不停用。 */
  disabled?: boolean;
  onChange: (name: string, value: string) => void;
  onBlur: (name: string) => void;
}

export const fieldId = (idPrefix: string, name: string) => `${idPrefix}-${name.replace(/[^a-zA-Z0-9_-]/g, '-')}`;

function Control({ field, id, value, invalid, describedBy, disabled, onChange, onBlur, values }: { field: FieldDef; id: string; value: string; invalid: boolean; describedBy: string | undefined; disabled: boolean; onChange: (value: string) => void; onBlur: () => void; values: FormValues }) {
  const [open, setOpen] = useState(false);
  const placeholder = resolve(field.placeholder, values);
  const common = { id, name: field.name, 'aria-invalid': invalid || undefined, 'aria-required': field.required ? true : undefined, 'aria-describedby': describedBy, disabled };
  switch (field.kind) {
    case 'textarea':
      return <Textarea {...common} rows={field.rows} value={value} placeholder={placeholder} onChange={(e) => onChange(e.target.value)} onBlur={onBlur} />;
    case 'number':
      return <Input {...common} type="number" inputMode="decimal" min={field.min} max={field.max} step={field.step ?? 'any'} value={value} placeholder={placeholder} onChange={(e) => onChange(e.target.value)} onBlur={onBlur} />;
    case 'text':
      return <Input {...common} inputMode={field.inputMode} maxLength={field.maxLength} value={value} placeholder={placeholder} onChange={(e) => onChange(e.target.value)} onBlur={onBlur} />;
    case 'date':
      return <Input {...common} type="date" min={resolve(field.min, values)} value={value} onChange={(e) => onChange(e.target.value)} onBlur={onBlur} />;
    case 'choice': {
      const options = resolve(field.options, values);
      return (
        <ToggleGroup type="single" variant="outline" className="flex-wrap" aria-labelledby={`${id}-label`} aria-describedby={describedBy} disabled={disabled} value={value} onValueChange={(next) => next && onChange(next)}>
          {options.map((option, i) => (
            // 第一個帶欄位的 id：送出被擋下時焦點移到這裡
            <ToggleGroupItem key={option.value} id={i === 0 ? id : undefined} value={option.value} aria-invalid={invalid || undefined}>
              {option.label}
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
      );
    }
    case 'checks': {
      const options = resolve(field.options, values);
      const picked = listValue(value);
      const first = options.findIndex((option) => !option.disabledReason);
      return (
        <FieldGroup role="group" aria-labelledby={`${id}-label`} aria-describedby={describedBy} data-slot="checkbox-group" className="gap-3">
          {options.map((option, i) => {
            const itemId = i === Math.max(first, 0) ? id : `${id}-${i}`;
            const off = disabled || !!option.disabledReason;
            const note = option.disabledReason ?? option.description;
            return (
              <Field key={option.value} orientation="horizontal" data-disabled={off || undefined}>
                <Checkbox
                  id={itemId}
                  checked={picked.includes(option.value)}
                  disabled={off}
                  aria-invalid={invalid || undefined}
                  aria-describedby={note ? `${itemId}-note` : undefined}
                  onCheckedChange={(checked) => onChange(options.map((o) => o.value).filter((v) => (v === option.value ? checked === true : picked.includes(v))).join('\n'))}
                />
                <FieldContent>
                  <FieldLabel htmlFor={itemId}>{option.label}</FieldLabel>
                  {note && <FieldDescription id={`${itemId}-note`}>{note}</FieldDescription>}
                </FieldContent>
              </Field>
            );
          })}
        </FieldGroup>
      );
    }
    case 'lines': {
      const lines = value === '' ? [''] : value.split('\n');
      const set = (next: readonly string[]) => onChange(next.join('\n'));
      return (
        <div role="group" aria-labelledby={`${id}-label`} aria-describedby={describedBy} className="flex flex-col items-start gap-2">
          {lines.map((line, i) => (
            <div key={i} className="flex w-full items-center gap-2">
              <Input id={i === 0 ? id : `${id}-${i}`} aria-label={`${field.itemLabel} ${i + 1}`} aria-invalid={invalid || undefined} aria-required={field.required && i === 0 ? true : undefined} disabled={disabled} value={line} placeholder={placeholder} onChange={(e) => set(lines.map((l, j) => (j === i ? e.target.value.replace(/\n/g, ' ') : l)))} onBlur={onBlur} />
              {lines.length > 1 && (
                <Button type="button" variant="ghost" size="icon" disabled={disabled} aria-label={`刪除${line.trim() || `${field.itemLabel} ${i + 1}`}`} onClick={() => set(lines.filter((_, j) => j !== i))}>
                  <XIcon aria-hidden />
                </Button>
              )}
            </div>
          ))}
          <Button type="button" variant="outline" disabled={disabled} onClick={() => set([...lines, ''])}>
            <PlusIcon aria-hidden data-icon="inline-start" />
            {field.addLabel}
          </Button>
        </div>
      );
    }
    case 'select': {
      const options = resolve(field.options, values);
      const emptyText = resolve(field.emptyText, values);
      return (
        <Select
          // 沒選時傳空字串，Radix 才顯示提示文字；傳 undefined 會變成不受控，換縣市清掉下層欄位時，選單留著舊的值
          value={value}
          onValueChange={onChange}
          open={open}
          onOpenChange={(next) => {
            setOpen(next);
          }}
          disabled={disabled}
          name={field.name}
        >
          <SelectTrigger
            {...common}
            className="w-full"
            // 選單打開時焦點移進選單，不是離開欄位：關上之後再離開才檢查（和正式頁的 antd Select 相同）
            onBlur={() => {
              if (!open) onBlur();
            }}
          >
            {/* 選到的字直接當 children 傳入：Radix 預設在瀏覽器端才把選到的選項搬進這裡，伺服端渲染出來的是空的（預設值要等載入完才看得到） */}
            <SelectValue placeholder={placeholder}>{options.find((o) => o.value === value)?.label}</SelectValue>
          </SelectTrigger>
          <SelectContent position="popper">
            <SelectGroup>
              {options.length === 0 && emptyText ? <SelectLabel>{emptyText}</SelectLabel> : null}
              {options.map((option) => (
                <SelectItem key={option.value} value={option.value}>
                  {option.label}
                </SelectItem>
              ))}
            </SelectGroup>
          </SelectContent>
        </Select>
      );
    }
  }
}

function OneField({ field, idPrefix, values, errors, disabled, onChange, onBlur }: Omit<FormFieldsProps, 'groups'> & { field: FieldDef }) {
  const id = fieldId(idPrefix, field.name);
  const error = errors[field.name];
  const description = resolve(field.description, values);
  const describedBy = [error ? `${id}-error` : null, description ? `${id}-description` : null].filter(Boolean).join(' ') || undefined;
  const fieldDisabled = disabled || resolve(field.disabled ?? false, values);
  const label = (
    <>
      {/* 必填：和正式頁的 antd Form 一樣，星號在標籤前面。星號只是記號，對輔助科技隱藏；必填由控制項的 aria-required 告知 */}
      {field.required && (
        <span aria-hidden className="text-destructive">
          *
        </span>
      )}
      {field.label}
    </>
  );
  return (
    <Field data-invalid={error ? true : undefined} data-disabled={fieldDisabled || undefined}>
      {/* 好幾個控制項的欄位（單選、複選、幾列文字）不能用 label 連到第一個：它的名稱會變成欄位的標籤。改由外層的群組用 aria-labelledby 引用 */}
      {field.kind === 'choice' || field.kind === 'checks' || field.kind === 'lines' ? <FieldTitle id={`${id}-label`}>{label}</FieldTitle> : <FieldLabel htmlFor={id}>{label}</FieldLabel>}
      <Control field={field} id={id} value={values[field.name] ?? ''} invalid={!!error} describedBy={describedBy} disabled={fieldDisabled} onChange={(value) => onChange(field.name, value)} onBlur={() => onBlur(field.name)} values={values} />
      {description && <FieldDescription id={`${id}-description`}>{description}</FieldDescription>}
      {error && <FieldError id={`${id}-error`}>{error}</FieldError>}
    </Field>
  );
}

export default function FormFields(props: FormFieldsProps) {
  const { groups, values } = props;
  const shown = new Set(visibleFields(groups, values).map((field) => field.name));
  const rowsOf = (group: FormGroupDef) => group.rows.map((row) => row.filter((field) => shown.has(field.name))).filter((row) => row.length > 0);
  // 欄位全部看不到的一組不畫（例如出售不用選單位）
  const shownGroups = groups.filter((group) => rowsOf(group).length > 0);
  const body = (group: FormGroupDef) => (
    <FieldGroup>
      {rowsOf(group).map((row) =>
        row.length === 1 ? (
          <OneField key={row[0].name} {...props} field={row[0]} />
        ) : (
          <div key={row.map((field) => field.name).join('|')} className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            {row.map((field) => (
              <OneField key={field.name} {...props} field={field} />
            ))}
          </div>
        ),
      )}
    </FieldGroup>
  );
  if (groups.length === 1 && !groups[0].title) return body(groups[0]);
  return (
    <FieldGroup>
      {shownGroups.map((group, i) => (
        <Fragment key={group.id}>
          {i > 0 && <FieldSeparator />}
          <FieldSet>
            {group.title && <FieldLegend>{group.title}</FieldLegend>}
            {body(group)}
          </FieldSet>
        </Fragment>
      ))}
    </FieldGroup>
  );
}
