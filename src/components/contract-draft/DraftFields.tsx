'use client';

import { Checkbox } from '@/components/reui/ui/checkbox';
import { Input } from '@/components/reui/ui/input';
import { Label } from '@/components/reui/ui/label';
import { NativeSelect } from '@/components/reui/ui/native-select';
import { Textarea } from '@/components/reui/ui/textarea';
import { getAt, type DraftSpec, type FieldSpec, type ReadoutSpec } from '@/lib/contract-draft/spec';
import { parseInput } from '@/lib/contract-draft/values';
import {
  MANAGEMENT_STATUS_ANNEX_ITEMS,
  STATUS_ANNEX_NOTE_MAX,
  STATUS_ANNEX_STATUSES,
  STATUS_ANNEX_STATUS_LABELS,
  managementStatusLabel,
  type StatusAnnex,
  type StatusAnnexStatus,
} from '@/lib/status-annex';
import type { ContractType } from '@/lib/labels';

// 草稿續編的欄位畫面（#949）。只排版，不打 API，所以能在伺服端渲染測試。
// 標籤一直看得到（不用 placeholder 當標籤）；選填的欄位寫「選填」；缺的欄位在欄位旁寫「還沒填」，不只靠顏色；
// 唯讀的區塊（當事人、平台帶入、委託人自己填）用 dl 列出，不給輸入框。
// 每個欄位的 id 是缺項連結的錨點（lib/contract-draft/spec.ts 的 anchorId）。

type Fields = Record<string, unknown>;

export interface DraftFormViewProps {
  spec: DraftSpec;
  fields: Fields;
  contractType: ContractType;
  /** 目前還缺的欄位與唯讀列的錨點。 */
  missingIds: ReadonlySet<string>;
  /** 使用者碰過的欄位：缺的欄位碰過才在欄位旁寫「還沒填」，不在剛打開時整頁報錯。 */
  touchedIds: ReadonlySet<string>;
  disabled: boolean;
  onChange: (field: FieldSpec, value: unknown) => void;
  onTouch: (id: string) => void;
  /** 審閱期：已記錄的交付日。 */
  reviewDate: string | null;
  reviewMessage: string | null;
  reviewBusy: boolean;
  onReviewDate: (date: string) => void;
}

const GRID = 'grid gap-1.5';
const HINT = 'text-xs text-muted-foreground';

function Readout({ readout, missingIds }: { readout: ReadoutSpec; missingIds: ReadonlySet<string> }) {
  return (
    <section aria-label={readout.title}>
      <h2 className="min-h-9 text-sm font-medium leading-9">{readout.title}</h2>
      <dl className="border-t">
        {readout.rows.map((row) => (
          <div key={row.id} id={row.id} tabIndex={-1} className="flex min-h-11 items-start gap-2.5 border-b px-1 py-2 text-sm">
            <dt className="w-[11em] shrink-0 text-muted-foreground">{row.label}</dt>
            <dd className="min-w-0 flex-1 break-words">
              {row.value}
              {missingIds.has(row.id) && <span className="ml-2 text-xs text-destructive">還沒有，不能在這裡填</span>}
            </dd>
          </div>
        ))}
      </dl>
      {readout.note && <p className={`mt-2 ${HINT}`}>{readout.note}</p>}
    </section>
  );
}

function StatusAnnexEditor({
  spec,
  annex,
  contractType,
  disabled,
  onChange,
  onTouch,
}: {
  spec: FieldSpec;
  annex: StatusAnnex;
  contractType: ContractType;
  disabled: boolean;
  onChange: (annex: StatusAnnex) => void;
  onTouch: () => void;
}) {
  const patch = (index: number, values: Partial<StatusAnnex['rows'][number]>) =>
    onChange({
      ...annex,
      rows: annex.rows.map((row, i) => (i === index ? { ...row, ...values } : row)),
    });
  const optionsOf = (rowId: string) =>
    STATUS_ANNEX_STATUSES.filter((status) => {
      if (contractType !== 'management' || status !== 'defect') return true;
      return !!MANAGEMENT_STATUS_ANNEX_ITEMS.find((item) => item.id === rowId)?.statusLabels.defect;
    }).map((status: StatusAnnexStatus) => ({
      value: status,
      label: contractType === 'management' ? managementStatusLabel(rowId, status) : STATUS_ANNEX_STATUS_LABELS[status],
    }));
  return (
    <ul className="border-t">
      {annex.rows.map((row, index) => (
        <li key={row.id} className="grid gap-1.5 border-b py-2 sm:grid-cols-[minmax(0,1fr)_9rem_minmax(0,1fr)] sm:items-center">
          <span id={`${spec.id}-${row.id}-label`} className="min-w-0 break-words text-sm">
            {row.label}
          </span>
          <NativeSelect
            className="w-full"
            aria-labelledby={`${spec.id}-${row.id}-label`}
            value={row.status ?? ''}
            disabled={disabled}
            onBlur={onTouch}
            onChange={(e) =>
              patch(index, {
                status: (e.target.value || null) as StatusAnnexStatus | null,
              })
            }
          >
            <option value="">請選擇</option>
            {optionsOf(row.id).map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </NativeSelect>
          <Input
            aria-label={`${row.label}的備註${row.status === 'defect' ? '（必填）' : '（選填）'}`}
            maxLength={STATUS_ANNEX_NOTE_MAX}
            value={row.note}
            disabled={disabled}
            onBlur={onTouch}
            onChange={(e) => patch(index, { note: e.target.value })}
          />
        </li>
      ))}
    </ul>
  );
}

function Control({
  f,
  value,
  disabled,
  invalid,
  describedBy,
  onChange,
  onTouch,
  contractType,
}: {
  f: FieldSpec;
  value: unknown;
  disabled: boolean;
  invalid: boolean;
  describedBy: string | undefined;
  onChange: (v: unknown) => void;
  onTouch: () => void;
  contractType: ContractType;
}) {
  const common = {
    id: f.id,
    disabled,
    'aria-invalid': invalid || undefined,
    'aria-describedby': describedBy,
    onBlur: onTouch,
  };
  switch (f.kind) {
    case 'textarea':
      return <Textarea {...common} value={typeof value === 'string' ? value : ''} onChange={(e) => onChange(e.target.value)} />;
    case 'number':
      return (
        <div className="flex items-center gap-2">
          <Input
            {...common}
            type="number"
            inputMode="decimal"
            min={f.min}
            max={f.max}
            className="max-w-48"
            value={typeof value === 'number' ? value : ''}
            onChange={(e) => onChange(parseInput('number', e.target.value))}
          />
          {f.unit && <span className="text-sm text-muted-foreground">{f.unit}</span>}
        </div>
      );
    case 'date':
      return <Input {...common} type="date" className="max-w-48" value={typeof value === 'string' ? value : ''} onChange={(e) => onChange(e.target.value)} />;
    case 'select':
    case 'bool': {
      const options =
        f.kind === 'bool'
          ? [
              { value: 'true', label: '是' },
              { value: 'false', label: '否' },
            ]
          : (f.options ?? []);
      const current = f.kind === 'bool' ? (value === true ? 'true' : value === false ? 'false' : '') : typeof value === 'string' ? value : '';
      return (
        <NativeSelect {...common} className="w-full max-w-72" value={current} onChange={(e) => onChange(parseInput(f.kind, e.target.value))}>
          <option value="">請選擇</option>
          {options.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </NativeSelect>
      );
    }
    case 'check':
      return (
        <label className="inline-flex min-h-6 items-center gap-2 text-sm">
          <Checkbox id={f.id} disabled={disabled} checked={value === true} onCheckedChange={(c) => onChange(c === true)} onBlur={onTouch} aria-describedby={describedBy} />
          {f.label}
        </label>
      );
    case 'checks': {
      const chosen = Array.isArray(value) ? (value as string[]) : [];
      return (
        <fieldset id={f.id} tabIndex={-1} aria-describedby={describedBy} className="grid gap-1.5 outline-none">
          <legend className="sr-only">{f.label}</legend>
          {(f.options ?? []).map((o) => (
            <label key={o.value} className="inline-flex min-h-6 items-center gap-2 text-sm">
              <Checkbox
                id={`${f.id}-${o.value}`}
                disabled={disabled}
                checked={chosen.includes(o.value)}
                onCheckedChange={(c) =>
                  onChange(
                    (f.options ?? []).map((x) => x.value).filter((v) => (v === o.value ? c === true : chosen.includes(v))),
                  )
                }
                onBlur={onTouch}
              />
              {o.label}
            </label>
          ))}
        </fieldset>
      );
    }
    case 'period': {
      const period = (value as { unit?: string; count?: number } | null) ?? null;
      const unit = period?.unit === 'month' ? 'month' : 'year';
      return (
        <div id={f.id} tabIndex={-1} role="group" aria-label={f.label} className="flex flex-wrap items-center gap-2 outline-none">
          <Input
            aria-label={`${f.label}的數量`}
            type="number"
            inputMode="numeric"
            min={1}
            className="max-w-32"
            disabled={disabled}
            value={typeof period?.count === 'number' ? period.count : ''}
            onBlur={onTouch}
            onChange={(e) => {
              const count = parseInput('number', e.target.value);
              onChange(count === null ? null : { unit, count });
            }}
          />
          <NativeSelect
            aria-label={`${f.label}的單位`}
            disabled={disabled}
            value={unit}
            onChange={(e) => onChange(typeof period?.count === 'number' ? { unit: e.target.value, count: period.count } : null)}
          >
            <option value="year">年</option>
            <option value="month">個月</option>
          </NativeSelect>
        </div>
      );
    }
    case 'status-annex':
      return (
        <div id={f.id} tabIndex={-1} className="outline-none">
          <StatusAnnexEditor spec={f} annex={value as StatusAnnex} contractType={contractType} disabled={disabled} onChange={onChange} onTouch={onTouch} />
        </div>
      );
    default:
      return <Input {...common} type="text" value={typeof value === 'string' ? value : ''} onChange={(e) => onChange(e.target.value)} />;
  }
}

export default function DraftFormView({ spec, fields, contractType, missingIds, touchedIds, disabled, onChange, onTouch, reviewDate, reviewMessage, reviewBusy, onReviewDate }: DraftFormViewProps) {
  return (
    <div className="flex flex-col gap-6">
      {spec.readouts.map((readout) => (
        <Readout key={readout.id} readout={readout} missingIds={missingIds} />
      ))}
      {spec.sections.map((section) => {
        const visible = section.fields.filter((f) => f.visible?.(fields) ?? true);
        if (visible.length === 0) return null;
        return (
          <section key={section.id} aria-labelledby={`sec-${section.id}`} className="flex flex-col gap-3">
            <h2 id={`sec-${section.id}`} className="min-h-9 border-b text-sm font-medium leading-9">
              {section.title}
            </h2>
            {visible.map((f) => {
              if (f.id === 'f-review-delivery') {
                return (
                  <div key={f.id} className={GRID}>
                    <Label htmlFor={f.id}>{f.label}</Label>
                    <Input
                      id={f.id}
                      type="date"
                      className="max-w-48"
                      value={reviewDate ?? ''}
                      disabled={disabled || reviewBusy}
                      aria-describedby={`${f.id}-hint`}
                      onChange={(e) => e.target.value && onReviewDate(e.target.value)}
                    />
                    <p id={`${f.id}-hint`} className={HINT}>
                      {f.hint}
                    </p>
                    {reviewMessage && (
                      <p role="status" className="text-xs">
                        {reviewMessage}
                      </p>
                    )}
                    {missingIds.has(f.id) && <p className="text-xs text-destructive">還沒記錄交付日</p>}
                  </div>
                );
              }
              const value = getAt(fields, f.path);
              const missing = missingIds.has(f.id) && touchedIds.has(f.id);
              const describedBy = [f.hint ? `${f.id}-hint` : null, missing ? `${f.id}-msg` : null].filter(Boolean).join(' ') || undefined;
              return (
                <div key={f.id} className={GRID}>
                  {f.kind !== 'check' && (
                    <Label htmlFor={f.kind === 'checks' || f.kind === 'status-annex' || f.kind === 'period' ? undefined : f.id}>
                      {f.label}
                      {f.optional && <span className="ml-1 font-normal text-muted-foreground">（選填）</span>}
                    </Label>
                  )}
                  <Control
                    f={f}
                    value={value}
                    disabled={disabled}
                    invalid={missing}
                    describedBy={describedBy}
                    contractType={contractType}
                    onTouch={() => onTouch(f.id)}
                    onChange={(v) => onChange(f, v)}
                  />
                  {f.hint && (
                    <p id={`${f.id}-hint`} className={HINT}>
                      {f.hint}
                    </p>
                  )}
                  {missing && (
                    <p id={`${f.id}-msg`} className="text-xs text-destructive">
                      {f.label}還沒填
                    </p>
                  )}
                </div>
              );
            })}
          </section>
        );
      })}
    </div>
  );
}
