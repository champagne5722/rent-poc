'use client';

import { Fragment, useState } from 'react';
import { Badge } from '@/components/reui/official/ui/badge';
import { Checkbox } from '@/components/reui/official/ui/checkbox';
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel, FieldLegend, FieldSeparator, FieldSet } from '@/components/reui/official/ui/field';
import { Input } from '@/components/reui/official/ui/input';
import { RadioGroup, RadioGroupItem } from '@/components/reui/official/ui/radio-group';
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectTrigger, SelectValue } from '@/components/reui/official/ui/select';
import { Textarea } from '@/components/reui/official/ui/textarea';
import { checkedValues, resolve, visibleFields, type FieldDef, type FormGroupDef, type FormValues } from './form-fields';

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
      return <Textarea {...common} rows={field.rows} maxLength={field.maxLength} value={value} placeholder={placeholder} onChange={(e) => onChange(e.target.value)} onBlur={onBlur} />;
    case 'number':
      return <Input {...common} type="number" inputMode="decimal" min={field.min} max={field.max} step={field.step ?? 'any'} value={value} placeholder={placeholder} onChange={(e) => onChange(e.target.value)} onBlur={onBlur} />;
    case 'date':
      return <Input {...common} type="date" value={value} onChange={(e) => onChange(e.target.value)} onBlur={onBlur} />;
    case 'radio':
    case 'checks':
      // 單選與複選畫在 ChoiceField（FieldSet 加 FieldLegend），不走這裡
      return null;
    case 'text':
      return <Input {...common} type={field.type} autoComplete={field.autoComplete} inputMode={field.inputMode} maxLength={field.maxLength} value={value} placeholder={placeholder} onChange={(e) => onChange(e.target.value)} onBlur={onBlur} />;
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

/**
 * 單選與複選：官方 Field 範例的 radio-group 與 checkbox 寫法（FieldSet、FieldLegend variant="label"、每個選項一個橫向 Field）。
 * 欄位 id 給第一個選項，「送簽前還差」的連結與送出後的焦點都落在它上面。
 */
function ChoiceField({ field, idPrefix, values, errors, disabled, onChange, onBlur }: Omit<FormFieldsProps, 'groups'> & { field: Extract<FieldDef, { kind: 'radio' | 'checks' }> }) {
  const id = fieldId(idPrefix, field.name);
  const error = errors[field.name];
  const description = resolve(field.description, values);
  const describedBy = [error ? `${id}-error` : null, description ? `${id}-description` : null].filter(Boolean).join(' ') || undefined;
  const fieldDisabled = disabled || resolve(field.disabled ?? false, values);
  const options = resolve(field.options, values);
  const value = values[field.name] ?? '';
  const optionId = (i: number) => (i === 0 ? id : `${id}-${i}`);
  const legend = (
    <FieldLegend variant="label">
      {field.required && (
        <span aria-hidden className="text-destructive">
          *
        </span>
      )}
      {field.label}
      {field.badge && (
        <>
          {' '}
          <Badge variant="outline">{field.badge}</Badge>
        </>
      )}
    </FieldLegend>
  );
  const checked = checkedValues(value);
  return (
    <FieldSet data-invalid={error ? true : undefined} data-disabled={fieldDisabled || undefined} aria-describedby={describedBy}>
      {legend}
      {field.kind === 'radio' ? (
        <RadioGroup name={field.name} value={value} onValueChange={(next) => onChange(field.name, next)} onBlur={() => onBlur(field.name)} disabled={fieldDisabled} aria-invalid={error ? true : undefined} aria-required={field.required ? true : undefined}>
          {options.map((option, i) => (
            <Field key={option.value} orientation="horizontal">
              <RadioGroupItem id={optionId(i)} value={option.value} />
              <FieldLabel htmlFor={optionId(i)} className="font-normal">
                {option.label}
              </FieldLabel>
            </Field>
          ))}
        </RadioGroup>
      ) : (
        <FieldGroup data-slot="checkbox-group" className="gap-3">
          {options.map((option, i) => (
            <Field key={option.value} orientation="horizontal">
              <Checkbox
                id={optionId(i)}
                name={field.name}
                value={option.value}
                checked={checked.includes(option.value)}
                disabled={fieldDisabled}
                aria-invalid={error ? true : undefined}
                onCheckedChange={(on) => onChange(field.name, (on === true ? [...checked, option.value] : checked.filter((v) => v !== option.value)).filter((v, j, all) => all.indexOf(v) === j).join(','))}
                onBlur={() => onBlur(field.name)}
              />
              <FieldLabel htmlFor={optionId(i)} className="font-normal">
                {option.label}
              </FieldLabel>
            </Field>
          ))}
        </FieldGroup>
      )}
      {description && <FieldDescription id={`${id}-description`}>{description}</FieldDescription>}
      {error && <FieldError id={`${id}-error`}>{error}</FieldError>}
    </FieldSet>
  );
}

function OneField(props: Omit<FormFieldsProps, 'groups'> & { field: FieldDef }) {
  const { field } = props;
  if (field.kind === 'radio' || field.kind === 'checks') return <ChoiceField {...props} field={field} />;
  return <InputField {...props} />;
}

function InputField({ field, idPrefix, values, errors, disabled, onChange, onBlur }: Omit<FormFieldsProps, 'groups'> & { field: FieldDef }) {
  const id = fieldId(idPrefix, field.name);
  const error = errors[field.name];
  const description = resolve(field.description, values);
  const describedBy = [error ? `${id}-error` : null, description ? `${id}-description` : null].filter(Boolean).join(' ') || undefined;
  const fieldDisabled = disabled || resolve(field.disabled ?? false, values);
  return (
    <Field data-invalid={error ? true : undefined} data-disabled={fieldDisabled || undefined}>
      <FieldLabel htmlFor={id}>
        {/* 必填：和正式頁的 antd Form 一樣，星號在標籤前面。星號只是記號，對輔助科技隱藏；必填由控制項的 aria-required 告知 */}
        {field.required && (
          <span aria-hidden className="text-destructive">
            *
          </span>
        )}
        {field.label}
        {field.badge && <Badge variant="outline">{field.badge}</Badge>}
      </FieldLabel>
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
      {groups.map((group, i) => (
        <Fragment key={group.id}>
          {i > 0 && <FieldSeparator />}
          <FieldSet id={fieldId(props.idPrefix, `group-${group.id}`)}>
            {group.title && <FieldLegend>{group.title}</FieldLegend>}
            {resolve(group.description, values) && <FieldDescription>{resolve(group.description, values)}</FieldDescription>}
            {body(group)}
          </FieldSet>
        </Fragment>
      ))}
    </FieldGroup>
  );
}
