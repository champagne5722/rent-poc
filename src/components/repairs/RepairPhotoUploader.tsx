'use client';

import { useRef, useState } from 'react';
import { App as AntApp, Alert, Flex, Input, Typography } from 'antd';
import { MAX_PHOTOS_PER_REPAIR } from '@/lib/repairs/content';
import { REPAIR_TEXT } from '@/lib/labels/repair-labels';
import { checkPhotoSelection, uploadPhotos } from '@/lib/repairs/photo-upload';
import styles from './repairs.module.css';

// 已建立的修繕紀錄補傳照片（MIL-133 畫面段）。完成與取消之前才能上傳，伺服器在完成後回 immutable。
// 逐張上傳，失敗的列在下面，說明失敗原因。

export interface RepairPhotoUploaderProps {
  scope: string;
  caseId: string;
  repairId: string;
  /** 目前已有幾張。 */
  count: number;
  onUploaded: () => Promise<void>;
}

export default function RepairPhotoUploader({ scope, caseId, repairId, count, onUploaded }: RepairPhotoUploaderProps) {
  const { message } = AntApp.useApp();
  const inputRef = useRef<HTMLInputElement>(null);
  const [caption, setCaption] = useState('');
  const [problems, setProblems] = useState<string[]>([]);
  const [uploading, setUploading] = useState(false);
  const fileId = `${scope}-photo-file`;
  const captionId = `${scope}-photo-caption`;
  const full = count >= MAX_PHOTOS_PER_REPAIR;

  const onPick = async (files: FileList | null) => {
    const list = Array.from(files ?? []);
    if (list.length === 0) return;
    const selectionProblem = checkPhotoSelection(list, count);
    if (selectionProblem) {
      setProblems([selectionProblem]);
      if (inputRef.current) inputRef.current.value = '';
      return;
    }
    setUploading(true);
    setProblems([]);
    try {
      const outcome = await uploadPhotos(caseId, repairId, list, caption);
      if (outcome.failed.length > 0) setProblems(outcome.failed.map((f) => `${f.file.name}：${f.message}`));
      if (outcome.uploaded > 0) {
        message.success(`${REPAIR_TEXT.photoUploaded}（${outcome.uploaded} 張）`);
        setCaption('');
        await onUploaded();
      }
    } finally {
      setUploading(false);
      if (inputRef.current) inputRef.current.value = '';
    }
  };

  return (
    <Flex vertical gap="small">
      <Typography.Text type="secondary" className="type-caption">
        {REPAIR_TEXT.photoRule}
      </Typography.Text>
      {problems.length > 0 && (
        <Alert
          type="error"
          showIcon
          title={REPAIR_TEXT.genericError}
          description={
            <ul className={styles.failedList}>
              {problems.map((p) => (
                <li key={p}>{p}</li>
              ))}
            </ul>
          }
        />
      )}
      <div className={styles.field}>
        <label htmlFor={captionId} className={styles.fieldLabel}>
          {REPAIR_TEXT.photoCaption}
        </label>
        <Input id={captionId} name="photoCaption" autoComplete="off" maxLength={200} value={caption} onChange={(e) => setCaption(e.target.value)} />
      </div>
      <div className={styles.field}>
        <label htmlFor={fileId} className={styles.fieldLabel}>
          {REPAIR_TEXT.photoPick}
        </label>
        <input
          ref={inputRef}
          id={fileId}
          name="photo"
          type="file"
          accept="image/jpeg,image/png"
          multiple
          disabled={uploading || full}
          className={styles.fileInput}
          onChange={(e) => void onPick(e.target.files)}
        />
        {uploading && <progress aria-label="上傳中" />}
      </div>
    </Flex>
  );
}
