'use client';

import { useId, useRef, useState } from 'react';
import { App as AntApp, Alert, Button, Flex, Input, Modal, Select, Typography } from 'antd';
import { MAX_PHOTOS_PER_RECORD } from '@/lib/inspection-records/content';
import type { CurrentMovable, CurrentMovableOption, InspectionRow, InspectionView } from '@/lib/inspection-records/types';
import { currentMovableText, INSPECTION_KIND_TEXT, INSPECTION_TEXT, METER_FIELD_LABELS } from '@/lib/labels/inspection-labels';
import { REPAIR_RESPONSIBILITY_LABELS } from '@/lib/types';
import {
  errorSummary,
  fieldId,
  formFromRecord,
  hasErrors,
  isDirty,
  METER_KEYS,
  rowFieldId,
  submitErrors,
  toPatch,
  validateDraft,
  type DraftErrors,
  type DraftForm,
} from './form-state';
import InspectionPhotoGrid from './InspectionPhotoGrid';
import MoveOutComparison from './MoveOutComparison';
import { removeDraftPhoto, saveDraft, submitInspection, uploadDraftPhoto } from './inspection-api';
import { checkPhotoFile } from '@/lib/file-store/photo-check';
import styles from './inspection.module.css';

// 入住與退租點交的草稿表單（MIL-135、MIL-136 畫面段）。退租點交在設備列下方多一區與入住點交的逐列對照：點交日期、電表、瓦斯表、水表（選填）、設備逐列狀態與備註、整體備註、照片。
// 儲存草稿與送出都先在這裡檢查格式。送出前的必填欄位與伺服器的 missingForSubmit 同一組規則，伺服器仍是最後一道檢查。
// 欄位錯誤在離開欄位或按下按鈕後才顯示（F8），並用 aria-describedby 關聯。送出前用確認視窗寫明送出後不能修改。

export interface InspectionDraftFormProps {
  caseId: string;
  view: InspectionView;
  /** 草稿已儲存或送出後，通知上層換成新的資料。 */
  onChanged: (view: InspectionView | null) => void;
  /** 照片增刪後，通知上層重新讀取。 */
  onReload: () => Promise<void>;
}

type Shown = 'blur' | 'format' | 'required';

const NOT_IN_UNIT = 'not_in_unit';

/** 退租清點一列能選的現在的設備：提供者相同的動產，加上「不在這個租賃單位」。已存的那一件不在清單時照樣列出。 */
export function currentChoices(row: Pick<InspectionRow, 'provider' | 'current'>, options: readonly CurrentMovableOption[]) {
  const same: CurrentMovable[] = options.filter((o) => o.provider === row.provider);
  const all = row.current && !same.some((o) => o.movableId === row.current?.movableId) ? [row.current, ...same] : same;
  return [...all.map((o) => ({ value: o.movableId, label: currentMovableText(o) })), { value: NOT_IN_UNIT, label: INSPECTION_TEXT.rowNotInUnit }];
}

export default function InspectionDraftForm({ caseId, view, onChanged, onReload }: InspectionDraftFormProps) {
  const { message } = AntApp.useApp();
  const scope = useId();
  const { record } = view;
  const [form, setForm] = useState<DraftForm>(() => formFromRecord(record));
  const [touched, setTouched] = useState<ReadonlySet<string>>(new Set());
  const [shown, setShown] = useState<Shown>('blur');
  const [busy, setBusy] = useState<'save' | 'submit' | null>(null);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [serverError, setServerError] = useState<string | null>(null);
  const [summary, setSummary] = useState<string[]>([]);

  const rowNames = new Map(record.rows.map((r) => [r.rowNo, r.name]));
  const errors: DraftErrors = shown === 'required' ? submitErrors(form) : validateDraft(form);
  const visible = (key: string) => shown !== 'blur' || touched.has(key);
  const touch = (key: string) => setTouched((prev) => new Set(prev).add(key));
  const shownError = (key: 'inspectedOn' | 'electricity' | 'gas' | 'water' | 'note') => (visible(key) ? errors[key] : undefined);
  const shownRowError = (rowNo: number, name: 'condition' | 'note') => (visible(`row-${rowNo}-${name}`) ? errors.rows[rowNo]?.[name] : undefined);

  const draftPhotos = view.photos.filter((p) => p.supplementId === null);

  const focusFirstError = (found: DraftErrors) => {
    const order: [string, string | undefined][] = [
      [fieldId(scope, 'inspectedOn'), found.inspectedOn],
      [fieldId(scope, 'electricity'), found.electricity],
      [fieldId(scope, 'gas'), found.gas],
      [fieldId(scope, 'water'), found.water],
      ...record.rows.flatMap((r): [string, string | undefined][] => [
        [rowFieldId(scope, r.rowNo, 'condition'), found.rows[r.rowNo]?.condition],
        [rowFieldId(scope, r.rowNo, 'note'), found.rows[r.rowNo]?.note],
      ]),
      [fieldId(scope, 'note'), found.note],
    ];
    const first = order.find(([, text]) => text !== undefined);
    if (first) window.setTimeout(() => document.getElementById(first[0])?.focus(), 0);
  };

  const persist = async (): Promise<InspectionView | null> => {
    const result = await saveDraft(caseId, record.id, toPatch(form));
    if (!result.ok) {
      setServerError(result.message);
      return null;
    }
    return result.data;
  };

  const onSave = async () => {
    setServerError(null);
    setSummary([]);
    setShown('format');
    const found = validateDraft(form);
    if (hasErrors(found)) {
      setSummary(errorSummary(found, rowNames));
      focusFirstError(found);
      return;
    }
    setBusy('save');
    try {
      const saved = await persist();
      if (saved) {
        message.success(INSPECTION_TEXT.draftSaved);
        onChanged(saved);
      }
    } finally {
      setBusy(null);
    }
  };

  const onSubmitClick = () => {
    setServerError(null);
    setShown('required');
    const found = submitErrors(form);
    if (hasErrors(found)) {
      setSummary(errorSummary(found, rowNames));
      focusFirstError(found);
      return;
    }
    setSummary([]);
    setConfirmOpen(true);
  };

  const onConfirmSubmit = async () => {
    setBusy('submit');
    try {
      if (isDirty(form, record)) {
        const saved = await persist();
        if (!saved) {
          setConfirmOpen(false);
          return;
        }
      }
      const result = await submitInspection(caseId, record.id);
      setConfirmOpen(false);
      if (!result.ok) {
        setServerError(result.message);
        return;
      }
      message.success(INSPECTION_TEXT.submitted);
      onChanged(result.data);
    } finally {
      setBusy(null);
    }
  };

  const onRemovePhoto = async (photoId: string) => {
    const result = await removeDraftPhoto(caseId, record.id, photoId);
    if (!result.ok) {
      setServerError(result.message);
      return;
    }
    message.success(INSPECTION_TEXT.photoRemoved);
    await onReload();
  };

  const describedBy = (id: string, error: string | undefined, hint?: string) => [error ? `${id}-error` : null, hint ? `${id}-hint` : null].filter(Boolean).join(' ') || undefined;

  const setRow = (rowNo: number, name: 'condition' | 'note' | 'currentMovableId', value: string | null) =>
    setForm((f) => ({ ...f, rows: f.rows.map((r) => (r.rowNo === rowNo ? { ...r, [name]: value } : r)) }));

  return (
    <Flex vertical gap="large" className={styles.formBody}>
      <Alert type="info" showIcon title={INSPECTION_TEXT.draftNotice} />

      {serverError && <Alert type="error" showIcon title={serverError} closable onClose={() => setServerError(null)} />}
      {summary.length > 0 && (
        <Alert
          type="error"
          showIcon
          title={INSPECTION_TEXT.submitErrorsTitle}
          description={
            <ul className={styles.errorSummary}>
              {summary.map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ul>
          }
        />
      )}

      <div className={styles.field}>
        <label htmlFor={fieldId(scope, 'inspectedOn')} className={styles.fieldLabel}>
          {INSPECTION_TEXT.inspectedOn}
        </label>
        <Input
          id={fieldId(scope, 'inspectedOn')}
          name="inspectedOn"
          type="date"
          value={form.inspectedOn}
          status={shownError('inspectedOn') ? 'error' : undefined}
          aria-invalid={shownError('inspectedOn') ? true : undefined}
          aria-describedby={describedBy(fieldId(scope, 'inspectedOn'), shownError('inspectedOn'))}
          onChange={(e) => setForm((f) => ({ ...f, inspectedOn: e.target.value }))}
          onBlur={() => touch('inspectedOn')}
        />
        <FieldError id={`${fieldId(scope, 'inspectedOn')}-error`} text={shownError('inspectedOn')} />
      </div>

      <div className={styles.meterGrid}>
        {METER_KEYS.map((key) => {
          const id = fieldId(scope, key);
          const error = shownError(key);
          return (
            <div key={key} className={styles.field}>
              <label htmlFor={id} className={styles.fieldLabel}>
                {METER_FIELD_LABELS[key]}
              </label>
              <Input
                id={id}
                name={key}
                inputMode="decimal"
                autoComplete="off"
                suffix="度"
                value={form[key]}
                status={error ? 'error' : undefined}
                aria-invalid={error ? true : undefined}
                aria-describedby={describedBy(id, error)}
                onChange={(e) => setForm((f) => ({ ...f, [key]: e.target.value }))}
                onBlur={() => touch(key)}
              />
              <FieldError id={`${id}-error`} text={error} />
            </div>
          );
        })}
      </div>

      <section aria-labelledby={`${scope}-rows-title`}>
        <Flex vertical gap="small">
          <h3 id={`${scope}-rows-title`} className="type-section-title">
            {INSPECTION_TEXT.rowsTitle}
          </h3>
          {record.rows.length === 0 ? (
            <Typography.Text type="secondary">{INSPECTION_TEXT.rowsEmpty}</Typography.Text>
          ) : (
            <ul className={styles.rowList}>
              {record.rows.map((row) => {
                const value = form.rows.find((r) => r.rowNo === row.rowNo) ?? { rowNo: row.rowNo, condition: '', note: '' };
                const nameId = `${scope}-row-${row.rowNo}-name`;
                const conditionId = rowFieldId(scope, row.rowNo, 'condition');
                const noteId = rowFieldId(scope, row.rowNo, 'note');
                const conditionError = shownRowError(row.rowNo, 'condition');
                const noteError = shownRowError(row.rowNo, 'note');
                return (
                  <li key={row.rowNo} className={styles.rowItem}>
                    <div className={styles.rowName}>
                      <strong id={nameId}>{row.name}</strong>
                      <Typography.Text type="secondary">
                        數量 {row.quantity}，修繕責任：{REPAIR_RESPONSIBILITY_LABELS[row.repair]}
                      </Typography.Text>
                    </div>
                    <div className={styles.rowFields}>
                      {row.notInUnit !== undefined && (
                        <div className={styles.field}>
                          <label id={`${conditionId}-current-label`} htmlFor={`${conditionId}-current`} className={styles.fieldLabel}>
                            {INSPECTION_TEXT.rowCurrent}
                          </label>
                          <Select
                            id={`${conditionId}-current`}
                            aria-labelledby={`${nameId} ${conditionId}-current-label`}
                            value={value.currentMovableId ?? NOT_IN_UNIT}
                            onChange={(id: string) => setRow(row.rowNo, 'currentMovableId', id === NOT_IN_UNIT ? null : id)}
                            options={currentChoices(row, view.currentOptions ?? [])}
                          />
                        </div>
                      )}
                      <div className={styles.field}>
                        <label id={`${conditionId}-label`} htmlFor={conditionId} className={styles.fieldLabel}>
                          {INSPECTION_TEXT.rowCondition}
                        </label>
                        <Input
                          id={conditionId}
                          name={`row-${row.rowNo}-condition`}
                          autoComplete="off"
                          placeholder={INSPECTION_TEXT.rowConditionHint}
                          value={value.condition}
                          status={conditionError ? 'error' : undefined}
                          aria-labelledby={`${nameId} ${conditionId}-label`}
                          aria-invalid={conditionError ? true : undefined}
                          aria-describedby={describedBy(conditionId, conditionError)}
                          onChange={(e) => setRow(row.rowNo, 'condition', e.target.value)}
                          onBlur={() => touch(`row-${row.rowNo}-condition`)}
                        />
                        <FieldError id={`${conditionId}-error`} text={conditionError} />
                      </div>
                      <div className={styles.field}>
                        <label id={`${noteId}-label`} htmlFor={noteId} className={styles.fieldLabel}>
                          {INSPECTION_TEXT.rowNote}
                        </label>
                        <Input
                          id={noteId}
                          name={`row-${row.rowNo}-note`}
                          autoComplete="off"
                          value={value.note}
                          status={noteError ? 'error' : undefined}
                          aria-labelledby={`${nameId} ${noteId}-label`}
                          aria-invalid={noteError ? true : undefined}
                          aria-describedby={describedBy(noteId, noteError)}
                          onChange={(e) => setRow(row.rowNo, 'note', e.target.value)}
                          onBlur={() => touch(`row-${row.rowNo}-note`)}
                        />
                        <FieldError id={`${noteId}-error`} text={noteError} />
                      </div>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </Flex>
      </section>

      {record.kind === 'move_out' && view.comparison && <MoveOutComparison idPrefix={scope} data={view.comparison} draft />}

      <div className={styles.field}>
        <label htmlFor={fieldId(scope, 'note')} className={styles.fieldLabel}>
          {INSPECTION_TEXT.note}
        </label>
        <Input.TextArea
          id={fieldId(scope, 'note')}
          name="note"
          rows={3}
          value={form.note}
          status={shownError('note') ? 'error' : undefined}
          aria-invalid={shownError('note') ? true : undefined}
          aria-describedby={describedBy(fieldId(scope, 'note'), shownError('note'))}
          onChange={(e) => setForm((f) => ({ ...f, note: e.target.value }))}
          onBlur={() => touch('note')}
        />
        <FieldError id={`${fieldId(scope, 'note')}-error`} text={shownError('note')} />
      </div>

      <section aria-labelledby={`${scope}-photos-title`}>
        <Flex vertical gap="small">
          <h3 id={`${scope}-photos-title`} className="type-section-title">
            {INSPECTION_TEXT.photosTitle}
          </h3>
          <InspectionPhotoGrid caseId={caseId} inspectionId={record.id} photos={draftPhotos} rows={record.rows} onRemove={(photo) => onRemovePhoto(photo.id)} />
          <PhotoUploader
            scope={scope}
            caseId={caseId}
            inspectionId={record.id}
            rows={record.rows}
            full={draftPhotos.length >= MAX_PHOTOS_PER_RECORD}
            onUploaded={onReload}
            onError={setServerError}
          />
        </Flex>
      </section>

      <Flex gap="small" wrap>
        <Button type="primary" onClick={onSubmitClick} loading={busy === 'submit'} disabled={busy === 'save'}>
          {INSPECTION_TEXT.submit}
        </Button>
        <Button onClick={() => void onSave()} loading={busy === 'save'} disabled={busy === 'submit'}>
          {INSPECTION_TEXT.saveDraft}
        </Button>
      </Flex>

      <Modal
        open={confirmOpen}
        title={INSPECTION_KIND_TEXT[record.kind].submitConfirmTitle}
        okText={INSPECTION_TEXT.submitConfirmOk}
        cancelText={INSPECTION_TEXT.submitConfirmCancel}
        confirmLoading={busy === 'submit'}
        onOk={() => void onConfirmSubmit()}
        onCancel={() => setConfirmOpen(false)}
        destroyOnHidden
      >
        <Typography.Paragraph>{INSPECTION_TEXT.submitConfirmBody}</Typography.Paragraph>
      </Modal>
    </Flex>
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

const NO_ROW = 'none' as const;

interface PhotoUploaderProps {
  scope: string;
  caseId: string;
  inspectionId: string;
  rows: InspectionView['record']['rows'];
  full: boolean;
  onUploaded: () => Promise<void>;
  onError: (text: string) => void;
}

function PhotoUploader({ scope, caseId, inspectionId, rows, full, onUploaded, onError }: PhotoUploaderProps) {
  const { message } = AntApp.useApp();
  const inputRef = useRef<HTMLInputElement>(null);
  const [caption, setCaption] = useState('');
  const [rowNo, setRowNo] = useState<number | typeof NO_ROW>(NO_ROW);
  const [uploading, setUploading] = useState(false);
  const fileId = `${scope}-photo-file`;
  const captionId = `${scope}-photo-caption`;
  const rowId = `${scope}-photo-row`;

  const onPick = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    setUploading(true);
    try {
      let uploaded = 0;
      for (const file of Array.from(files)) {
        const problem = checkPhotoFile(file);
        if (problem) {
          onError(`${file.name}：${problem}`);
          continue;
        }
        const result = await uploadDraftPhoto(caseId, inspectionId, file, { rowNo: rowNo === NO_ROW ? null : rowNo, caption });
        if (!result.ok) {
          onError(`${file.name}：${result.message}`);
          break;
        }
        uploaded += 1;
      }
      if (uploaded > 0) {
        message.success(`${INSPECTION_TEXT.photoUploaded}（${uploaded} 張）`);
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
        {INSPECTION_TEXT.photoRule}
      </Typography.Text>
      <div className={styles.field}>
        <label htmlFor={captionId} className={styles.fieldLabel}>
          {INSPECTION_TEXT.photoCaption}
        </label>
        <Input id={captionId} name="photoCaption" autoComplete="off" maxLength={200} value={caption} onChange={(e) => setCaption(e.target.value)} />
      </div>
      {rows.length > 0 && (
        <div className={styles.field}>
          <label htmlFor={rowId} className={styles.fieldLabel}>
            {INSPECTION_TEXT.photoRow}
          </label>
          <Select
            id={rowId}
            value={rowNo}
            onChange={(value: number | typeof NO_ROW) => setRowNo(value)}
            options={[{ value: NO_ROW, label: INSPECTION_TEXT.photoRowNone }, ...rows.map((r) => ({ value: r.rowNo, label: r.name }))]}
          />
        </div>
      )}
      <div className={styles.field}>
        <label htmlFor={fileId} className={styles.fieldLabel}>
          {INSPECTION_TEXT.photoPick}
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
