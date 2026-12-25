'use client';

import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { App as AntApp, Alert, Button, Descriptions, Flex, Input, Modal, Tag, Typography } from 'antd';
import { useRouter } from 'next/navigation';
import { formatTaipei } from '@/lib/case-display';
import { EXTERNAL_COMPLETION_NOTE_MAX, type ExternalCompletionRecord } from '@/lib/inspection-external-completion/types';
import type { CertificateExternalCompletionSummary } from '@/lib/inspection-records/types';
import { EXTERNAL_COMPLETION_TEXT } from '@/lib/labels/inspection-external-completion-labels';
import {
  externalCompletionScanUrl,
  getExternalCompletion,
  recordExternalCompletion,
  type ExternalCompletionReadResult,
} from '@/lib/inspection-external-completion/external-completion-api';
import {
  emptyExternalCompletionForm,
  externalCompletionAriaProps,
  firstExternalCompletionError,
  hasExternalCompletionErrors,
  todayInTaipei,
  toExternalCompletionFormData,
  validateExternalCompletion,
  type ExternalCompletionField,
  type ExternalCompletionForm,
} from './external-completion-form';
import styles from './inspection.module.css';

// 點交證明「在系統外完成」的入口、確認視窗與唯讀顯示（MIL-254 畫面段）。放在案件詳情退租區塊的點交證明區塊裡。
// 入口顯示與否看 GET .../external-completion 的 meta.canRecord。meta.blocker 是 certificate_signing 時，只說明要先撤回。
// 記錄後不能改也不能刪，所以記錄後只有唯讀顯示。承租人與出租人讀不到備註與掃描檔，他們用點交資料裡的摘要。
// 文字不寫「視為完成」。平台只記錄業者說的事實。

export type ExternalCompletionLoad = { status: 'loading' } | { status: 'unavailable' } | ({ status: 'ready' } & ExternalCompletionReadResult);

export interface ExternalCompletionSubmit {
  busy: boolean;
  /** 上一次記錄失敗的固定文字。沒有失敗是 null。 */
  failure: string | null;
  onSubmit: (data: FormData) => Promise<boolean>;
  onDismissFailure: () => void;
}

/** 區塊要用的全部狀態。沒有傳給區塊時，區塊的行為與沒有這個功能時相同。 */
export interface ExternalCompletionState {
  load: ExternalCompletionLoad;
  submit: ExternalCompletionSubmit;
  /** 點交資料裡的摘要（承租人與出租人也讀得到）。沒有記錄是 null。 */
  summary: CertificateExternalCompletionSummary | null;
  /** 測試用：指定台北時間的今天。 */
  today?: string;
}

/**
 * 讀取與記錄的狀態。refreshKey 改變時重新讀（線上的證明撤回後，blocker 會變）。
 * enabled 是 false（入住點交）時不讀，load 停在 unavailable。
 */
export function useExternalCompletion(caseId: string, inspectionId: string, enabled: boolean, refreshKey: string, summary: CertificateExternalCompletionSummary | null): ExternalCompletionState {
  const { message } = AntApp.useApp();
  const router = useRouter();
  const [load, setLoad] = useState<ExternalCompletionLoad>(enabled ? { status: 'loading' } : { status: 'unavailable' });
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);

  const reload = useCallback(async () => {
    if (!enabled) return;
    const result = await getExternalCompletion(caseId, inspectionId);
    setLoad(result.ok ? { status: 'ready', ...result.data } : { status: 'unavailable' });
  }, [caseId, inspectionId, enabled]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- 載入資料後設定狀態是這個元件的用途
    void reload();
  }, [reload, refreshKey]);

  const onSubmit = async (data: FormData): Promise<boolean> => {
    setBusy(true);
    setFailure(null);
    try {
      const result = await recordExternalCompletion(caseId, inspectionId, data);
      if (!result.ok) {
        setFailure(result.message);
        return false;
      }
      setLoad({ status: 'ready', record: result.record, canRecord: false, blocker: 'wrong_state' });
      message.success(EXTERNAL_COMPLETION_TEXT.recorded);
      router.refresh();
      return true;
    } finally {
      setBusy(false);
    }
  };

  return { load, submit: { busy, failure, onSubmit, onDismissFailure: () => setFailure(null) }, summary };
}

/** 這筆點交紀錄已經記錄過：主辦組織讀到全文，承租人與出租人只有摘要。 */
export const externalCompletionDone = (state: ExternalCompletionState | undefined): boolean =>
  state !== undefined && ((state.load.status === 'ready' && state.load.record !== null) || state.summary !== null);

/** 入口要不要顯示：能記錄，或是線上的證明簽署中（只顯示說明）。 */
export function externalCompletionEntryKind(state: ExternalCompletionState | undefined): 'record' | 'signing' | null {
  if (!state || state.load.status !== 'ready' || externalCompletionDone(state)) return null;
  if (state.load.canRecord) return 'record';
  return state.load.blocker === 'certificate_signing' ? 'signing' : null;
}

// --- 唯讀顯示 ----------------------------------------------------------------------------------------------

export interface ExternalCompletionViewProps {
  caseId: string;
  inspectionId: string;
  /** 主辦組織讀到的全文。承租人與出租人是 null。 */
  record: ExternalCompletionRecord | null;
  summary: CertificateExternalCompletionSummary | null;
}

/** 記錄之後的顯示：狀態、完成日期。主辦組織另有備註、記錄時間與掃描檔的下載連結。 */
export function ExternalCompletionView({ caseId, inspectionId, record, summary }: ExternalCompletionViewProps) {
  const completedOn = record?.completedOn ?? summary?.completedOn ?? null;
  return (
    <Flex vertical gap="small">
      <Flex align="center" gap="small" wrap>
        <Tag>{EXTERNAL_COMPLETION_TEXT.title}</Tag>
        {completedOn && (
          <Typography.Text type="secondary">
            {EXTERNAL_COMPLETION_TEXT.recordCompletedOn}：{completedOn}
          </Typography.Text>
        )}
      </Flex>
      <Typography.Text type="secondary">{record ? EXTERNAL_COMPLETION_TEXT.hostDetail : EXTERNAL_COMPLETION_TEXT.partyDetail}</Typography.Text>
      {record && (
        <Descriptions
          column={1}
          size="small"
          items={[
            { key: 'note', label: EXTERNAL_COMPLETION_TEXT.recordNote, children: <span className={styles.externalNote}>{record.note}</span> },
            { key: 'recordedAt', label: EXTERNAL_COMPLETION_TEXT.recordRecordedAt, children: formatTaipei(record.recordedAt) },
            {
              key: 'scan',
              label: EXTERNAL_COMPLETION_TEXT.recordScan,
              children: record.hasScan ? (
                <a href={externalCompletionScanUrl(caseId, inspectionId)} download>
                  {record.scanName ? EXTERNAL_COMPLETION_TEXT.scanDownload(record.scanName) : EXTERNAL_COMPLETION_TEXT.scanDownloadFallback}
                </a>
              ) : (
                EXTERNAL_COMPLETION_TEXT.recordNoScan
              ),
            },
          ]}
        />
      )}
    </Flex>
  );
}

// --- 入口與視窗 --------------------------------------------------------------------------------------------

export interface ExternalCompletionEntryProps {
  kind: 'record' | 'signing';
  submit: ExternalCompletionSubmit;
  today?: string;
}

/** 入口。能記錄時是次要按鈕，按下開確認視窗。簽署中時只有一句說明。 */
export function ExternalCompletionEntry({ kind, submit, today }: ExternalCompletionEntryProps) {
  const [open, setOpen] = useState(false);
  if (kind === 'signing') {
    return (
      <div className={styles.certificateExternal}>
        <Typography.Text type="secondary">{EXTERNAL_COMPLETION_TEXT.signingBlocked}</Typography.Text>
      </div>
    );
  }
  return (
    <div className={styles.certificateExternal}>
      <Typography.Text type="secondary">{EXTERNAL_COMPLETION_TEXT.openHint}</Typography.Text>
      <div>
        <Button onClick={() => setOpen(true)}>{EXTERNAL_COMPLETION_TEXT.openButton}</Button>
      </div>
      <Modal open={open} title={EXTERNAL_COMPLETION_TEXT.dialogTitle} footer={null} onCancel={() => setOpen(false)} destroyOnHidden>
        <ExternalCompletionDialogForm submit={submit} today={today} onClose={() => setOpen(false)} />
      </Modal>
    </div>
  );
}

export interface ExternalCompletionDialogFormProps {
  submit: ExternalCompletionSubmit;
  onClose: () => void;
  /** 測試用：指定台北時間的今天。 */
  today?: string;
}

/** 視窗裡的表單。欄位錯誤在離開欄位或按下「記錄」後才顯示。通過檢查才送出。失敗時不清空輸入。 */
export function ExternalCompletionDialogForm({ submit, onClose, today }: ExternalCompletionDialogFormProps) {
  const scope = useId();
  const [todayValue] = useState(() => today ?? todayInTaipei());
  const [form, setForm] = useState<ExternalCompletionForm>(() => emptyExternalCompletionForm(todayValue));
  const [touched, setTouched] = useState<ReadonlySet<ExternalCompletionField>>(new Set());
  const [submitted, setSubmitted] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  const errors = validateExternalCompletion(form, todayValue);
  const shown = (field: ExternalCompletionField): string | undefined => (submitted || touched.has(field) ? errors[field] : undefined);
  const touch = (field: ExternalCompletionField) => setTouched((prev) => new Set(prev).add(field));
  const idOf = (field: ExternalCompletionField) => `${scope}-external-${field}`;
  const set = <K extends keyof ExternalCompletionForm>(field: K, value: ExternalCompletionForm[K]) => setForm((f) => ({ ...f, [field]: value }));
  const aria = (field: ExternalCompletionField) => externalCompletionAriaProps(idOf(field), shown(field), true);

  const onSubmit = async () => {
    if (submit.busy) return;
    setSubmitted(true);
    const found = validateExternalCompletion(form, todayValue);
    if (hasExternalCompletionErrors(found)) {
      const first = firstExternalCompletionError(found);
      if (first) window.setTimeout(() => document.getElementById(idOf(first))?.focus(), 0);
      return;
    }
    if (await submit.onSubmit(toExternalCompletionFormData(form))) onClose();
  };

  const onFile = (file: File | null) => {
    set('scan', file);
    touch('scan');
  };
  const clearFile = () => {
    if (fileRef.current) fileRef.current.value = '';
    set('scan', null);
  };

  const noteLength = [...form.note.trim()].length;

  return (
    <form aria-label={EXTERNAL_COMPLETION_TEXT.dialogTitle} noValidate
      onSubmit={(e) => {
        // 原生送出：按鈕與 Enter 走同一條路。備註是 textarea，Enter 在裡面是換行，不會送出
        e.preventDefault();
        void onSubmit();
      }}
    >
      <Flex vertical gap="middle">
        <Alert
          type="warning"
          showIcon
          title={EXTERNAL_COMPLETION_TEXT.consequenceTitle}
          description={
            <ul className={styles.externalConsequences}>
              {EXTERNAL_COMPLETION_TEXT.consequences.map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ul>
          }
        />
        <Typography.Text type="secondary">{EXTERNAL_COMPLETION_TEXT.dialogNotice}</Typography.Text>
        {submit.failure && <Alert type="error" showIcon title={submit.failure} closable onClose={submit.onDismissFailure} />}

        <div className={styles.externalField}>
          <label htmlFor={idOf('completedOn')} className={styles.externalLabel}>
            {EXTERNAL_COMPLETION_TEXT.completedOn}
          </label>
          <Input
            id={idOf('completedOn')}
            name="completedOn"
            type="date"
            max={todayValue}
            className={styles.externalDate}
            value={form.completedOn}
            status={shown('completedOn') ? 'error' : undefined}
            {...aria('completedOn')}
            onChange={(e) => set('completedOn', e.target.value)}
            onBlur={() => touch('completedOn')}
          />
          <Hint id={`${idOf('completedOn')}-hint`} text={EXTERNAL_COMPLETION_TEXT.completedOnHint} />
          <FieldError id={`${idOf('completedOn')}-error`} text={shown('completedOn')} />
        </div>

        <div className={styles.externalField}>
          <label htmlFor={idOf('note')} className={styles.externalLabel}>
            {EXTERNAL_COMPLETION_TEXT.note}
          </label>
          <Input.TextArea
            id={idOf('note')}
            name="note"
            rows={4}
            value={form.note}
            status={shown('note') ? 'error' : undefined}
            {...aria('note')}
            onChange={(e) => set('note', e.target.value)}
            onBlur={() => touch('note')}
          />
          <Hint id={`${idOf('note')}-hint`} text={EXTERNAL_COMPLETION_TEXT.noteHint} />
          <span className={`${styles.externalCounter} type-caption`}>{EXTERNAL_COMPLETION_TEXT.noteCounter(noteLength, EXTERNAL_COMPLETION_NOTE_MAX)}</span>
          <FieldError id={`${idOf('note')}-error`} text={shown('note')} />
        </div>

        <div className={styles.externalField}>
          <label htmlFor={idOf('scan')} className={styles.externalLabel}>
            {EXTERNAL_COMPLETION_TEXT.scan}
          </label>
          <div className={styles.externalFileRow}>
            <input
              ref={fileRef}
              id={idOf('scan')}
              name="scan"
              type="file"
              accept="application/pdf"
              className={styles.externalFile}
              {...aria('scan')}
              onChange={(e) => onFile(e.target.files?.[0] ?? null)}
            />
            {form.scan && (
              <Button type="link" size="small" onClick={clearFile}>
                {EXTERNAL_COMPLETION_TEXT.scanRemove}
              </Button>
            )}
          </div>
          <Hint id={`${idOf('scan')}-hint`} text={EXTERNAL_COMPLETION_TEXT.scanHint} />
          <FieldError id={`${idOf('scan')}-error`} text={shown('scan')} />
        </div>

        <Flex justify="flex-end" gap="small">
          <Button htmlType="button" onClick={onClose} disabled={submit.busy}>
            {EXTERNAL_COMPLETION_TEXT.cancel}
          </Button>
          <Button type="primary" htmlType="submit" loading={submit.busy}>
            {EXTERNAL_COMPLETION_TEXT.submit}
          </Button>
        </Flex>
      </Flex>
    </form>
  );
}

function FieldError({ id, text }: { id: string; text: string | undefined }) {
  if (!text) return null;
  return (
    <span id={id} className={`${styles.externalError} type-caption`}>
      {text}
    </span>
  );
}

function Hint({ id, text }: { id: string; text: string }) {
  return (
    <span id={id} className={`${styles.externalHint} type-caption`}>
      {text}
    </span>
  );
}
