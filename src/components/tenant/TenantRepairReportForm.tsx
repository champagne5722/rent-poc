'use client';

import { useId, useRef, useState } from 'react';
import { App as AntApp, Alert, Button, Typography } from 'antd';
import { ErrorList, RepairForm, TextAreaField, TextField } from '@/components/repairs/RepairField';
import { fieldId, firstErrorField } from '@/components/repairs/form-state';
import { TENANT_REPAIR_TEXT } from '@/lib/labels/tenant-repair-labels';
import { checkTenantPhotos, emptyTenantReportForm, TENANT_REPORT_FIELD_ORDER, validateTenantReport, visibleErrors, type TenantReportField, type TenantReportForm } from './tenant-repair-form';
import { reportTenantRepair } from './tenant-repair-api';
import styles from './tenant-repairs.module.css';

// 承租人報修表單（MIL-141）。內容必填，部位選填，照片最多 3 張。沒有報修人、管道、報修日的欄位，這三項由伺服器決定。
// 沒有「對應設備」的下拉選單。送出後不能補照片，表單寫明。
// 欄位錯誤在離開欄位或送出之後才顯示（F8）。送出失敗時焦點移到第一個錯誤欄位（F9）。
// 伺服器拒絕時（案件已結束、不在租賃中）顯示固定文字，不顯示原因。

export interface TenantRepairReportFormProps {
  caseId: string;
  /** 送出成功。呼叫端重新讀列表並關閉表單。 */
  onDone: () => void | Promise<void>;
  onCancel: () => void;
}

export default function TenantRepairReportForm({ caseId, onDone, onCancel }: TenantRepairReportFormProps) {
  const { message } = AntApp.useApp();
  const scope = useId();
  const fileRef = useRef<HTMLInputElement>(null);
  const [form, setForm] = useState<TenantReportForm>(emptyTenantReportForm);
  const [touched, setTouched] = useState<ReadonlySet<TenantReportField>>(new Set());
  const [submitted, setSubmitted] = useState(false);
  const [files, setFiles] = useState<File[]>([]);
  const [fileProblem, setFileProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [serverError, setServerError] = useState<string | null>(null);

  const all = validateTenantReport(form);
  const errors = visibleErrors(all, touched, submitted);
  const summary = Object.values(errors);
  const set = (key: TenantReportField) => (value: string) => setForm((f) => ({ ...f, [key]: value }));
  const touch = (key: TenantReportField) => () => setTouched((prev) => new Set(prev).add(key));
  const fileId = `${scope}-photos`;

  const onPick = (picked: FileList | null) => {
    const list = Array.from(picked ?? []);
    const problem = checkTenantPhotos(list);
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
    const first = firstErrorField(validateTenantReport(form), TENANT_REPORT_FIELD_ORDER);
    if (first) {
      document.getElementById(fieldId(scope, first))?.focus();
      return;
    }
    if (fileProblem) {
      fileRef.current?.focus();
      return;
    }
    setBusy(true);
    try {
      const result = await reportTenantRepair(caseId, { description: form.description, location: form.location, photos: files });
      if (!result.ok) {
        setServerError(result.message);
        return;
      }
      message.success(TENANT_REPAIR_TEXT.submitted);
      await onDone();
    } finally {
      setBusy(false);
    }
  };

  return (
    <RepairForm onSubmit={() => void onSubmit()}>
      {serverError && <Alert type="error" showIcon title={serverError} closable={{ onClose: () => setServerError(null) }} />}
      {summary.length > 1 && <Alert type="error" showIcon title={TENANT_REPAIR_TEXT.summaryTitle} description={<ErrorList lines={summary} />} />}
      <TextAreaField
        scope={scope}
        name="description"
        label={TENANT_REPAIR_TEXT.fieldDescription}
        required
        hint={TENANT_REPAIR_TEXT.fieldDescriptionHint}
        rows={4}
        value={form.description}
        error={errors.description}
        onChange={set('description')}
        onBlur={touch('description')}
      />
      <TextField
        scope={scope}
        name="location"
        label={TENANT_REPAIR_TEXT.fieldLocation}
        value={form.location}
        error={errors.location}
        onChange={set('location')}
        onBlur={touch('location')}
      />
      <div className={styles.fileField}>
        <label htmlFor={fileId} className={styles.fileLabel}>
          {TENANT_REPAIR_TEXT.fieldPhoto}
        </label>
        <input
          ref={fileRef}
          id={fileId}
          name="photo"
          type="file"
          accept="image/jpeg,image/png"
          multiple
          aria-invalid={fileProblem ? true : undefined}
          aria-describedby={fileProblem ? `${fileId}-hint ${fileId}-error` : `${fileId}-hint`}
          className={styles.fileInput}
          onChange={(e) => onPick(e.target.files)}
        />
        <span id={`${fileId}-hint`} className={`${styles.fileHint} type-caption`}>
          {TENANT_REPAIR_TEXT.photoRule}
        </span>
        {fileProblem && (
          <span id={`${fileId}-error`} role="alert" className={`${styles.fileError} type-caption`}>
            {fileProblem}
          </span>
        )}
        {files.length > 0 && (
          <Typography.Text type="secondary" className="type-caption">
            {TENANT_REPAIR_TEXT.photoSelected(files.length)}
          </Typography.Text>
        )}
      </div>
      <div className={styles.formActions}>
        <Button type="primary" htmlType="submit" loading={busy}>
          {TENANT_REPAIR_TEXT.submit}
        </Button>
        <Button htmlType="button" disabled={busy} onClick={onCancel}>
          {TENANT_REPAIR_TEXT.cancel}
        </Button>
      </div>
    </RepairForm>
  );
}
