'use client';

import { useId, useState } from 'react';
import { App as AntApp, Alert, Button, Flex, Typography } from 'antd';
import { formatTaipei } from '@/lib/case-display';
import { REPAIR_TEXT } from '@/lib/labels/repair-labels';
import type { RepairInternalNote } from '@/lib/repairs/types';
import { RepairForm, TextAreaField } from './RepairField';
import { addRepairNote } from '@/lib/repairs/repair-api';
import { fieldId, validateNote } from '@/lib/repairs/form-state';
import styles from './repairs.module.css';

// 內部備註（MIL-133 畫面段）：只有主辦組織看得到與新增。屋主與承租人收到的 internalNotes 是 null，這個區塊不會出現。
// 備註只能新增，不能修改或刪除。完成與取消之後仍能新增。

export interface RepairNotesProps {
  caseId: string;
  repairId: string;
  notes: readonly RepairInternalNote[];
  /** 有值時顯示新增表單。 */
  onAdded?: () => Promise<void>;
}

export default function RepairNotes({ caseId, repairId, notes, onAdded }: RepairNotesProps) {
  const { message } = AntApp.useApp();
  const scope = useId();
  const [body, setBody] = useState('');
  const [submitted, setSubmitted] = useState(false);
  const [busy, setBusy] = useState(false);
  const [serverError, setServerError] = useState<string | null>(null);
  const errors = submitted ? validateNote(body) : {};

  const onSubmit = async () => {
    setSubmitted(true);
    setServerError(null);
    if (Object.keys(validateNote(body)).length > 0) {
      document.getElementById(fieldId(scope, 'body'))?.focus();
      return;
    }
    setBusy(true);
    try {
      const result = await addRepairNote(caseId, repairId, body.trim());
      if (!result.ok) {
        setServerError(result.message);
        return;
      }
      message.success(REPAIR_TEXT.noteAdded);
      setBody('');
      setSubmitted(false);
      await onAdded?.();
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className={styles.section} aria-label={REPAIR_TEXT.notesTitle}>
      <h3 className={`${styles.sectionTitle} type-section-title`}>{REPAIR_TEXT.notesTitle}</h3>
      <p className={`${styles.sectionNote} type-caption`}>{REPAIR_TEXT.notesHint}</p>
      {notes.length === 0 ? (
        <Typography.Text type="secondary">{REPAIR_TEXT.notesEmpty}</Typography.Text>
      ) : (
        <ul className={styles.noteList}>
          {notes.map((note) => (
            <li key={note.id} className={styles.noteItem}>
              <Typography.Text type="secondary" className="type-caption">
                {note.authorName}　{formatTaipei(note.createdAt)}
              </Typography.Text>
              <p className={styles.longText}>{note.body}</p>
            </li>
          ))}
        </ul>
      )}
      {onAdded && (
        <RepairForm onSubmit={() => void onSubmit()}>
          <Typography.Text type="secondary" className="type-caption">
            {REPAIR_TEXT.noteImmutable}
          </Typography.Text>
          {serverError && <Alert type="error" showIcon title={serverError} closable={{ onClose: () => setServerError(null) }} />}
          <TextAreaField scope={scope} name="body" label={REPAIR_TEXT.noteLabel} value={body} error={errors.body} onChange={setBody} />
          <Flex>
            <Button type="primary" htmlType="submit" loading={busy}>
              {REPAIR_TEXT.noteSubmit}
            </Button>
          </Flex>
        </RepairForm>
      )}
    </section>
  );
}
