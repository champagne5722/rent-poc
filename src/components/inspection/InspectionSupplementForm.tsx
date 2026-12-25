'use client';

import { useId, useRef, useState } from 'react';
import { App as AntApp, Alert, Button, Checkbox, Flex, Input, Typography } from 'antd';
import { MAX_PHOTOS_PER_SUPPLEMENT, SUPPLEMENT_MAX_CHARS } from '@/lib/inspection-records/content';
import { INSPECTION_TEXT } from '@/lib/labels/inspection-labels';
import { addSupplement, type ApiResult } from './inspection-api';
import { checkPhotoFile } from '@/lib/file-store/photo-check';
import styles from './inspection.module.css';

// 新增補充紀錄（MIL-135 畫面段）：說明文字加最多三張照片。補充紀錄只能新增，不能修改或刪除。
// 送出之後（待承租人確認與已確認）才能補充。草稿直接改內容，不用這個表單。
// 預設是出租人的補充。承租人端（MIL-141 畫面段 B）用兩個選用的 prop 接上：
// submit 換掉送出函式（改打 /api/tenant/cases），disagree 多一個「不同意」的勾選。兩個都不傳時行為與原本相同。

export interface SupplementSubmitArgs {
  caseId: string;
  inspectionId: string;
  body: string;
  files: File[];
  stance: 'note' | 'disagree';
}

export type SupplementSubmit = (args: SupplementSubmitArgs) => Promise<ApiResult<unknown>>;

/** 不同意的勾選。文字由呼叫端給，讓出租人端與承租人端各用自己的說法。 */
export interface DisagreeOption {
  label: string;
  /** 勾選後顯示的說明，例如業者會收到通知。 */
  hint: string;
}

export interface InspectionSupplementFormProps {
  caseId: string;
  inspectionId: string;
  onAdded: () => Promise<void>;
  /** 換掉送出函式。不傳時送到業者端的 /api/cases/[id]/inspections/[inspectionId]/supplements。 */
  submit?: SupplementSubmit;
  /** 有值時顯示「不同意」的勾選，送出時帶 stance: disagree。 */
  disagree?: DisagreeOption;
  /** 同一畫面有多個表單時（承租人頁的入住與退租），送出鈕的可存取名稱加上對象，例如「入住點交」。 */
  subject?: string;
}

const defaultSubmit: SupplementSubmit = ({ caseId, inspectionId, body, files }) => addSupplement(caseId, inspectionId, body, files);

export default function InspectionSupplementForm({ caseId, inspectionId, onAdded, submit = defaultSubmit, disagree, subject }: InspectionSupplementFormProps) {
  const { message } = AntApp.useApp();
  const scope = useId();
  const fileRef = useRef<HTMLInputElement>(null);
  const [body, setBody] = useState('');
  const [files, setFiles] = useState<File[]>([]);
  const [disagreeChecked, setDisagreeChecked] = useState(false);
  const [fieldError, setFieldError] = useState<string | null>(null);
  const [serverError, setServerError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const bodyId = `${scope}-body`;
  const fileId = `${scope}-file`;
  const errorId = `${bodyId}-error`;

  const onPick = (picked: FileList | null) => {
    const list = Array.from(picked ?? []);
    if (list.length > MAX_PHOTOS_PER_SUPPLEMENT) {
      setServerError(`補充紀錄最多 ${MAX_PHOTOS_PER_SUPPLEMENT} 張照片`);
      if (fileRef.current) fileRef.current.value = '';
      setFiles([]);
      return;
    }
    const bad = list.map((f) => ({ f, problem: checkPhotoFile(f) })).find((x) => x.problem);
    if (bad) {
      setServerError(`${bad.f.name}：${bad.problem}`);
      if (fileRef.current) fileRef.current.value = '';
      setFiles([]);
      return;
    }
    setServerError(null);
    setFiles(list);
  };

  const onSubmit = async () => {
    setServerError(null);
    const text = body.trim();
    if (text === '') {
      setFieldError('請填補充說明');
      document.getElementById(bodyId)?.focus();
      return;
    }
    if ([...text].length > SUPPLEMENT_MAX_CHARS) {
      setFieldError(`補充說明最長 ${SUPPLEMENT_MAX_CHARS} 字，請刪減`);
      document.getElementById(bodyId)?.focus();
      return;
    }
    setFieldError(null);
    setBusy(true);
    try {
      const result = await submit({ caseId, inspectionId, body: text, files, stance: disagree && disagreeChecked ? 'disagree' : 'note' });
      if (!result.ok) {
        setServerError(result.message);
        return;
      }
      message.success(INSPECTION_TEXT.supplementAdded);
      setBody('');
      setFiles([]);
      setDisagreeChecked(false);
      if (fileRef.current) fileRef.current.value = '';
      await onAdded();
    } finally {
      setBusy(false);
    }
  };

  return (
    <Flex vertical gap="small" className={styles.formBody}>
      <h3 className="type-section-title">{INSPECTION_TEXT.supplementTitle}</h3>
      <Typography.Text type="secondary">{INSPECTION_TEXT.supplementHint}</Typography.Text>
      {serverError && <Alert type="error" showIcon title={serverError} closable onClose={() => setServerError(null)} />}
      <div className={styles.field}>
        <label htmlFor={bodyId} className={styles.fieldLabel}>
          {INSPECTION_TEXT.supplementBody}
        </label>
        <Input.TextArea
          id={bodyId}
          name="body"
          rows={3}
          value={body}
          status={fieldError ? 'error' : undefined}
          aria-invalid={fieldError ? true : undefined}
          aria-describedby={fieldError ? errorId : undefined}
          onChange={(e) => setBody(e.target.value)}
        />
        {fieldError && (
          <span id={errorId} className={`${styles.fieldError} type-caption`}>
            {fieldError}
          </span>
        )}
      </div>
      <div className={styles.field}>
        <label htmlFor={fileId} className={styles.fieldLabel}>
          {INSPECTION_TEXT.photoPick}
        </label>
        <input
          ref={fileRef}
          id={fileId}
          name="photo"
          type="file"
          accept="image/jpeg,image/png"
          multiple
          aria-describedby={`${fileId}-hint`}
          className={styles.fileInput}
          onChange={(e) => onPick(e.target.files)}
        />
        <span id={`${fileId}-hint`} className={`${styles.fieldHint} type-caption`}>
          {INSPECTION_TEXT.supplementPhotoRule}
        </span>
      </div>
      {disagree && (
        <div className={styles.field}>
          <Checkbox checked={disagreeChecked} aria-describedby={`${scope}-disagree-hint`} onChange={(e) => setDisagreeChecked(e.target.checked)}>
            {disagree.label}
          </Checkbox>
          <span id={`${scope}-disagree-hint`} className={`${styles.fieldHint} type-caption`}>
            {disagree.hint}
          </span>
        </div>
      )}
      <div>
        <Button type="primary" loading={busy} aria-label={subject ? `${INSPECTION_TEXT.supplementSubmit}（${subject}）` : undefined} onClick={() => void onSubmit()}>
          {INSPECTION_TEXT.supplementSubmit}
        </Button>
      </div>
    </Flex>
  );
}
