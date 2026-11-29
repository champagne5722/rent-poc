'use client';

import { useId, useRef, useState } from 'react';
import { App as AntApp, Alert, Button, Flex, Input, Typography } from 'antd';
import { MAX_PHOTOS_PER_SUPPLEMENT, SUPPLEMENT_MAX_CHARS } from '@/lib/inspection-records/content';
import { INSPECTION_TEXT } from '@/lib/labels/inspection-labels';
import { addSupplement } from './inspection-api';
import { checkPhotoFile } from './photo-check';
import styles from './inspection.module.css';

// 出租人新增補充紀錄（MIL-135 畫面段）：說明文字加最多三張照片。補充紀錄只能新增，不能修改或刪除。
// 送出之後（待承租人確認與已確認）才能補充。草稿直接改內容，不用這個表單。
// 承租人的補充與不同意在承租人入口（MIL-141），這個表單只管出租人。

export interface InspectionSupplementFormProps {
  caseId: string;
  inspectionId: string;
  onAdded: () => Promise<void>;
}

export default function InspectionSupplementForm({ caseId, inspectionId, onAdded }: InspectionSupplementFormProps) {
  const { message } = AntApp.useApp();
  const scope = useId();
  const fileRef = useRef<HTMLInputElement>(null);
  const [body, setBody] = useState('');
  const [files, setFiles] = useState<File[]>([]);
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
      const result = await addSupplement(caseId, inspectionId, text, files);
      if (!result.ok) {
        setServerError(result.message);
        return;
      }
      message.success(INSPECTION_TEXT.supplementAdded);
      setBody('');
      setFiles([]);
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
      <div>
        <Button type="primary" loading={busy} onClick={() => void onSubmit()}>
          {INSPECTION_TEXT.supplementSubmit}
        </Button>
      </div>
    </Flex>
  );
}
