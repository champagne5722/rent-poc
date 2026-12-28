'use client';

import { useId, useRef, useState } from 'react';
import { App as AntApp, Alert, Button, Flex, Typography } from 'antd';
import { isTenantRelation } from '@/lib/cases';
import type { CaseMemberRecord } from '@/lib/case-store/types';
import { MEMBER_NAME_MISSING } from '@/lib/member-name-text';
import { MAX_PHOTOS_PER_REPAIR } from '@/lib/repairs/content';
import { REPAIR_CHANNEL_LABELS, REPAIR_RESPONSIBILITY_TEXT, REPAIR_TEXT, REPORTER_RELATION_LABELS } from '@/lib/labels/repair-labels';
import type { RepairAnnexRow, RepairView } from '@/lib/repairs/types';
import { ErrorList, RepairForm, SelectField, TextAreaField, TextField } from './RepairField';
import { createRepair } from '@/lib/repairs/repair-api';
import {
  CHANNEL_VALUES,
  emptyReportForm,
  fieldId,
  firstErrorField,
  REPORT_FIELD_ORDER,
  toReportBody,
  validateReport,
  type FieldErrors,
  type ReportForm,
} from '@/lib/repairs/form-state';
import { checkPhotoSelection, uploadPhotos, type FailedPhoto } from '@/lib/repairs/photo-upload';
import styles from './repairs.module.css';

// 登錄修繕（MIL-133 畫面段）：主辦組織代承租人登錄報修，例如承租人用電話報修。
// 報修內容與管道必填，部位、對應設備、報修日、報修人選填。送出後，同一個表單可以選最多 20 張照片一起上傳。
// 紀錄與照片是兩步：先建立紀錄，再逐張上傳。照片部分失敗時保留紀錄，列出失敗的檔案，能重試。

export type ReporterMember = Pick<CaseMemberRecord, 'partyId' | 'displayName' | 'relation' | 'validUntil'>;

/** 報修人的選項：案件目前有效的承租人與共同承租人。 */
export function reporterOptions(members: readonly ReporterMember[]): { value: string; label: string }[] {
  const seen = new Set<string>();
  const options: { value: string; label: string }[] = [];
  for (const m of members) {
    if (m.validUntil !== null || !isTenantRelation(m.relation) || seen.has(m.partyId)) continue;
    seen.add(m.partyId);
    options.push({ value: m.partyId, label: `${m.displayName || MEMBER_NAME_MISSING}（${REPORTER_RELATION_LABELS[m.relation]}）` });
  }
  return options;
}

/** 設備附件列的選項文字。修繕責任是合約的資料，這裡只顯示。 */
export function annexOptions(rows: readonly Pick<RepairAnnexRow, 'rowNo' | 'name' | 'quantity' | 'repair'>[]): { value: string; label: string }[] {
  return rows.map((r) => ({ value: String(r.rowNo), label: REPAIR_TEXT.annexRowText(r.name, r.quantity, REPAIR_RESPONSIBILITY_TEXT[r.repair]) }));
}

export interface RepairCreateFormProps {
  caseId: string;
  annexRows: readonly RepairAnnexRow[];
  members: readonly ReporterMember[];
  /** 建立完成（含部分失敗後按「完成」）。呼叫端重新讀列表並關閉。 */
  onDone: () => void | Promise<void>;
  onCancel: () => void;
}

type Phase = { name: 'form' } | { name: 'partial'; view: RepairView; failed: FailedPhoto[] };

export default function RepairCreateForm({ caseId, annexRows, members, onDone, onCancel }: RepairCreateFormProps) {
  const { message } = AntApp.useApp();
  const scope = useId();
  const fileRef = useRef<HTMLInputElement>(null);
  const [form, setForm] = useState<ReportForm>(emptyReportForm);
  const [files, setFiles] = useState<File[]>([]);
  const [submitted, setSubmitted] = useState(false);
  const [busy, setBusy] = useState(false);
  const [serverError, setServerError] = useState<string | null>(null);
  const [fileProblem, setFileProblem] = useState<string | null>(null);
  const [phase, setPhase] = useState<Phase>({ name: 'form' });

  const errors: FieldErrors = submitted ? validateReport(form) : {};
  const set = <K extends keyof ReportForm>(key: K) => (value: string) => setForm((f) => ({ ...f, [key]: value }));
  const fileId = `${scope}-photos`;

  const onPick = (picked: FileList | null) => {
    const list = Array.from(picked ?? []);
    const problem = checkPhotoSelection(list);
    if (problem) {
      setFileProblem(problem);
      setFiles([]);
      if (fileRef.current) fileRef.current.value = '';
      return;
    }
    setFileProblem(null);
    setFiles(list);
  };

  const onSubmit = async () => {
    setSubmitted(true);
    setServerError(null);
    const found = validateReport(form);
    const first = firstErrorField(found, REPORT_FIELD_ORDER);
    if (first) {
      document.getElementById(fieldId(scope, first))?.focus();
      return;
    }
    setBusy(true);
    try {
      const created = await createRepair(caseId, toReportBody(form));
      if (!created.ok) {
        setServerError(created.message);
        return;
      }
      message.success(REPAIR_TEXT.created);
      if (files.length === 0) {
        await onDone();
        return;
      }
      const outcome = await uploadPhotos(caseId, created.data.record.id, files);
      if (outcome.failed.length === 0) {
        await onDone();
        return;
      }
      // 紀錄已建立。留在這個畫面，列出失敗的照片，讓使用者重試
      setPhase({ name: 'partial', view: created.data, failed: outcome.failed });
    } finally {
      setBusy(false);
    }
  };

  const onRetry = async (view: RepairView, failed: FailedPhoto[]) => {
    setBusy(true);
    try {
      const outcome = await uploadPhotos(caseId, view.record.id, failed.map((f) => f.file));
      if (outcome.failed.length === 0) {
        await onDone();
        return;
      }
      setPhase({ name: 'partial', view, failed: outcome.failed });
    } finally {
      setBusy(false);
    }
  };

  if (phase.name === 'partial') {
    const { view, failed } = phase;
    return (
      <Flex vertical gap="middle" className={styles.formBody}>
        <Alert
          type="warning"
          showIcon
          title={REPAIR_TEXT.createPartialTitle}
          description={
            <ul className={styles.failedList}>
              {failed.map((f) => (
                <li key={f.file.name}>
                  {f.file.name}：{f.message}
                </li>
              ))}
            </ul>
          }
        />
        <Flex gap="small" wrap>
          <Button type="primary" loading={busy} onClick={() => void onRetry(view, failed)}>
            {REPAIR_TEXT.createPartialRetry}
          </Button>
          <Button disabled={busy} onClick={() => void onDone()}>
            {REPAIR_TEXT.createPartialDone}
          </Button>
        </Flex>
      </Flex>
    );
  }

  const summary = Object.values(errors);
  const reporters = reporterOptions(members);
  return (
    <RepairForm onSubmit={() => void onSubmit()}>
      {serverError && <Alert type="error" showIcon title={serverError} closable={{ onClose: () => setServerError(null) }} />}
      {summary.length > 1 && <Alert type="error" showIcon title="還不能送出" description={<ErrorList lines={summary} />} />}
      <TextAreaField scope={scope} name="description" label={REPAIR_TEXT.fieldDescription} required rows={4} value={form.description} error={errors.description} onChange={set('description')} />
      <div className={styles.formGrid}>
        <TextField scope={scope} name="location" label={REPAIR_TEXT.fieldLocation} value={form.location} error={errors.location} onChange={set('location')} />
        <SelectField
          scope={scope}
          name="channel"
          label={REPAIR_TEXT.fieldChannel}
          required
          value={form.channel}
          error={errors.channel}
          options={CHANNEL_VALUES.map((v) => ({ value: v, label: REPAIR_CHANNEL_LABELS[v] }))}
          onChange={set('channel')}
        />
        <TextField scope={scope} name="reportedOn" label={REPAIR_TEXT.fieldReportedOn} type="date" hint="沒填用今天" value={form.reportedOn} error={errors.reportedOn} onChange={set('reportedOn')} />
        <SelectField scope={scope} name="reporterPartyId" label={REPAIR_TEXT.fieldReporter} value={form.reporterPartyId} options={reporters} emptyLabel={REPAIR_TEXT.reporterHost} onChange={set('reporterPartyId')} />
      </div>
      {annexRows.length > 0 && (
        <SelectField scope={scope} name="annexRowNo" label={REPAIR_TEXT.annexRowLabel} hint={REPAIR_TEXT.annexRowDataNote} value={form.annexRowNo} options={annexOptions(annexRows)} emptyLabel={REPAIR_TEXT.annexRowNone} onChange={set('annexRowNo')} />
      )}
      <div className={styles.field}>
        <label htmlFor={fileId} className={styles.fieldLabel}>
          {REPAIR_TEXT.photoPick}
        </label>
        <input ref={fileRef} id={fileId} name="photo" type="file" accept="image/jpeg,image/png" multiple aria-describedby={`${fileId}-hint`} className={styles.fileInput} onChange={(e) => onPick(e.target.files)} />
        <span id={`${fileId}-hint`} className={`${styles.fieldHint} type-caption`}>
          {REPAIR_TEXT.photoRule}
        </span>
        {fileProblem && <span className={`${styles.fieldError} type-caption`}>{fileProblem}</span>}
        {files.length > 0 && (
          <Typography.Text type="secondary" className="type-caption">
            已選 {files.length} 張，最多 {MAX_PHOTOS_PER_REPAIR} 張
          </Typography.Text>
        )}
      </div>
      <Flex gap="small" wrap>
        <Button type="primary" htmlType="submit" loading={busy}>
          {REPAIR_TEXT.createSubmit}
        </Button>
        <Button htmlType="button" disabled={busy} onClick={onCancel}>
          {REPAIR_TEXT.cancelButton}
        </Button>
      </Flex>
    </RepairForm>
  );
}
