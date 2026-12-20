'use client';

import { useId, useRef, useState } from 'react';
import Image from 'next/image';
import { Alert, AlertDescription } from '@/components/reui/ui/alert';
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/reui/ui/alert-dialog';
import { Button } from '@/components/reui/ui/button';
import { Input } from '@/components/reui/ui/input';
import { Label } from '@/components/reui/ui/label';
import { NativeSelect, NativeSelectOption } from '@/components/reui/ui/native-select';
import { photoUrl, removeDraftPhoto, uploadDraftPhoto } from '@/components/inspection/inspection-api';
import { photoSlotsLeft, uploadPhotos } from '@/lib/case-detail/handover-photos';
import { MAX_PHOTOS_PER_RECORD } from '@/lib/inspection-records/content';
import type { InspectionPhoto, InspectionRow } from '@/lib/inspection-records/types';
import { INSPECTION_TEXT } from '@/lib/labels/inspection-labels';

// 點交草稿的照片區（#1103）。草稿可以上傳與移除照片，送出後內容鎖定，照片改在 HandoverNotes 唯讀顯示。
// 網路呼叫沿用 inspection/inspection-api 的 uploadDraftPhoto 與 removeDraftPhoto；上傳或移除成功後，把新的照片清單交給上層換進畫面。
// 移除照片是不可還原的，所以先開確認視窗。

export interface HandoverDraftPhotosProps {
  caseId: string;
  inspectionId: string;
  /** 這份草稿本身的照片（不含補充紀錄的照片）。 */
  photos: readonly InspectionPhoto[];
  rows: readonly Pick<InspectionRow, 'rowNo' | 'name'>[];
  /** 上傳或移除成功後，回傳新的照片清單。 */
  onPhotosChanged: (photos: InspectionPhoto[]) => void;
  /** 儲存或送出進行中時停用。 */
  disabled?: boolean;
}

const THUMB_WIDTH = 288;
const THUMB_HEIGHT = 216;
const NO_ROW = '';

const altOf = (p: Pick<InspectionPhoto, 'caption'>, i: number) => (p.caption.trim() !== '' ? p.caption.trim() : `${INSPECTION_TEXT.photosTitle} ${i + 1}`);

export default function HandoverDraftPhotos({ caseId, inspectionId, photos, rows, onPhotosChanged, disabled = false }: HandoverDraftPhotosProps) {
  const scope = useId();
  const fileRef = useRef<HTMLInputElement>(null);
  const [caption, setCaption] = useState('');
  const [rowValue, setRowValue] = useState(NO_ROW);
  const [uploading, setUploading] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [target, setTarget] = useState<{ photo: InspectionPhoto; alt: string } | null>(null);
  const [failures, setFailures] = useState<string[]>([]);
  const [notice, setNotice] = useState('');
  const fileId = `${scope}-file`;
  const captionId = `${scope}-caption`;
  const rowId = `${scope}-row`;
  const slotsLeft = photoSlotsLeft(photos.length);
  const full = slotsLeft === 0;
  const busy = uploading || removing || disabled;

  const onPick = async (picked: FileList | null) => {
    const files = Array.from(picked ?? []);
    if (files.length === 0 || busy) return;
    setUploading(true);
    setNotice('');
    setFailures([]);
    const result = await uploadPhotos(files, {
      rowNo: rowValue === NO_ROW ? null : Number(rowValue),
      caption,
      slotsLeft,
      upload: (file, options) => uploadDraftPhoto(caseId, inspectionId, file, options),
    });
    setUploading(false);
    if (fileRef.current) fileRef.current.value = '';
    setFailures(result.errors);
    if (result.photos.length > 0) {
      setCaption('');
      setNotice(`${INSPECTION_TEXT.photoUploaded}（${result.photos.length} 張）`);
      onPhotosChanged([...photos, ...result.photos]);
    }
  };

  const onRemove = async () => {
    if (!target || removing) return;
    setRemoving(true);
    setNotice('');
    setFailures([]);
    const result = await removeDraftPhoto(caseId, inspectionId, target.photo.id);
    setRemoving(false);
    if (!result.ok) {
      setFailures([result.message]);
      setTarget(null);
      return;
    }
    const removedId = target.photo.id;
    setTarget(null);
    setNotice(INSPECTION_TEXT.photoRemoved);
    onPhotosChanged(photos.filter((p) => p.id !== removedId));
  };

  const rowName = (rowNo: number | null) => (rowNo === null ? null : (rows.find((r) => r.rowNo === rowNo)?.name ?? `第 ${rowNo + 1} 列設備`));

  return (
    <section aria-label={INSPECTION_TEXT.photosTitle} className="flex flex-col gap-3">
      <h4 className="flex min-h-9 items-center text-sm font-medium">{INSPECTION_TEXT.photosTitle}</h4>
      {photos.length === 0 ? (
        <p className="text-sm text-muted-foreground">{INSPECTION_TEXT.photosEmpty}</p>
      ) : (
        <ul aria-label={INSPECTION_TEXT.photosTitle} className="grid grid-cols-2 gap-3 sm:grid-cols-3">
          {photos.map((p, i) => {
            const alt = altOf(p, i);
            const row = rowName(p.rowNo);
            return (
              <li key={p.id} className="flex flex-col gap-1 text-xs">
                <Image className="h-auto w-full rounded-md border object-cover" src={photoUrl(caseId, inspectionId, p.id)} alt={alt} width={THUMB_WIDTH} height={THUMB_HEIGHT} unoptimized />
                {row && <span className="break-words text-muted-foreground">設備：{row}</span>}
                {p.caption.trim() !== '' && <span className="break-words text-muted-foreground">{p.caption}</span>}
                <div>
                  <Button type="button" size="sm" variant="outline" disabled={busy} aria-label={`${INSPECTION_TEXT.photoRemove}：${alt}`} onClick={() => setTarget({ photo: p, alt })}>
                    {INSPECTION_TEXT.photoRemove}
                  </Button>
                </div>
              </li>
            );
          })}
        </ul>
      )}

      <p className="break-words text-sm text-muted-foreground">{INSPECTION_TEXT.photoRule}</p>
      {failures.length > 0 && (
        <Alert variant="destructive">
          <AlertDescription className="break-words">
            {failures.map((f) => (
              <span key={f} className="block">
                {f}
              </span>
            ))}
          </AlertDescription>
        </Alert>
      )}
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="flex flex-col gap-1.5">
          <Label htmlFor={captionId}>{INSPECTION_TEXT.photoCaption}</Label>
          <Input id={captionId} name="photoCaption" autoComplete="off" maxLength={200} value={caption} onChange={(e) => setCaption(e.target.value)} />
        </div>
        {rows.length > 0 && (
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={rowId}>{INSPECTION_TEXT.photoRow}</Label>
            <NativeSelect id={rowId} className="w-full" value={rowValue} onChange={(e) => setRowValue(e.target.value)}>
              <NativeSelectOption value={NO_ROW}>{INSPECTION_TEXT.photoRowNone}</NativeSelectOption>
              {rows.map((r) => (
                <NativeSelectOption key={r.rowNo} value={String(r.rowNo)}>
                  {r.name}
                </NativeSelectOption>
              ))}
            </NativeSelect>
          </div>
        )}
      </div>
      <div className="flex flex-col gap-1.5">
        <Label htmlFor={fileId}>{INSPECTION_TEXT.photoPick}</Label>
        <Input ref={fileRef} id={fileId} name="photo" type="file" accept="image/jpeg,image/png" multiple disabled={busy || full} aria-busy={uploading} aria-describedby={full ? `${fileId}-full` : undefined} onChange={(e) => void onPick(e.target.files)} />
        {full && (
          <p id={`${fileId}-full`} className="text-sm text-muted-foreground">
            已達 {MAX_PHOTOS_PER_RECORD} 張上限，要再傳請先刪除不要的照片。
          </p>
        )}
        {uploading && (
          <p role="status" className="text-sm text-muted-foreground">
            上傳中…
          </p>
        )}
      </div>
      <p role="status" className="break-words text-sm text-muted-foreground empty:hidden">
        {notice}
      </p>

      <AlertDialog open={target !== null} onOpenChange={(next) => !removing && !next && setTarget(null)}>
        <AlertDialogContent size="sm">
          <AlertDialogHeader>
            <AlertDialogTitle>{INSPECTION_TEXT.photoRemoveConfirm}</AlertDialogTitle>
            <AlertDialogDescription className="break-words">{target?.alt}。刪除後不能復原，要再用請重新上傳。</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={removing}>{INSPECTION_TEXT.submitConfirmCancel}</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              aria-busy={removing}
              disabled={removing}
              onClick={(e) => {
                e.preventDefault();
                void onRemove();
              }}
            >
              {removing ? '刪除中…' : INSPECTION_TEXT.photoRemove}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  );
}
