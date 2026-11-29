'use client';

import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { App as AntApp, Alert, Button, Descriptions, Flex, Input } from 'antd';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { SETTLEMENT_NOTE_MAX, type SettlementRecord } from '@/lib/case-settlement/types';
import { formatTaipei } from '@/lib/case-display';
import type { CaseState } from '@/lib/cases';
import { SETTLEMENT_TEXT, settlementMethodLabel } from '@/lib/labels/case-settlement-labels';
import { shortUlid } from '@/lib/pg/ulid';
import ConfirmButton from '../inspection/ConfirmButton';
import { getSettlement, recordSettlement, settlementEvidenceUrl, type SettlementReadResult } from './settlement-api';
import {
  emptySettlementForm,
  firstSettlementError,
  hasSettlementErrors,
  settlementAriaProps,
  todayInTaipei,
  toSettlementFormData,
  validateSettlement,
  type SettlementField,
  type SettlementForm,
} from './settlement-form';
import styles from './settlement.module.css';

// 案件詳情的「系統外結算」區段（MIL-243 畫面段）。業者在系統外結算與返還押金，回這裡記一筆紀錄，案件就結案。
// 元件自己讀 GET /api/cases/[id]/settlement，用 meta.canClose 決定顯示表單。讀不到（404）時什麼都不顯示。
// 成功後呼叫 router.refresh()，案件狀態與下一步會更新。委託管理案件沒有結算，CaseDetail 不顯示這一區。
// 承租人端與屋主端不顯示結算紀錄，所以 CaseDetail 只在主辦組織的可寫入版本放這一區。

export interface CaseSettlementPanelProps {
  caseId: string;
  caseState: CaseState;
}

export type SettlementLoad = { status: 'loading' } | { status: 'unavailable' } | ({ status: 'ready' } & SettlementReadResult);

export interface SettlementSubmit {
  busy: boolean;
  /** 上一次記錄失敗的固定文字。沒有失敗是 null。 */
  failure: string | null;
  /** 被未結束的轉租案件擋下時的清單。 */
  subleases: { ids: string[]; total: number } | null;
  onSubmit: (data: FormData) => Promise<boolean>;
  onDismissFailure: () => void;
}

/** 讀取與記錄的狀態。 */
export function useSettlementPanel(caseId: string) {
  const { message } = AntApp.useApp();
  const router = useRouter();
  const [load, setLoad] = useState<SettlementLoad>({ status: 'loading' });
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [subleases, setSubleases] = useState<{ ids: string[]; total: number } | null>(null);

  const reload = useCallback(async () => {
    const result = await getSettlement(caseId);
    setLoad(result.ok ? { status: 'ready', ...result.data } : { status: 'unavailable' });
  }, [caseId]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- 載入資料後設定狀態是這個元件的用途
    void reload();
  }, [reload]);

  const onSubmit = async (data: FormData): Promise<boolean> => {
    setBusy(true);
    setFailure(null);
    setSubleases(null);
    try {
      const result = await recordSettlement(caseId, data);
      if (!result.ok) {
        setFailure(result.message);
        setSubleases(result.subleases ?? null);
        return false;
      }
      message.success(SETTLEMENT_TEXT.recorded);
      await reload();
      router.refresh();
      return true;
    } finally {
      setBusy(false);
    }
  };

  const submit: SettlementSubmit = {
    busy,
    failure,
    subleases,
    onSubmit,
    onDismissFailure: () => {
      setFailure(null);
      setSubleases(null);
    },
  };
  return { load, submit };
}

export default function CaseSettlementPanel(props: CaseSettlementPanelProps) {
  const { load, submit } = useSettlementPanel(props.caseId);
  return <SettlementPanelBody {...props} load={load} submit={submit} />;
}

export interface SettlementPanelBodyProps extends CaseSettlementPanelProps {
  load: SettlementLoad;
  submit: SettlementSubmit;
  /** 測試用：指定台北時間的今天。 */
  today?: string;
}

/** 區段的畫面。不碰網路，讀到什麼就畫什麼，方便測試。 */
export function SettlementPanelBody({ caseId, caseState, load, submit, today }: SettlementPanelBodyProps) {
  if (load.status === 'loading') return <progress aria-label={SETTLEMENT_TEXT.loading} />;
  // 讀不到（404 或網路失敗）時不顯示任何東西
  if (load.status === 'unavailable') return null;

  if (load.record) return <SettlementRecordView caseId={caseId} record={load.record} />;

  if (load.canClose) return <SettlementFormView submit={submit} today={today} />;

  const reason =
    caseState === 'settling' ? SETTLEMENT_TEXT.noPermission : caseState === 'closed' ? SETTLEMENT_TEXT.closedWithoutRecord : SETTLEMENT_TEXT.notYetSettling;
  return <Alert type="info" showIcon title={reason} />;
}

/** 結案後的唯讀顯示：結算日、備註、方式、記錄時間，有證明檔時附下載連結。 */
function SettlementRecordView({ caseId, record }: { caseId: string; record: SettlementRecord }) {
  const headingId = useId();
  return (
    <section aria-labelledby={headingId} className={styles.panel}>
      <h4 id={headingId} className={`${styles.recordTitle} type-body`}>
        {SETTLEMENT_TEXT.recordTitle}
      </h4>
      <Descriptions
        column={1}
        size="small"
        items={[
          { key: 'settledOn', label: SETTLEMENT_TEXT.recordSettledOn, children: record.settledOn },
          { key: 'method', label: SETTLEMENT_TEXT.recordMethod, children: settlementMethodLabel(record.method) },
          { key: 'note', label: SETTLEMENT_TEXT.recordNote, children: <span className={styles.recordNote}>{record.note}</span> },
          { key: 'recordedAt', label: SETTLEMENT_TEXT.recordRecordedAt, children: formatTaipei(record.recordedAt) },
          {
            key: 'evidence',
            label: SETTLEMENT_TEXT.recordEvidence,
            children: record.hasEvidence ? (
              <a href={settlementEvidenceUrl(caseId)} download>
                {record.evidenceName ? SETTLEMENT_TEXT.evidenceDownload(record.evidenceName) : SETTLEMENT_TEXT.evidenceDownloadFallback}
              </a>
            ) : (
              SETTLEMENT_TEXT.recordNoEvidence
            ),
          },
        ]}
      />
    </section>
  );
}

/** 記錄表單。欄位錯誤在離開欄位或按下按鈕後才顯示。通過檢查後才開確認視窗。 */
function SettlementFormView({ submit, today }: { submit: SettlementSubmit; today?: string }) {
  const scope = useId();
  const [todayValue] = useState(() => today ?? todayInTaipei());
  const [form, setForm] = useState<SettlementForm>(() => emptySettlementForm(todayValue));
  const [touched, setTouched] = useState<ReadonlySet<SettlementField>>(new Set());
  const [submitted, setSubmitted] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  const errors = validateSettlement(form, todayValue);
  const shown = (field: SettlementField): string | undefined => (submitted || touched.has(field) ? errors[field] : undefined);
  const touch = (field: SettlementField) => setTouched((prev) => new Set(prev).add(field));
  const idOf = (field: SettlementField) => `${scope}-settlement-${field}`;
  const set = <K extends keyof SettlementForm>(field: K, value: SettlementForm[K]) => setForm((f) => ({ ...f, [field]: value }));
  const aria = (field: SettlementField, hint: boolean) => settlementAriaProps(idOf(field), shown(field), hint);

  // 按下「記錄並結案」：先檢查欄位，有錯就把焦點移到第一個錯誤欄位，不開確認視窗
  const beforeOpen = (): boolean => {
    setSubmitted(true);
    const found = validateSettlement(form, todayValue);
    if (!hasSettlementErrors(found)) return true;
    const first = firstSettlementError(found);
    if (first) window.setTimeout(() => document.getElementById(idOf(first))?.focus(), 0);
    return false;
  };

  const confirm = async () => {
    // 失敗時不清空輸入。成功後案件已結案，這個表單會被唯讀顯示取代
    await submit.onSubmit(toSettlementFormData(form));
  };

  const onFile = (file: File | null) => {
    set('evidence', file);
    touch('evidence');
  };
  const clearFile = () => {
    if (fileRef.current) fileRef.current.value = '';
    set('evidence', null);
  };

  const noteLength = [...form.note.trim()].length;

  return (
    <form className={styles.form} aria-labelledby={`${scope}-title`} noValidate onSubmit={(e) => e.preventDefault()}>
      <Flex vertical gap="middle">
        <h4 id={`${scope}-title`} className={`${styles.formTitle} type-body`}>
          {SETTLEMENT_TEXT.formTitle}
        </h4>
        <Alert type="info" showIcon title={SETTLEMENT_TEXT.formNotice} />

        {submit.subleases ? (
          <Alert
            type="warning"
            showIcon
            title={SETTLEMENT_TEXT.subleasesTitle}
            closable
            onClose={submit.onDismissFailure}
            description={
              <div>
                <div>{SETTLEMENT_TEXT.subleasesLead(submit.subleases.total)}</div>
                {submit.subleases.total > submit.subleases.ids.length && <div>{SETTLEMENT_TEXT.subleasesTruncated(submit.subleases.ids.length, submit.subleases.total)}</div>}
                <ul className={styles.subleaseList}>
                  {submit.subleases.ids.map((id) => (
                    <li key={id}>
                      <Link href={`/cases/${id}`}>{SETTLEMENT_TEXT.subleaseLink(shortUlid(id) || id)}</Link>
                    </li>
                  ))}
                </ul>
              </div>
            }
          />
        ) : (
          submit.failure && <Alert type="error" showIcon title={submit.failure} closable onClose={submit.onDismissFailure} />
        )}

        <div className={styles.field}>
          <label htmlFor={idOf('settledOn')} className={styles.fieldLabel}>
            {SETTLEMENT_TEXT.settledOn}
          </label>
          <Input
            id={idOf('settledOn')}
            name="settledOn"
            type="date"
            max={todayValue}
            className={styles.dateInput}
            value={form.settledOn}
            status={shown('settledOn') ? 'error' : undefined}
            {...aria('settledOn', true)}
            onChange={(e) => set('settledOn', e.target.value)}
            onBlur={() => touch('settledOn')}
          />
          <Hint id={`${idOf('settledOn')}-hint`} text={SETTLEMENT_TEXT.settledOnHint} />
          <FieldError id={`${idOf('settledOn')}-error`} text={shown('settledOn')} />
        </div>

        <div className={styles.field}>
          <label htmlFor={idOf('note')} className={styles.fieldLabel}>
            {SETTLEMENT_TEXT.note}
          </label>
          <Input.TextArea
            id={idOf('note')}
            name="note"
            rows={4}
            value={form.note}
            status={shown('note') ? 'error' : undefined}
            {...aria('note', true)}
            onChange={(e) => set('note', e.target.value)}
            onBlur={() => touch('note')}
          />
          <Hint id={`${idOf('note')}-hint`} text={SETTLEMENT_TEXT.noteHint} />
          <span className={`${styles.counter} type-caption`}>{SETTLEMENT_TEXT.noteCounter(noteLength, SETTLEMENT_NOTE_MAX)}</span>
          <FieldError id={`${idOf('note')}-error`} text={shown('note')} />
        </div>

        <div className={styles.field}>
          <label htmlFor={idOf('evidence')} className={styles.fieldLabel}>
            {SETTLEMENT_TEXT.evidence}
          </label>
          <div className={styles.fileRow}>
            <input
              ref={fileRef}
              id={idOf('evidence')}
              name="evidence"
              type="file"
              accept="application/pdf,image/jpeg,image/png"
              className={styles.fileInput}
              {...aria('evidence', true)}
              onChange={(e) => onFile(e.target.files?.[0] ?? null)}
            />
            {form.evidence && (
              <Button type="link" size="small" onClick={clearFile}>
                {SETTLEMENT_TEXT.evidenceRemove}
              </Button>
            )}
          </div>
          <Hint id={`${idOf('evidence')}-hint`} text={SETTLEMENT_TEXT.evidenceHint} />
          <FieldError id={`${idOf('evidence')}-error`} text={shown('evidence')} />
        </div>

        <div>
          <ConfirmButton
            type="primary"
            label={SETTLEMENT_TEXT.submit}
            title={SETTLEMENT_TEXT.confirmTitle}
            body={SETTLEMENT_TEXT.confirmBody}
            okText={SETTLEMENT_TEXT.confirmOk}
            cancelText={SETTLEMENT_TEXT.confirmCancel}
            loading={submit.busy}
            onBeforeOpen={beforeOpen}
            onConfirm={confirm}
          />
        </div>
      </Flex>
    </form>
  );
}

function FieldError({ id, text }: { id: string; text: string | undefined }) {
  if (!text) return null;
  return (
    <span id={id} className={`${styles.fieldError} type-caption`}>
      {text}
    </span>
  );
}

function Hint({ id, text }: { id: string; text: string }) {
  return (
    <span id={id} className={`${styles.fieldHint} type-caption`}>
      {text}
    </span>
  );
}
