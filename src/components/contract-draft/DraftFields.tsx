'use client';

import { Checkbox } from '@/components/reui/ui/checkbox';
import { Field, FieldDescription, FieldLabel } from '@/components/reui/ui/field';
import { Input } from '@/components/reui/ui/input';
import { NativeSelect } from '@/components/reui/ui/native-select';
import { Textarea } from '@/components/reui/ui/textarea';
import { getAt, REVIEW_ANCHOR, type FieldSpec, type ReadoutSpec, type SectionSpec } from '@/lib/contract-draft/spec';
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
// 一次只畫一項（引導式建立的範本一次顯示一項）：唯讀的項目畫 ReadoutsView，可填的項目畫 StepFieldsView。
// 每個欄位由上而下是標籤、輸入、欄位旁的錯誤、一行怎麼填的說明（lib/contract-draft/spec.ts 的 hint）。
// 標籤一直看得到（不用 placeholder 當標籤）；選填的欄位寫「選填」；缺的欄位在欄位旁寫「還沒填」，不只靠顏色；
// 唯讀的區塊（當事人、標的、平台帶入、委託人自己填）用 dl 列出，不給輸入框。
// 每個欄位的 id 是缺項連結的錨點（lib/contract-draft/spec.ts 的 anchorId）。

type Fields = Record<string, unknown>;

export interface StepFieldsViewProps {
  /** 這一項的名稱（畫面的大標題）。 */
  stepTitle: string;
  /** 這一項包含的區塊。多於一個時每個區塊有自己的小標題。 */
  sections: readonly SectionSpec[];
  fields: Fields;
  contractType: ContractType;
  /** 目前還缺的欄位與唯讀列的錨點。 */
  missingIds: ReadonlySet<string>;
  /** 使用者碰過的欄位：缺的欄位碰過才在欄位旁寫「還沒填」，不在剛打開時整頁報錯。 */
  touchedIds: ReadonlySet<string>;
  /** 這一項的缺項全部標出來：離開過這一項，或從缺項連結進來。 */
  revealMissing: boolean;
  disabled: boolean;
  onChange: (field: FieldSpec, value: unknown) => void;
  onTouch: (id: string) => void;
  /** 審閱期：已記錄的交付日。 */
  reviewDate: string | null;
  reviewMessage: string | null;
  reviewBusy: boolean;
  onReviewDate: (date: string) => void;
}

const HINT = 'font-normal';
const ERROR = 'text-sm font-normal text-destructive';
const SUBHEAD = 'text-base font-semibold';

export function ReadoutsView({ readouts, missingIds }: { readouts: readonly ReadoutSpec[]; missingIds: ReadonlySet<string> }) {
  return (
    <>
      {readouts.map((readout) => (
        <section key={readout.id} aria-labelledby={`readout-${readout.id}`}>
          <h2 id={`readout-${readout.id}`} className={SUBHEAD}>
            {readout.title}
          </h2>
          <dl className="mt-2 border-t">
            {readout.rows.map((row) => (
              <div key={row.id} id={row.id} tabIndex={-1} className="flex min-h-(--row-height) items-center gap-3 border-b px-1 py-2 outline-none">
                <dt className="w-[14em] shrink-0 font-normal text-muted-foreground">{row.label}</dt>
                <dd data-copy="data" className="min-w-0 flex-1 font-normal wrap-break-word">
                  {row.value}
                </dd>
                {missingIds.has(row.id) && <span className={`shrink-0 ${ERROR}`}>還沒有，不能在這裡填</span>}
              </div>
            ))}
          </dl>
          {readout.note && <FieldDescription className={`mt-2 ${HINT}`}>{readout.note}</FieldDescription>}
        </section>
      ))}
    </>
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
          <span id={`${spec.id}-${row.id}-label`} className="min-w-0 font-normal wrap-break-word">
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
            className="bg-card"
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
      return <Textarea {...common} className="bg-card" value={typeof value === 'string' ? value : ''} onChange={(e) => onChange(e.target.value)} />;
    case 'number':
      return (
        <div className="flex items-center gap-2">
          <Input
            {...common}
            type="number"
            inputMode="decimal"
            min={f.min}
            max={f.max}
            className="max-w-48 bg-card"
            value={typeof value === 'number' ? value : ''}
            onChange={(e) => onChange(parseInput('number', e.target.value))}
          />
          {f.unit && <span className="font-normal text-muted-foreground">{f.unit}</span>}
        </div>
      );
    case 'date':
      return <Input {...common} type="date" className="max-w-48 bg-card" value={typeof value === 'string' ? value : ''} onChange={(e) => onChange(e.target.value)} />;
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
        <label className="inline-flex min-h-6 items-center gap-2 font-normal">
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
            <label key={o.value} className="inline-flex min-h-6 items-center gap-2 font-normal">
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
            className="max-w-32 bg-card"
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
      return <Input {...common} type="text" className="bg-card" value={typeof value === 'string' ? value : ''} onChange={(e) => onChange(e.target.value)} />;
  }
}

function FieldRow({ f, props }: { f: FieldSpec; props: StepFieldsViewProps }) {
  const { fields, contractType, missingIds, touchedIds, revealMissing, disabled, onChange, onTouch, reviewDate, reviewMessage, reviewBusy, onReviewDate } = props;
  if (f.id === REVIEW_ANCHOR) {
    const missing = missingIds.has(f.id);
    return (
      <Field>
        <FieldLabel htmlFor={f.id}>{f.label}</FieldLabel>
        <Input
          id={f.id}
          type="date"
          className="max-w-48 bg-card"
          value={reviewDate ?? ''}
          disabled={disabled || reviewBusy}
          aria-invalid={missing || undefined}
          aria-describedby={[missing ? `${f.id}-msg` : null, `${f.id}-hint`].filter(Boolean).join(' ')}
          onChange={(e) => e.target.value && onReviewDate(e.target.value)}
        />
        {missing && (
          <p id={`${f.id}-msg`} className={ERROR}>
            還沒記錄交付日
          </p>
        )}
        {reviewMessage && (
          <p role="status" className="font-normal">
            {reviewMessage}
          </p>
        )}
        <FieldDescription id={`${f.id}-hint`} className={HINT}>
          {f.hint}
        </FieldDescription>
      </Field>
    );
  }
  const value = getAt(fields, f.path);
  const missing = missingIds.has(f.id) && (revealMissing || touchedIds.has(f.id));
  const describedBy = [missing ? `${f.id}-msg` : null, f.hint ? `${f.id}-hint` : null].filter(Boolean).join(' ') || undefined;
  return (
    <Field data-invalid={missing || undefined}>
      {f.kind !== 'check' && (
        <FieldLabel htmlFor={f.kind === 'checks' || f.kind === 'status-annex' || f.kind === 'period' ? undefined : f.id}>
          {f.label}
          {f.optional && <span className="font-normal text-muted-foreground">（選填）</span>}
        </FieldLabel>
      )}
      <Control f={f} value={value} disabled={disabled} invalid={missing} describedBy={describedBy} contractType={contractType} onTouch={() => onTouch(f.id)} onChange={(v) => onChange(f, v)} />
      {missing && (
        <p id={`${f.id}-msg`} className={ERROR}>
          {f.label}還沒填
        </p>
      )}
      {f.hint && (
        <FieldDescription id={`${f.id}-hint`} className={HINT}>
          {f.hint}
        </FieldDescription>
      )}
    </Field>
  );
}

/** 一項的欄位。只有一個區塊、而且名稱和這一項相同時，不重複它的標題（大標題就是這一項的名稱）。 */
export function StepFieldsView(props: StepFieldsViewProps) {
  const shown = props.sections.map((section) => ({ section, visible: section.fields.filter((f) => f.visible?.(props.fields) ?? true) })).filter((x) => x.visible.length > 0);
  if (shown.length === 1 && shown[0].section.title === props.stepTitle) return shown[0].visible.map((f) => <FieldRow key={f.id} f={f} props={props} />);
  return shown.map(({ section, visible }) => (
    <section key={section.id} aria-labelledby={`sec-${section.id}`} className="flex flex-col gap-(--field-gap)">
      <h2 id={`sec-${section.id}`} className={SUBHEAD}>
        {section.title}
      </h2>
      {visible.map((f) => (
        <FieldRow key={f.id} f={f} props={props} />
      ))}
    </section>
  ));
}
