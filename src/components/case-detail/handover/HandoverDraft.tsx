'use client';

import { useState } from 'react';
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/reui/ui/alert-dialog';
import { Button } from '@/components/reui/ui/button';
import { Input } from '@/components/reui/ui/input';
import { Label } from '@/components/reui/ui/label';
import { NativeSelect, NativeSelectOption } from '@/components/reui/ui/native-select';
import { Textarea } from '@/components/reui/ui/textarea';
import { errorProps } from '@/components/field-error';
import HandoverDraftPhotos from './HandoverDraftPhotos';
import { draftPhotos } from '@/lib/case-detail/handover-photos';
import { saveDraft, submitInspection } from '@/components/inspection/inspection-api';
import {
  fieldId,
  formFromRecord,
  hasErrors,
  isDirty,
  rowFieldId,
  submitErrors,
  toPatch,
  validateDraft,
  type DraftErrors,
  type DraftForm,
  type MeterKey,
} from '@/components/inspection/form-state';
import type { InspectionKind, InspectionPhoto, InspectionView } from '@/lib/inspection-records/types';
import { INSPECTION_KIND_TEXT, INSPECTION_TEXT, METER_FIELD_LABELS } from '@/lib/labels/inspection-labels';

// 入住與退租點交的草稿表單（#1040）。欄位規則與驗證用舊版同一份（inspection/form-state），伺服器仍是最後一道檢查。
// 欄位有：點交日期、電表、瓦斯表、水表（選填）、每列設備的狀態與備註、整體備註；退租點交每列另有「現在的設備」。
// 送出不可逆（送出後內容鎖定，只能補充），所以先檢查必填、通過才開確認視窗；有缺的欄位把原因寫在欄位旁，並在表單上方列出摘要。
// 主要按鈕只有「送出」一顆；儲存草稿用 outline。草稿的照片上傳與移除在 HandoverDraftPhotos（#1103）；送出後的照片與補充紀錄在 HandoverNotes（#1100）。

const SCOPE = 'handover';

export interface HandoverDraftProps {
  caseId: string;
  kind: InspectionKind;
  view: InspectionView;
  /** 回傳新的紀錄，由上層換進畫面。 */
  onChanged: (view: InspectionView) => void;
}

function FieldError({ id, text }: { id: string; text?: string }) {
  if (!text) return null;
  return (
    <p id={id} role="alert" className="break-words text-sm text-destructive">
      {text}
    </p>
  );
}

export default function HandoverDraft({ caseId, kind, view, onChanged }: HandoverDraftProps) {
  const scope = `${SCOPE}-${kind}`;
  const [form, setForm] = useState<DraftForm>(() => formFromRecord(view.record));
  const [errors, setErrors] = useState<DraftErrors | null>(null);
  const [busy, setBusy] = useState<'save' | 'submit' | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [notice, setNotice] = useState('');
  const [confirmOpen, setConfirmOpen] = useState(false);
  const text = INSPECTION_KIND_TEXT[kind];
  const err = errors ?? { rows: {} };
  const dirty = isDirty(form, view.record);

  const set = (patch: Partial<DraftForm>) => {
    setForm((f) => ({ ...f, ...patch }));
    setNotice('');
  };
  const setRow = (rowNo: number, patch: Partial<DraftForm['rows'][number]>) => set({ rows: form.rows.map((r) => (r.rowNo === rowNo ? { ...r, ...patch } : r)) });

  // 照片的上傳與移除已經存在伺服器，所以直接把新的清單換進上層的紀錄，不經過「儲存草稿」
  const onPhotosChanged = (next: InspectionPhoto[]) => onChanged({ ...view, photos: [...view.photos.filter((p) => p.supplementId !== null), ...next] });

  const persist = async (): Promise<InspectionView | null> => {
    const result = await saveDraft(caseId, view.record.id, toPatch(form));
    if (!result.ok) {
      setFailure(result.message);
      return null;
    }
    return result.data;
  };

  const onSave = async () => {
    if (busy) return;
    const found = validateDraft(form);
    setErrors(found);
    if (hasErrors(found)) return;
    setBusy('save');
    setFailure(null);
    const saved = await persist();
    setBusy(null);
    if (saved) {
      setNotice(INSPECTION_TEXT.draftSaved);
      onChanged(saved);
    }
  };

  const onAskSubmit = () => {
    if (busy) return;
    const found = submitErrors(form);
    setErrors(found);
    setFailure(null);
    if (!hasErrors(found)) setConfirmOpen(true);
  };

  const onSubmit = async () => {
    if (busy) return;
    setBusy('submit');
    setFailure(null);
    const saved = dirty ? await persist() : view;
    if (!saved) {
      setBusy(null);
      setConfirmOpen(false);
      return;
    }
    const result = await submitInspection(caseId, view.record.id);
    setBusy(null);
    if (!result.ok) {
      setFailure(result.message);
      setConfirmOpen(false);
      return;
    }
    setConfirmOpen(false);
    setNotice(INSPECTION_TEXT.submitted);
    onChanged(result.data);
  };

  const meter = (key: MeterKey, required: boolean) => {
    const id = fieldId(scope, key);
    return (
      <div className="flex flex-col gap-1.5">
        <Label htmlFor={id}>
          {METER_FIELD_LABELS[key]}
          {!required && <span className="font-normal text-muted-foreground">（選填）</span>}
        </Label>
        <Input id={id} name={key} inputMode="decimal" autoComplete="off" value={form[key]} aria-required={required || undefined} {...errorProps(!!err[key], `${id}-error`)} onChange={(e) => set({ [key]: e.target.value } as Partial<DraftForm>)} />
        <FieldError id={`${id}-error`} text={err[key]} />
      </div>
    );
  };

  const dateId = fieldId(scope, 'inspectedOn');
  const noteId = fieldId(scope, 'note');
  const summary = errors && hasErrors(errors);

  return (
    <form
      className="flex flex-col gap-6"
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        onAskSubmit();
      }}
    >
      {summary && (
        <p role="alert" className="break-words text-sm text-destructive">
          {INSPECTION_TEXT.submitErrorsTitle}，請看標示的欄位。
        </p>
      )}
      <div className="grid gap-4 sm:grid-cols-2">
        <div className="flex flex-col gap-1.5">
          <Label htmlFor={dateId}>{INSPECTION_TEXT.inspectedOn}</Label>
          <Input id={dateId} name="inspectedOn" type="date" value={form.inspectedOn} aria-required="true" {...errorProps(!!err.inspectedOn, `${dateId}-error`)} onChange={(e) => set({ inspectedOn: e.target.value })} />
          <FieldError id={`${dateId}-error`} text={err.inspectedOn} />
        </div>
        {meter('electricity', true)}
        {meter('gas', true)}
        {meter('water', false)}
      </div>

      {view.record.rows.length === 0 ? (
        <p className="text-sm text-muted-foreground">{INSPECTION_TEXT.rowsEmpty}</p>
      ) : (
        <section aria-label={INSPECTION_TEXT.rowsTitle}>
          <h4 className="flex min-h-9 items-center text-sm font-medium">{INSPECTION_TEXT.rowsTitle}</h4>
          <ul className="border-t">
            {view.record.rows.map((r) => {
              const f = form.rows.find((x) => x.rowNo === r.rowNo)!;
              const e = err.rows[r.rowNo] ?? {};
              const condId = rowFieldId(scope, r.rowNo, 'condition');
              const rowNoteId = rowFieldId(scope, r.rowNo, 'note');
              const options = (view.currentOptions ?? []).filter((o) => o.provider === r.provider);
              return (
                <li key={r.rowNo} className="flex flex-col gap-3 border-b px-1 py-3 text-sm">
                  <p className="break-words font-medium">
                    {r.name}
                    <span className="font-normal text-muted-foreground">，數量 {r.quantity}</span>
                  </p>
                  {kind === 'move_out' && f.currentMovableId !== undefined && (
                    <div className="flex flex-col gap-1.5">
                      <Label htmlFor={`${scope}-row-${r.rowNo}-current`}>{INSPECTION_TEXT.rowCurrent}</Label>
                      <NativeSelect id={`${scope}-row-${r.rowNo}-current`} className="w-full" value={f.currentMovableId ?? ''} onChange={(ev) => setRow(r.rowNo, { currentMovableId: ev.target.value === '' ? null : ev.target.value })}>
                        <NativeSelectOption value="">{INSPECTION_TEXT.rowNotInUnit}</NativeSelectOption>
                        {options.map((o) => (
                          <NativeSelectOption key={o.movableId} value={o.movableId}>
                            {o.name}
                            {o.model ? `（${o.model}）` : ''}，數量 {o.quantity}
                          </NativeSelectOption>
                        ))}
                      </NativeSelect>
                    </div>
                  )}
                  <div className="grid gap-3 sm:grid-cols-2">
                    <div className="flex flex-col gap-1.5">
                      <Label htmlFor={condId}>{INSPECTION_TEXT.rowCondition}</Label>
                      <Input id={condId} value={f.condition} placeholder={INSPECTION_TEXT.rowConditionHint} autoComplete="off" aria-required="true" {...errorProps(!!e.condition, `${condId}-error`)} onChange={(ev) => setRow(r.rowNo, { condition: ev.target.value })} />
                      <FieldError id={`${condId}-error`} text={e.condition} />
                    </div>
                    <div className="flex flex-col gap-1.5">
                      <Label htmlFor={rowNoteId}>
                        {INSPECTION_TEXT.rowNote}
                        <span className="font-normal text-muted-foreground">（選填）</span>
                      </Label>
                      <Input id={rowNoteId} value={f.note} autoComplete="off" {...errorProps(!!e.note, `${rowNoteId}-error`)} onChange={(ev) => setRow(r.rowNo, { note: ev.target.value })} />
                      <FieldError id={`${rowNoteId}-error`} text={e.note} />
                    </div>
                  </div>
                </li>
              );
            })}
          </ul>
        </section>
      )}

      <HandoverDraftPhotos caseId={caseId} inspectionId={view.record.id} photos={draftPhotos(view.photos)} rows={view.record.rows} disabled={busy !== null} onPhotosChanged={onPhotosChanged} />

      <div className="flex flex-col gap-1.5">
        <Label htmlFor={noteId}>
          {INSPECTION_TEXT.note}
          <span className="font-normal text-muted-foreground">（選填）</span>
        </Label>
        <Textarea id={noteId} rows={3} value={form.note} autoComplete="off" {...errorProps(!!err.note, `${noteId}-error`)} onChange={(e) => set({ note: e.target.value })} />
        <FieldError id={`${noteId}-error`} text={err.note} />
      </div>

      {failure && (
        <p role="alert" className="break-words text-sm text-destructive">
          {failure}
        </p>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <Button type="submit" disabled={busy !== null} aria-busy={busy === 'submit'}>
          {busy === 'submit' ? '送出中…' : INSPECTION_TEXT.submit}
        </Button>
        <Button type="button" variant="outline" disabled={busy !== null} aria-busy={busy === 'save'} onClick={() => void onSave()}>
          {busy === 'save' ? '儲存中…' : INSPECTION_TEXT.saveDraft}
        </Button>
        <p role="status" className="break-words text-sm text-muted-foreground empty:hidden">
          {notice}
        </p>
      </div>
      <p className="break-words text-sm text-muted-foreground">{INSPECTION_TEXT.draftNotice}</p>

      <AlertDialog
        open={confirmOpen}
        onOpenChange={(next) => {
          if (busy) return;
          setConfirmOpen(next);
        }}
      >
        <AlertDialogContent size="sm">
          <AlertDialogHeader>
            <AlertDialogTitle>{text.submitConfirmTitle}</AlertDialogTitle>
            <AlertDialogDescription className="break-words">{INSPECTION_TEXT.submitConfirmBody}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={busy !== null}>{INSPECTION_TEXT.submitConfirmCancel}</AlertDialogCancel>
            <AlertDialogAction
              aria-busy={busy === 'submit'}
              disabled={busy !== null}
              onClick={(e) => {
                e.preventDefault();
                void onSubmit();
              }}
            >
              {busy === 'submit' ? '送出中…' : INSPECTION_TEXT.submitConfirmOk}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </form>
  );
}
