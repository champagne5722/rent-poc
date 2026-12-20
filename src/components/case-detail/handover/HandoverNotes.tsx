'use client';

import { useId, useRef, useState } from 'react';
import Image from 'next/image';
import { Alert, AlertDescription } from '@/components/reui/ui/alert';
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/reui/ui/alert-dialog';
import { Badge } from '@/components/reui/ui/badge';
import { Button } from '@/components/reui/ui/button';
import { Input } from '@/components/reui/ui/input';
import { Label } from '@/components/reui/ui/label';
import { Textarea } from '@/components/reui/ui/textarea';
import { errorProps } from '@/components/field-error';
import { addSupplement, photoUrl } from '@/components/inspection/inspection-api';
import { checkPhotoFile } from '@/components/inspection/photo-check';
import { formatTaipei } from '@/lib/case-display';
import { MAX_PHOTOS_PER_SUPPLEMENT, SUPPLEMENT_MAX_CHARS } from '@/lib/inspection-records/content';
import type { InspectionPhoto, InspectionRow, InspectionSupplement } from '@/lib/inspection-records/types';
import { INSPECTION_TEXT, SUPPLEMENT_SIDE_LABELS } from '@/lib/labels/inspection-labels';

// 點交照片與補充紀錄（#1100）。送出後的點交紀錄內容鎖定，只能新增補充紀錄（說明加最多三張照片），補充紀錄只能新增，不能修改或刪除。
// 照片經 /api/cases/[id]/inspections/[inspectionId]/photos 下載。草稿直接改內容，所以草稿沒有補充表單；草稿的照片上傳與移除在 HandoverDraftPhotos（#1103）。
// 網路呼叫沿用 inspection/inspection-api 的 addSupplement 與 photoUrl，檔案檢查沿用 photo-check。

export interface HandoverNotesProps {
  caseId: string;
  inspectionId: string;
  recordState: string;
  canWrite: boolean;
  photos: readonly InspectionPhoto[];
  supplements: readonly InspectionSupplement[];
  rows: readonly Pick<InspectionRow, 'rowNo' | 'name'>[];
  /** 補充成功後重新讀取點交紀錄。 */
  onAdded: () => Promise<void>;
}

const THUMB_WIDTH = 288;
const THUMB_HEIGHT = 216;

function PhotoList({ caseId, inspectionId, photos, rows, label }: { caseId: string; inspectionId: string; photos: readonly InspectionPhoto[]; rows: HandoverNotesProps['rows']; label: string }) {
  return (
    <ul aria-label={label} className="grid grid-cols-2 gap-3 sm:grid-cols-3">
      {photos.map((p, i) => {
        const caption = p.caption.trim();
        const row = p.rowNo === null ? null : (rows.find((r) => r.rowNo === p.rowNo)?.name ?? `第 ${p.rowNo + 1} 列設備`);
        return (
          <li key={p.id} className="flex flex-col gap-1 text-xs">
            <Image className="h-auto w-full rounded-md border object-cover" src={photoUrl(caseId, inspectionId, p.id)} alt={caption !== '' ? caption : `${INSPECTION_TEXT.photosTitle} ${i + 1}`} width={THUMB_WIDTH} height={THUMB_HEIGHT} unoptimized />
            {row && <span className="break-words text-muted-foreground">設備：{row}</span>}
            {caption !== '' && <span className="break-words text-muted-foreground">{caption}</span>}
          </li>
        );
      })}
    </ul>
  );
}

function SupplementForm({ caseId, inspectionId, onAdded }: Pick<HandoverNotesProps, 'caseId' | 'inspectionId' | 'onAdded'>) {
  const scope = useId();
  const fileRef = useRef<HTMLInputElement>(null);
  const [body, setBody] = useState('');
  const [files, setFiles] = useState<File[]>([]);
  const [fieldError, setFieldError] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const bodyId = `${scope}-body`;
  const fileId = `${scope}-file`;

  const resetFiles = () => {
    if (fileRef.current) fileRef.current.value = '';
    setFiles([]);
  };
  const onPick = (picked: FileList | null) => {
    const list = Array.from(picked ?? []);
    setNotice('');
    const problem = list.length > MAX_PHOTOS_PER_SUPPLEMENT ? `補充紀錄最多 ${MAX_PHOTOS_PER_SUPPLEMENT} 張照片` : list.map((f) => ({ f, p: checkPhotoFile(f) })).find((x) => x.p);
    if (problem) {
      setFailure(typeof problem === 'string' ? problem : `${problem.f.name}：${problem.p}`);
      resetFiles();
      return;
    }
    setFailure(null);
    setFiles(list);
  };

  // 補充紀錄新增後不能修改或刪除，所以通過檢查才開確認視窗
  const onAsk = () => {
    if (busy) return;
    setFailure(null);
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
    setConfirmOpen(true);
  };

  const onSend = async () => {
    if (busy) return;
    setBusy(true);
    const result = await addSupplement(caseId, inspectionId, body.trim(), files);
    setBusy(false);
    setConfirmOpen(false);
    if (!result.ok) {
      setFailure(result.message);
      return;
    }
    setBody('');
    resetFiles();
    setNotice(INSPECTION_TEXT.supplementAdded);
    await onAdded();
  };

  return (
    <form
      noValidate
      aria-label={INSPECTION_TEXT.supplementTitle}
      className="flex flex-col gap-3"
      onSubmit={(e) => {
        e.preventDefault();
        onAsk();
      }}
    >
      <p className="break-words text-sm text-muted-foreground">{INSPECTION_TEXT.supplementHint}</p>
      {failure && (
        <Alert variant="destructive">
          <AlertDescription className="break-words">{failure}</AlertDescription>
        </Alert>
      )}
      <div className="flex flex-col gap-1.5">
        <Label htmlFor={bodyId}>{INSPECTION_TEXT.supplementBody}</Label>
        <Textarea id={bodyId} name="body" rows={3} value={body} autoComplete="off" aria-required="true" {...errorProps(fieldError !== null, `${bodyId}-error`)} onChange={(e) => setBody(e.target.value)} />
        {fieldError && (
          <p id={`${bodyId}-error`} role="alert" className="break-words text-sm text-destructive">
            {fieldError}
          </p>
        )}
      </div>
      <div className="flex flex-col gap-1.5">
        <Label htmlFor={fileId}>{INSPECTION_TEXT.photoPick}</Label>
        <Input ref={fileRef} id={fileId} name="photo" type="file" accept="image/jpeg,image/png" multiple aria-describedby={`${fileId}-hint`} onChange={(e) => onPick(e.target.files)} />
        <p id={`${fileId}-hint`} className="text-sm text-muted-foreground">
          {INSPECTION_TEXT.supplementPhotoRule}
        </p>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Button type="submit" variant="outline" disabled={busy} aria-busy={busy}>
          {INSPECTION_TEXT.supplementSubmit}
        </Button>
        <p role="status" className="break-words text-sm text-muted-foreground empty:hidden">
          {notice}
        </p>
      </div>
      <AlertDialog open={confirmOpen} onOpenChange={(next) => !busy && setConfirmOpen(next)}>
        <AlertDialogContent size="sm">
          <AlertDialogHeader>
            <AlertDialogTitle>{INSPECTION_TEXT.supplementTitle}</AlertDialogTitle>
            <AlertDialogDescription className="break-words">{INSPECTION_TEXT.supplementHint}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={busy}>{INSPECTION_TEXT.submitConfirmCancel}</AlertDialogCancel>
            <AlertDialogAction
              aria-busy={busy}
              disabled={busy}
              onClick={(e) => {
                e.preventDefault();
                void onSend();
              }}
            >
              {INSPECTION_TEXT.supplementSubmit}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </form>
  );
}

export default function HandoverNotes({ caseId, inspectionId, recordState, canWrite, photos, supplements, rows, onAdded }: HandoverNotesProps) {
  const own = photos.filter((p) => p.supplementId === null);
  const canAdd = canWrite && (recordState === 'pending_lessee_confirmation' || recordState === 'confirmed');
  return (
    <div className="flex flex-col gap-6">
      <section aria-label={INSPECTION_TEXT.photosTitle} className="flex flex-col gap-2">
        <h4 className="flex min-h-9 items-center text-sm font-medium">{INSPECTION_TEXT.photosTitle}</h4>
        {own.length === 0 ? <p className="text-sm text-muted-foreground">{INSPECTION_TEXT.photosEmpty}</p> : <PhotoList caseId={caseId} inspectionId={inspectionId} photos={own} rows={rows} label={INSPECTION_TEXT.photosTitle} />}
      </section>
      <section aria-label={INSPECTION_TEXT.supplementsTitle} className="flex flex-col gap-2">
        <h4 className="flex min-h-9 items-center text-sm font-medium">{INSPECTION_TEXT.supplementsTitle}</h4>
        {supplements.length === 0 ? (
          <p className="text-sm text-muted-foreground">{INSPECTION_TEXT.supplementsEmpty}</p>
        ) : (
          <ul className="border-t">
            {supplements.map((s) => {
              const mine = photos.filter((p) => p.supplementId === s.id);
              return (
                <li key={s.id} className="flex flex-col gap-2 border-b px-1 py-3 text-sm">
                  <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-muted-foreground">
                    <span>{SUPPLEMENT_SIDE_LABELS[s.authorSide]}</span>
                    <span>{s.authorName}</span>
                    <span>{formatTaipei(s.createdAt)}</span>
                    {s.stance === 'disagree' && <Badge variant="secondary">不同意</Badge>}
                  </p>
                  <p className="whitespace-pre-wrap break-words">{s.body}</p>
                  {mine.length > 0 && <PhotoList caseId={caseId} inspectionId={inspectionId} photos={mine} rows={rows} label={`${INSPECTION_TEXT.photosTitle}（${s.authorName}的補充）`} />}
                </li>
              );
            })}
          </ul>
        )}
      </section>
      {canAdd && (
        <section aria-label={INSPECTION_TEXT.supplementTitle} className="flex flex-col gap-2">
          <h4 className="flex min-h-9 items-center text-sm font-medium">{INSPECTION_TEXT.supplementTitle}</h4>
          <SupplementForm caseId={caseId} inspectionId={inspectionId} onAdded={onAdded} />
        </section>
      )}
    </div>
  );
}
