'use client';

import { useEffect, useState } from 'react';
import { Button } from '@/components/reui/ui/button';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/reui/ui/table';
import { Checkbox } from '@/components/reui/ui/checkbox';
import { Input } from '@/components/reui/ui/input';
import { Label } from '@/components/reui/ui/label';
import { NativeSelect } from '@/components/reui/ui/native-select';
import { Textarea } from '@/components/reui/ui/textarea';
import { getAt, REVIEW_ANCHOR, TENANT_EMAIL_ANCHOR, type DraftSpec, type FieldSpec, type ReadoutSpec } from '@/lib/contract-draft/spec';
import { taipeiDateOf } from '@/lib/review-period';
import { decideReviewCommit } from '@/lib/contract-draft/review-field';
import { parseInput } from '@/lib/contract-draft/values';
import type { SigningMethodChoice } from '@/lib/labels/paper-signing-labels';
import { REVIEW_DELIVERY_TEXT, earliestSendText, formatFullDate, formatRecordedAt, reviewDeliveryState } from '@/lib/labels/review-period-labels';
import {
  MANAGEMENT_STATUS_ANNEX_ITEMS,
  STATUS_ANNEX_NOTE_MAX,
  requiresContentWhenNormal,
  STATUS_ANNEX_STATUSES,
  STATUS_ANNEX_STATUS_LABELS,
  managementStatusLabel,
  type StatusAnnex,
  type StatusAnnexStatus,
} from '@/lib/status-annex';
import type { ContractType } from '@/lib/labels';
import { ANNEX_QUANTITY_MAX, annexRowOf, type AnnexMovable } from '@/lib/equipment';
import { EQUIPMENT_PROVIDER_LABELS, EQUIPMENT_PROVIDERS, REPAIR_RESPONSIBILITIES, REPAIR_RESPONSIBILITY_LABELS, type EquipmentAnnexRow, type RepairResponsibility } from '@/lib/types';

// 草稿續編的欄位畫面（#949）。只排版，所以能在伺服端渲染測試；唯一打 API 的是設備附件的加列選單（載入可挑的動產，useEffect 內，伺服端渲染不會執行）。
// 標籤一直看得到（不用 placeholder 當標籤）；選填的欄位寫「選填」；缺的欄位在欄位旁寫「還沒填」，不只靠顏色；
// 唯讀的區塊（平台帶入、委託人自己填，以及承租人不能在草稿填的情形）用 dl 列出，不給輸入框。租賃與轉租的承租人在草稿階段是輸入框（#1281）。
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
  review: ReviewFieldProps;
  /** 後端把承租人 Email 換成案件更正後的值時，欄位旁的說明（#1268、#1281）。 */
  tenantEmailNotice?: string | null;
  /** 委託管理：再請委託人處理（#1321）。區塊要有 remindMandator 才顯示按鈕。 */
  mandatorReminder?: MandatorReminderProps | null;
}

export interface MandatorReminderProps {
  busy: boolean;
  /** 按下後的結果，寫在按鈕旁。 */
  message: string | null;
  onRemind: () => void;
}

/** 交付契約全文日期欄的狀態（#1164）。 */
export interface ReviewFieldProps {
  /** 已記錄的交付日與記錄時間。 */
  on: string | null;
  at: string | null;
  /** 內容改動使交付日被清空。 */
  cleared: boolean;
  /** 記錄過交付日之後，契約內容最後改動的台北日期，交付日最早能填這一天（#1312）。沒有下限是 null，這時畫面不顯示最早日期。 */
  earliest: string | null;
  /** 記錄成功的回饋。 */
  message: string | null;
  /** 記錄失敗的原因（晚於今天、網路、伺服器）。 */
  error: string | null;
  busy: boolean;
  /** 台北日期的今天，日期欄上限。 */
  today: string;
  now: Date;
  /** 草稿選的簽署方式，null 是還沒選。審閱期只擋線上送簽，所以只有線上才寫可簽日與能不能送簽（#1137）。 */
  method: SigningMethodChoice | null;
  /** 離開欄位或按 Enter 且通過檢查時呼叫。 */
  onRecord: (date: string) => void;
  /** 使用者重新輸入時，清掉上一次記錄失敗的原因。 */
  onEdit: () => void;
}

const GRID = 'grid gap-1.5';
const HINT = 'text-xs text-muted-foreground';

function Readout({ readout, missingIds, reminder }: { readout: ReadoutSpec; missingIds: ReadonlySet<string>; reminder: MandatorReminderProps | null }) {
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
      {readout.remindMandator && reminder && (
        <div className="mt-2 flex flex-wrap items-center gap-2.5">
          <Button type="button" variant="outline" size="sm" disabled={reminder.busy} onClick={reminder.onRemind}>
            通知委託人
          </Button>
          <p role="status" className="text-xs">
            {reminder.message ?? ''}
          </p>
        </div>
      )}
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
  const noteMax = spec.max ?? STATUS_ANNEX_NOTE_MAX;
  const noteRequirement = (row: StatusAnnex['rows'][number]) => {
    if (row.status === 'defect') return '必填：請說明有瑕疵的情形。';
    if (spec.recordedNeedsContent && row.status === 'normal' && requiresContentWhenNormal(row.id)) return '必填：請寫出記載的內容。';
    return null;
  };
  const noteLabel = (row: StatusAnnex['rows'][number]) => {
    if (row.status === 'defect') return `${row.label}的備註（必填）`;
    if (spec.recordedNeedsContent && requiresContentWhenNormal(row.id)) return `${row.label}的備註（選「已記載」時必填）`;
    return `${row.label}的備註（選填）`;
  };
  const noteHintId = (row: StatusAnnex['rows'][number]) => `${spec.id}-${row.id}-note-hint`;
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
          <div className="grid gap-1">
            {noteMax > STATUS_ANNEX_NOTE_MAX ? (
              <Textarea
                aria-label={noteLabel(row)}
                aria-describedby={noteRequirement(row) ? noteHintId(row) : undefined}
                maxLength={noteMax}
                rows={2}
                value={row.note}
                disabled={disabled}
                onBlur={onTouch}
                onChange={(e) => patch(index, { note: e.target.value })}
              />
            ) : (
              <Input
                aria-label={noteLabel(row)}
                aria-describedby={noteRequirement(row) ? noteHintId(row) : undefined}
                maxLength={noteMax}
                value={row.note}
                disabled={disabled}
                onBlur={onTouch}
                onChange={(e) => patch(index, { note: e.target.value })}
              />
            )}
            {noteRequirement(row) && (
              <p id={noteHintId(row)} className={HINT}>
                {noteRequirement(row)}
              </p>
            )}
          </div>
        </li>
      ))}
    </ul>
  );
}

/** 設備附件（#1122）：列由建約時的動產帶入。能改數量、修繕責任與備註，能移除，也能從租賃單位的動產加列。 */
export const EMPTY_ANNEX_TEXT = '合約會寫「無附屬設備」。房子裡有設備時，請先登記動產，再加進這張清單。';

function EquipmentAnnexEditor({ spec, rows, disabled, onChange, onTouch }: { spec: FieldSpec; rows: EquipmentAnnexRow[]; disabled: boolean; onChange: (rows: EquipmentAnnexRow[]) => void; onTouch: () => void }) {
  const [movables, setMovables] = useState<AnnexMovable[] | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (disabled || !spec.contractId) return;
    let cancelled = false;
    fetch(`/api/contracts/${encodeURIComponent(spec.contractId)}/equipment`)
      .then(async (r) => {
        if (!r.ok) throw new Error();
        const json = (await r.json()) as { data: { movables: AnnexMovable[] } };
        if (!cancelled) setMovables(json.data.movables);
      })
      .catch(() => {
        if (!cancelled) setFailed(true);
      });
    return () => {
      cancelled = true;
    };
  }, [disabled, spec.contractId]);
  const patch = (index: number, values: Partial<EquipmentAnnexRow>) => onChange(rows.map((row, i) => (i === index ? { ...row, ...values } : row)));
  const taken = new Set(rows.map((r) => r.movableId));
  const groups = EQUIPMENT_PROVIDERS.map((provider) => ({ provider, list: (movables ?? []).filter((m) => m.provider === provider && !taken.has(m.movableId)) })).filter((g) => g.list.length > 0);
  return (
    <div id={spec.id} tabIndex={-1} className="grid gap-2 outline-none">
      {rows.length === 0 ? (
        <p className={HINT}>{EMPTY_ANNEX_TEXT}</p>
      ) : (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>項目</TableHead>
              <TableHead>提供者</TableHead>
              <TableHead>數量</TableHead>
              <TableHead>修繕責任</TableHead>
              <TableHead>備註</TableHead>
              <TableHead>操作</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((row, index) => (
              <TableRow key={row.movableId}>
                <TableCell>{row.name}</TableCell>
                <TableCell>{EQUIPMENT_PROVIDER_LABELS[row.provider]}</TableCell>
                <TableCell>
                  <Input
                    aria-label={`${row.name}的數量`}
                    type="number"
                    inputMode="numeric"
                    min={1}
                    max={ANNEX_QUANTITY_MAX}
                    className="w-24"
                    disabled={disabled}
                    value={row.quantity}
                    onBlur={onTouch}
                    onChange={(e) => patch(index, { quantity: Math.min(ANNEX_QUANTITY_MAX, Math.max(1, Math.floor(Number(e.target.value)) || 1)) })}
                  />
                </TableCell>
                <TableCell>
                  <NativeSelect aria-label={`${row.name}的修繕責任`} disabled={disabled} value={row.repair} onChange={(e) => patch(index, { repair: e.target.value as RepairResponsibility })}>
                    {REPAIR_RESPONSIBILITIES.map((r) => (
                      <option key={r} value={r}>
                        {REPAIR_RESPONSIBILITY_LABELS[r]}
                      </option>
                    ))}
                  </NativeSelect>
                </TableCell>
                <TableCell>
                  <Input aria-label={`${row.name}的備註`} disabled={disabled} value={row.note} onBlur={onTouch} onChange={(e) => patch(index, { note: e.target.value })} />
                </TableCell>
                <TableCell>
                  <Button type="button" variant="ghost" size="sm" disabled={disabled} aria-label={`從附件移除${row.name}`} onClick={() => onChange(rows.filter((_, i) => i !== index))}>
                    移除
                  </Button>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
      {!disabled && (
        <NativeSelect
          aria-label="挑一件動產加列"
          className="w-full max-w-72"
          disabled={!movables}
          value=""
          onChange={(e) => {
            const movable = movables?.find((m) => m.movableId === e.target.value);
            if (movable) onChange([...rows, annexRowOf(movable)]);
          }}
        >
          <option value="">{movables && groups.length === 0 ? '沒有其他動產可加' : '挑一件動產加列'}</option>
          {groups.map((g) => (
            <optgroup key={g.provider} label={EQUIPMENT_PROVIDER_LABELS[g.provider]}>
              {g.list.map((m) => (
                <option key={m.movableId} value={m.movableId}>
                  {`${m.kindName}${m.model ? `（${m.model}）` : ''}${m.quantity > 1 ? ` ×${m.quantity}` : ''}`}
                </option>
              ))}
            </optgroup>
          ))}
        </NativeSelect>
      )}
      {failed && (
        <p role="alert" className="text-xs text-destructive">
          動產載入失敗，暫時不能加列。重新整理頁面後再試。
        </p>
      )}
    </div>
  );
}

interface ItemRow {
  name: string;
  quantity: number;
}

/** 委託租賃的附屬設備：名稱加數量，可增減列。名稱留空的列不會存進合約。 */
function ItemsEditor({ spec, rows, disabled, onChange, onTouch }: { spec: FieldSpec; rows: ItemRow[]; disabled: boolean; onChange: (rows: ItemRow[]) => void; onTouch: () => void }) {
  const patch = (index: number, values: Partial<ItemRow>) => onChange(rows.map((row, i) => (i === index ? { ...row, ...values } : row)));
  return (
    <div id={spec.id} tabIndex={-1} className="grid gap-2 outline-none">
      {rows.map((row, index) => (
        <div key={index} className="flex flex-wrap items-center gap-2">
          <Input aria-label={`第 ${index + 1} 項設備的名稱`} className="min-w-40 flex-1" disabled={disabled} value={row.name} onBlur={onTouch} onChange={(e) => patch(index, { name: e.target.value })} />
          <Input
            aria-label={`第 ${index + 1} 項設備的數量`}
            type="number"
            inputMode="numeric"
            min={1}
            className="w-24"
            disabled={disabled}
            value={row.quantity}
            onBlur={onTouch}
            onChange={(e) => patch(index, { quantity: Math.max(1, Math.floor(Number(e.target.value)) || 1) })}
          />
          <Button type="button" variant="ghost" size="sm" disabled={disabled} aria-label={`移除第 ${index + 1} 項設備`} onClick={() => onChange(rows.filter((_, i) => i !== index))}>
            移除
          </Button>
        </div>
      ))}
      {!disabled && (
        <div>
          <Button type="button" variant="outline" size="sm" onClick={() => onChange([...rows, { name: '', quantity: 1 }])}>
            新增設備
          </Button>
        </div>
      )}
    </div>
  );
}

const BLANK_PARKING = { position: null, access: null, accessLevel: '', kind: null, level: '', number: '' };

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
    name: f.id,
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
    case 'presence':
      return (
        <label className="inline-flex min-h-6 items-center gap-2 text-sm">
          <Checkbox id={f.id} disabled={disabled} checked={value !== null && value !== undefined} onCheckedChange={(c) => onChange(c === true ? { ...BLANK_PARKING } : null)} onBlur={onTouch} aria-describedby={describedBy} />
          {f.label}
        </label>
      );
    case 'items':
      return <ItemsEditor spec={f} rows={Array.isArray(value) ? (value as ItemRow[]) : []} disabled={disabled} onChange={onChange} onTouch={onTouch} />;
    case 'equipment-annex':
      return <EquipmentAnnexEditor spec={f} rows={Array.isArray(value) ? (value as EquipmentAnnexRow[]) : []} disabled={disabled} onChange={onChange} onTouch={onTouch} />;
    case 'status-annex':
      return (
        <div id={f.id} tabIndex={-1} className="outline-none">
          <StatusAnnexEditor spec={f} annex={value as StatusAnnex} contractType={contractType} disabled={disabled} onChange={onChange} onTouch={onTouch} />
        </div>
      );
    case 'email':
      return <Input {...common} type="email" inputMode="email" autoComplete={f.autoComplete} value={typeof value === 'string' ? value : ''} onChange={(e) => onChange(e.target.value)} />;
    default:
      return <Input {...common} type="text" autoComplete={f.autoComplete} value={typeof value === 'string' ? value : ''} onChange={(e) => onChange(e.target.value)} />;
  }
}

/**
 * 交付契約全文的日期（#1164）。輸入途中只改畫面上的值；離開欄位或按 Enter 才檢查並記錄，所以逐位輸入年份不會記錄中途的日期。
 * 已記錄的值變動（記錄、被清空）時由呼叫端換 key 重新掛載，欄位回到記錄的值。
 */
function ReviewDeliveryField({ field: f, contractType, disabled, review }: { field: FieldSpec; contractType: ContractType; disabled: boolean; review: ReviewFieldProps }) {
  const [draft, setDraft] = useState(review.on ?? '');
  const [localError, setLocalError] = useState<string | null>(null);
  const error = localError ?? review.error;
  const errorId = `${f.id}-error`;
  const state = reviewDeliveryState({ contractType, deliveredOn: review.on, now: review.now });
  const recordedAt = formatRecordedAt(review.at);
  const commit = () => {
    // 檢查用離開欄位當下的今天；頁面開著跨過午夜時，上限屬性仍是載入時的日期，但檢查不會誤擋
    const decision = decideReviewCommit({ draft, recorded: review.on, today: taipeiDateOf(new Date()), changedAfterDeliveryOn: review.earliest });
    if (decision.kind === 'error') setLocalError(decision.message);
    else if (decision.kind === 'record') review.onRecord(decision.date);
    else if (!draft) setDraft(review.on ?? '');
  };
  const showCleared = review.cleared && !review.on;
  const earliestId = `${f.id}-earliest`;
  // 審閱期只擋線上送簽。還沒選或選紙本時只說有沒有記錄，不寫可簽日與能不能送簽（#1137）
  const online = review.method === 'online';
  const neutral = review.on ? REVIEW_DELIVERY_TEXT.recorded : REVIEW_DELIVERY_TEXT.unrecordedOptional;
  const status = !online ? neutral : state.status === 'waiting' ? state.blockReason : state.status === 'ready' ? (state.required ? REVIEW_DELIVERY_TEXT.ready : REVIEW_DELIVERY_TEXT.recorded) : state.required ? REVIEW_DELIVERY_TEXT.unrecorded : REVIEW_DELIVERY_TEXT.unrecordedOptional;
  return (
    <div className={GRID}>
      <Label htmlFor={f.id}>
        {f.label}
        {f.optional && <span className="ml-1 font-normal text-muted-foreground">（選填）</span>}
      </Label>
      <Input
        id={f.id}
        type="date"
        className="max-w-48"
        max={review.today}
        min={review.earliest ?? undefined}
        value={draft}
        disabled={disabled || review.busy}
        aria-invalid={error ? true : undefined}
        aria-describedby={[`${f.id}-hint`, review.earliest ? earliestId : null, error ? errorId : null].filter(Boolean).join(' ')}
        onChange={(e) => {
          setDraft(e.target.value);
          setLocalError(null);
          review.onEdit();
        }}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            commit();
          }
        }}
      />
      <p id={`${f.id}-hint`} className={HINT}>
        {f.hint}
      </p>
      {review.earliest && (
        <p id={earliestId} className={HINT}>{REVIEW_DELIVERY_TEXT.earliest(formatFullDate(review.earliest))}</p>
      )}
      {showCleared && (
        <p role="status" className="text-xs font-medium">
          {REVIEW_DELIVERY_TEXT.cleared}
        </p>
      )}
      {review.on && (
        <dl className="grid grid-cols-[max-content_1fr] gap-x-3 gap-y-0.5 text-sm">
          <dt className="text-muted-foreground">{REVIEW_DELIVERY_TEXT.deliveredOnLabel}</dt>
          <dd>{formatFullDate(review.on)}</dd>
          {online && state.signableOn && (
            <>
              <dt className="text-muted-foreground">{REVIEW_DELIVERY_TEXT.signableOnLabel}</dt>
              <dd>{earliestSendText(state.signableOn)}</dd>
            </>
          )}
          {recordedAt && (
            <>
              <dt className="text-muted-foreground">{REVIEW_DELIVERY_TEXT.recordedAtLabel}</dt>
              <dd>{recordedAt}</dd>
            </>
          )}
        </dl>
      )}
      {!showCleared && status && (
        <p className="text-xs">
          {status}
        </p>
      )}
      {review.message && !error && (
        <p role="status" className="text-xs">
          {review.message}
        </p>
      )}
      {error && (
        <p id={errorId} role="alert" className="text-xs text-destructive">
          {error}
        </p>
      )}
    </div>
  );
}

/** 欄位旁的原因。缺不缺由呼叫端決定（畫面缺項與 Email 規則）；Email 已經填了卻仍有問題，代表格式不對，說明格式。標籤以英文字母結尾時，和後面的字之間補一個空格。 */
function missingReason(f: FieldSpec, value: unknown): string {
  const label = /[A-Za-z0-9]$/.test(f.label) ? `${f.label} ` : f.label;
  if (f.kind === 'email' && typeof value === 'string' && value.trim() !== '') return `${label}的格式不對，請填完整的 Email，例如 name@example.com`;
  return `${label}還沒填`;
}

export default function DraftFormView({ spec, fields, contractType, missingIds, touchedIds, disabled, onChange, onTouch, review, tenantEmailNotice = null, mandatorReminder = null }: DraftFormViewProps) {
  return (
    <div className="flex flex-col gap-6">
      {spec.readouts.map((readout) => (
        <Readout key={readout.id} readout={readout} missingIds={missingIds} reminder={disabled ? null : mandatorReminder} />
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
              if (f.id === REVIEW_ANCHOR) return <ReviewDeliveryField key={`${f.id}-${review.on ?? ''}`} field={f} contractType={contractType} disabled={disabled} review={review} />;
              const value = getAt(fields, f.path);
              const missing = missingIds.has(f.id) && touchedIds.has(f.id);
              const notice = f.id === TENANT_EMAIL_ANCHOR ? tenantEmailNotice : null;
              const describedBy = [f.hint ? `${f.id}-hint` : null, missing ? `${f.id}-msg` : null, notice ? `${f.id}-notice` : null].filter(Boolean).join(' ') || undefined;
              return (
                <div key={f.id} className={GRID}>
                  {f.kind !== 'check' && f.kind !== 'presence' && (
                    <Label htmlFor={f.kind === 'checks' || f.kind === 'status-annex' || f.kind === 'period' || f.kind === 'items' || f.kind === 'equipment-annex' ? undefined : f.id}>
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
                  {notice && (
                    <p id={`${f.id}-notice`} role="status" className="text-xs">
                      {notice}
                    </p>
                  )}
                  {missing && (
                    <p id={`${f.id}-msg`} className="text-xs text-destructive">
                      {missingReason(f, value)}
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
