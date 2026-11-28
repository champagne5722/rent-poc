'use client';

import { useEffect, useRef, useState } from 'react';
import { Button, Input, Radio, Select, Typography } from 'antd';
import { DeleteOutlined, PlusOutlined } from '@ant-design/icons';
import {
  OWNERSHIP_TYPES,
  OWNERSHIP_TYPE_LABELS,
  REASON_OTHER_MAX,
  REGISTRATION_DATE_MIN,
  REGISTRATION_REASONS,
  REGISTRATION_REASON_OTHER,
  ROSTER_MAX_ROWS,
  taipeiToday,
  type OwnershipType,
  type RegistrationReason,
} from '@/lib/ownership/roster';
import { APPLICANT_REGISTRATION_HINT, OWNERSHIP_ROSTER_NOTICE, REGISTRATION_LABELS } from '@/lib/ownership/messages';
import {
  ROSTER_FIELD,
  addRow,
  canAddRow,
  canRemoveRow,
  registrationHintVisible,
  removeRow,
  rosterSumView,
  setApplicant,
  setPrintedOn,
  setType,
  updateRow,
  type RosterFieldErrors,
  type RosterFormError,
  type RosterFormState,
} from '@/lib/ownership/roster-form';
import styles from './RosterEditor.module.css';

// 審核台的所有權部表單（MIL-223 畫面段）。受控元件：狀態與驗證在 src/lib/ownership/roster-form.ts，這裡只管輸入與顯示。
// 欄位錯誤在離開欄位（blur）或送出後才顯示。重複的列用「第 n 列的…」當可存取名稱。
// 新增列後焦點移到新列的遮罩姓名，刪除列後移到相鄰列，鍵盤能完成新增、刪除與選擇。
// 每一列另有登記日期、原因發生日期、登記原因（MIL-237 畫面段）。三項都不是必填。選單用 REGISTRATION_REASONS，選「其他」才出現文字欄。
// 申請人那一列有項目沒填時顯示建議填寫的提示，不擋送出。

export interface RosterEditorProps {
  value: RosterFormState;
  onChange: (next: RosterFormState) => void;
  /** 目前表單的全部錯誤。要不要顯示由元件依 blur 與 submitted 決定。 */
  errors: RosterFieldErrors;
  /** 已按過送出：所有錯誤都顯示。 */
  submitted: boolean;
  /** route 回的錯誤。一律顯示，欄位一改就由上層清掉。 */
  serverError?: RosterFormError | null;
  disabled?: boolean;
  /** 測試與預覽用：固定今天的日期，不傳就用現在。 */
  today?: string;
}

const REASON_OPTIONS = REGISTRATION_REASONS.map((r) => ({ value: r, label: r }));

const TYPE_HINTS: Readonly<Record<OwnershipType, string>> = {
  sole: '單獨所有只有一列，應有部分固定是 1/1，申請人就是這一列。',
  common: '分別共有：每一列都填應有部分，合計必須等於 1。每一列都留白時，系統推定均等。',
  joint: '公同共有：應有部分得留白，留白時系統推定均等。填了就必須每一列都填，合計等於 1。',
};

/** 把焦點移到某個欄位。申請人是一組單選，移到第一個選項。找不到元素時回 false。 */
export function focusRosterField(field: string): boolean {
  const el =
    field === ROSTER_FIELD.applicant
      ? (document.querySelector('input[name="roster-applicant"]') as HTMLElement | null)
      : document.getElementById(field);
  if (!el) return false;
  el.focus();
  return true;
}

function FieldError({ field, message }: { field: string; message: string | undefined }) {
  if (!message) return null;
  return (
    <div id={`${field}-error`} className={styles.error}>
      {message}
    </div>
  );
}

export default function RosterEditor({ value, onChange, errors, submitted, serverError = null, disabled = false, today }: RosterEditorProps) {
  const [touched, setTouched] = useState<ReadonlySet<string>>(new Set());
  const pendingFocus = useRef<string | null>(null);

  // 新增或刪除列之後，等新畫面出來再移焦點
  useEffect(() => {
    if (pendingFocus.current) {
      focusRosterField(pendingFocus.current);
      pendingFocus.current = null;
    }
  });

  const touch = (field: string) => setTouched((prev) => (prev.has(field) ? prev : new Set(prev).add(field)));
  const messageFor = (field: string): string | undefined => {
    if (serverError?.field === field) return serverError.message;
    return submitted || touched.has(field) ? errors[field] : undefined;
  };
  const invalid = (field: string) => (messageFor(field) ? { 'aria-invalid': true, 'aria-describedby': `${field}-error` } : {});
  // 登記資料的欄位：錯誤文字與建議填寫的提示都能關聯。
  const registrationAria = (field: string, hintId: string | undefined) => {
    const ids = [messageFor(field) && `${field}-error`, hintId].filter(Boolean).join(' ');
    return { ...(messageFor(field) ? { 'aria-invalid': true as const } : {}), ...(ids ? { 'aria-describedby': ids } : {}) };
  };
  const printedValid = /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(value.printedOn) ? value.printedOn : null;
  const dateCeiling = printedValid ?? today ?? taipeiToday(new Date());

  const multi = value.type === 'common' || value.type === 'joint';
  const sum = rosterSumView(value);
  const sumTouched = submitted || value.rows.some((_, i) => touched.has(ROSTER_FIELD.num(i)) || touched.has(ROSTER_FIELD.den(i)));
  const sumIsError = (sum.kind === 'under' || sum.kind === 'over' || sum.kind === 'incomplete') && sumTouched;
  const rowsMessage = messageFor(ROSTER_FIELD.rows);
  const summaryMessage = messageFor(ROSTER_FIELD.summary);
  const applicantMessage = messageFor(ROSTER_FIELD.applicant);
  const listDescribedBy = [applicantMessage && `${ROSTER_FIELD.applicant}-error`, rowsMessage && `${ROSTER_FIELD.rows}-error`].filter(Boolean).join(' ') || undefined;

  const registrationBlock = (i: number) => {
    const row = value.rows[i];
    const n = i + 1;
    const hintId = registrationHintVisible(value, i) ? `roster-row-${i}-registration-hint` : undefined;
    const causeCeiling = row.registeredOn !== '' && row.registeredOn <= dateCeiling ? row.registeredOn : dateCeiling;
    const reasonOtherShown = row.reason === REGISTRATION_REASON_OTHER;
    return (
      <div className={styles.registration}>
        <div className={styles.registrationGrid}>
          <div className={styles.field}>
            <label htmlFor={ROSTER_FIELD.registeredOn(i)}>{REGISTRATION_LABELS.registeredOn}</label>
            <Input
              id={ROSTER_FIELD.registeredOn(i)}
              name={`roster-row-${i}-registered-on`}
              aria-label={`第 ${n} 列的${REGISTRATION_LABELS.registeredOn}`}
              type="date"
              className={styles.dateInput}
              min={REGISTRATION_DATE_MIN}
              max={dateCeiling}
              autoComplete="off"
              value={row.registeredOn}
              onChange={(e) => onChange(updateRow(value, i, { registeredOn: e.target.value }))}
              onBlur={() => touch(ROSTER_FIELD.registeredOn(i))}
              {...registrationAria(ROSTER_FIELD.registeredOn(i), hintId)}
            />
            <FieldError field={ROSTER_FIELD.registeredOn(i)} message={messageFor(ROSTER_FIELD.registeredOn(i))} />
          </div>

          <div className={styles.field}>
            <label htmlFor={ROSTER_FIELD.causeOn(i)}>{REGISTRATION_LABELS.causeOccurredOn}</label>
            <Input
              id={ROSTER_FIELD.causeOn(i)}
              name={`roster-row-${i}-cause-on`}
              aria-label={`第 ${n} 列的${REGISTRATION_LABELS.causeOccurredOn}`}
              type="date"
              className={styles.dateInput}
              min={REGISTRATION_DATE_MIN}
              max={causeCeiling}
              autoComplete="off"
              value={row.causeOn}
              onChange={(e) => onChange(updateRow(value, i, { causeOn: e.target.value }))}
              onBlur={() => touch(ROSTER_FIELD.causeOn(i))}
              {...registrationAria(ROSTER_FIELD.causeOn(i), hintId)}
            />
            <FieldError field={ROSTER_FIELD.causeOn(i)} message={messageFor(ROSTER_FIELD.causeOn(i))} />
          </div>

          <div className={styles.field}>
            <label htmlFor={ROSTER_FIELD.reason(i)}>{REGISTRATION_LABELS.reason}</label>
            <Select<RegistrationReason>
              id={ROSTER_FIELD.reason(i)}
              aria-label={`第 ${n} 列的${REGISTRATION_LABELS.reason}`}
              className={styles.reasonSelect}
              options={REASON_OPTIONS}
              allowClear
              placeholder="未選"
              value={row.reason === '' ? undefined : row.reason}
              onChange={(v) => {
                touch(ROSTER_FIELD.reason(i));
                onChange(updateRow(value, i, { reason: v ?? '' }));
              }}
              onBlur={() => touch(ROSTER_FIELD.reason(i))}
              status={messageFor(ROSTER_FIELD.reason(i)) ? 'error' : undefined}
              {...registrationAria(ROSTER_FIELD.reason(i), hintId)}
            />
            <FieldError field={ROSTER_FIELD.reason(i)} message={messageFor(ROSTER_FIELD.reason(i))} />
          </div>

          {reasonOtherShown && (
            <div className={styles.field}>
              <label htmlFor={ROSTER_FIELD.reasonOther(i)}>{REGISTRATION_LABELS.reasonOther}</label>
              <Input
                id={ROSTER_FIELD.reasonOther(i)}
                name={`roster-row-${i}-reason-other`}
                aria-label={`第 ${n} 列的${REGISTRATION_LABELS.reasonOther}`}
                maxLength={REASON_OTHER_MAX}
                autoComplete="off"
                value={row.reasonOther}
                onChange={(e) => onChange(updateRow(value, i, { reasonOther: e.target.value }))}
                onBlur={() => touch(ROSTER_FIELD.reasonOther(i))}
                {...invalid(ROSTER_FIELD.reasonOther(i))}
              />
              <FieldError field={ROSTER_FIELD.reasonOther(i)} message={messageFor(ROSTER_FIELD.reasonOther(i))} />
            </div>
          )}
        </div>
        {hintId && (
          <Typography.Text id={hintId} type="secondary" className="type-caption">
            {APPLICANT_REGISTRATION_HINT}
          </Typography.Text>
        )}
      </div>
    );
  };

  return (
    <fieldset className={styles.root} disabled={disabled}>
      <legend className={styles.legend}>謄本的所有權部</legend>
      <Typography.Text type="secondary" className="type-caption">
        {OWNERSHIP_ROSTER_NOTICE}
      </Typography.Text>

      <div className={styles.field}>
        <label htmlFor={ROSTER_FIELD.printedOn}>謄本列印日期</label>
        <Input
          id={ROSTER_FIELD.printedOn}
          name="roster-printed-on"
          type="date"
          className={styles.dateInput}
          max={today ?? taipeiToday(new Date())}
          value={value.printedOn}
          autoComplete="off"
          onChange={(e) => onChange(setPrintedOn(value, e.target.value))}
          onBlur={() => touch(ROSTER_FIELD.printedOn)}
          {...invalid(ROSTER_FIELD.printedOn)}
        />
        <FieldError field={ROSTER_FIELD.printedOn} message={messageFor(ROSTER_FIELD.printedOn)} />
      </div>

      <fieldset id={ROSTER_FIELD.type} tabIndex={-1} className={styles.group} aria-describedby={value.type ? `${ROSTER_FIELD.type}-hint` : undefined}>
        <legend>共有的類型</legend>
        <Radio.Group
          name="roster-type"
          value={value.type ?? undefined}
          onChange={(e) => {
            touch(ROSTER_FIELD.type);
            onChange(setType(value, e.target.value as OwnershipType));
          }}
          options={OWNERSHIP_TYPES.map((t) => ({ value: t, label: OWNERSHIP_TYPE_LABELS[t] }))}
        />
        {value.type && (
          <Typography.Text id={`${ROSTER_FIELD.type}-hint`} type="secondary" className="type-caption">
            {TYPE_HINTS[value.type]}
          </Typography.Text>
        )}
        <FieldError field={ROSTER_FIELD.type} message={messageFor(ROSTER_FIELD.type)} />
      </fieldset>

      {value.type && (
        <>
          <ol className={styles.rows} id={ROSTER_FIELD.rows} tabIndex={-1} aria-label="所有權部的列" aria-describedby={listDescribedBy}>
            {value.rows.map((row, i) => {
              const n = i + 1;
              return (
                <li key={row.key} className={styles.row}>
                  <fieldset className={styles.rowGroup}>
                    <legend>第 {n} 列</legend>
                    <div className={styles.rowGrid}>
                      <div className={styles.field}>
                        <label htmlFor={ROSTER_FIELD.seq(i)}>登記次序</label>
                        <Input
                          id={ROSTER_FIELD.seq(i)}
                          name={`roster-row-${i}-seq`}
                          aria-label={`第 ${n} 列的登記次序`}
                          className={styles.seqInput}
                          inputMode="numeric"
                          maxLength={4}
                          placeholder="0001"
                          autoComplete="off"
                          value={row.seq}
                          onChange={(e) => onChange(updateRow(value, i, { seq: e.target.value }))}
                          onBlur={() => touch(ROSTER_FIELD.seq(i))}
                          {...invalid(ROSTER_FIELD.seq(i))}
                        />
                        <FieldError field={ROSTER_FIELD.seq(i)} message={messageFor(ROSTER_FIELD.seq(i))} />
                      </div>

                      <div className={styles.field}>
                        <label htmlFor={ROSTER_FIELD.holder(i)}>遮罩姓名</label>
                        <Input
                          id={ROSTER_FIELD.holder(i)}
                          name={`roster-row-${i}-holder`}
                          aria-label={`第 ${n} 列的遮罩姓名`}
                          autoComplete="off"
                          value={row.holder}
                          onChange={(e) => onChange(updateRow(value, i, { holder: e.target.value }))}
                          onBlur={() => touch(ROSTER_FIELD.holder(i))}
                          {...invalid(ROSTER_FIELD.holder(i))}
                        />
                        <FieldError field={ROSTER_FIELD.holder(i)} message={messageFor(ROSTER_FIELD.holder(i))} />
                      </div>

                      <div className={styles.field}>
                        <label htmlFor={ROSTER_FIELD.num(i)}>應有部分</label>
                        {multi ? (
                          <>
                            <div className={styles.share}>
                              <Input
                                id={ROSTER_FIELD.num(i)}
                                name={`roster-row-${i}-num`}
                                aria-label={`第 ${n} 列的應有部分的分子`}
                                className={styles.shareInput}
                                inputMode="numeric"
                                autoComplete="off"
                                value={row.num}
                                onChange={(e) => onChange(updateRow(value, i, { num: e.target.value }))}
                                onBlur={() => touch(ROSTER_FIELD.num(i))}
                                {...invalid(ROSTER_FIELD.num(i))}
                              />
                              <span aria-hidden="true">/</span>
                              <Input
                                id={ROSTER_FIELD.den(i)}
                                name={`roster-row-${i}-den`}
                                aria-label={`第 ${n} 列的應有部分的分母`}
                                className={styles.shareInput}
                                inputMode="numeric"
                                autoComplete="off"
                                value={row.den}
                                onChange={(e) => onChange(updateRow(value, i, { den: e.target.value }))}
                                onBlur={() => touch(ROSTER_FIELD.den(i))}
                                {...invalid(ROSTER_FIELD.den(i))}
                              />
                            </div>
                            <FieldError field={ROSTER_FIELD.num(i)} message={messageFor(ROSTER_FIELD.num(i))} />
                          </>
                        ) : (
                          <Typography.Text id={ROSTER_FIELD.num(i)} className={styles.fixedShare}>
                            1/1（固定）
                          </Typography.Text>
                        )}
                      </div>

                      <div className={styles.rowActions}>
                        {multi ? (
                          <Radio
                            id={`roster-row-${i}-applicant`}
                            name="roster-applicant"
                            checked={row.applicant}
                            onChange={() => {
                              touch(ROSTER_FIELD.applicant);
                              onChange(setApplicant(value, i));
                            }}
                          >
                            申請人是第 {n} 列
                          </Radio>
                        ) : (
                          <Typography.Text type="secondary">申請人是這一列</Typography.Text>
                        )}
                        {canRemoveRow(value) && (
                          <Button
                            icon={<DeleteOutlined aria-hidden="true" />}
                            onClick={() => {
                              pendingFocus.current = ROSTER_FIELD.holder(Math.min(i, value.rows.length - 2));
                              onChange(removeRow(value, i));
                            }}
                          >
                            刪除第 {n} 列
                          </Button>
                        )}
                      </div>
                    </div>
                    {registrationBlock(i)}
                  </fieldset>
                </li>
              );
            })}
          </ol>
          <FieldError field={ROSTER_FIELD.applicant} message={applicantMessage} />
          <FieldError field={ROSTER_FIELD.rows} message={rowsMessage} />

          {canAddRow(value) && (
            <div>
              <Button
                icon={<PlusOutlined aria-hidden="true" />}
                onClick={() => {
                  pendingFocus.current = ROSTER_FIELD.holder(value.rows.length);
                  onChange(addRow(value));
                }}
              >
                新增一列
              </Button>
            </div>
          )}
          {multi && value.rows.length >= ROSTER_MAX_ROWS && <Typography.Text type="secondary">所有權部最多 {ROSTER_MAX_ROWS} 列。</Typography.Text>}

          {multi && (
            <div id={ROSTER_FIELD.sum} tabIndex={-1} role="status" aria-live="polite" aria-atomic="true" className={sumIsError ? styles.sumError : styles.sum}>
              {sum.message}
            </div>
          )}
        </>
      )}
      <div id={ROSTER_FIELD.summary} tabIndex={-1}>
        <FieldError field={ROSTER_FIELD.summary} message={summaryMessage} />
      </div>
    </fieldset>
  );
}
