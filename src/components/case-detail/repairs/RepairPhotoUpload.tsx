'use client';

import { useId, useRef, useState } from 'react';
import { Alert, AlertDescription } from '@/components/reui/ui/alert';
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/reui/ui/alert-dialog';
import { Button } from '@/components/reui/ui/button';
import { Input } from '@/components/reui/ui/input';
import { Label } from '@/components/reui/ui/label';
import { checkPhotoSelection, uploadPhotos } from '@/components/repairs/photo-upload';
import { MAX_PHOTOS_PER_REPAIR } from '@/lib/repairs/content';
import { REPAIR_TEXT } from '@/lib/labels/repair-labels';

// 修繕照片上傳（#1107）。先選檔，按「上傳照片」後開確認視窗：照片上傳後不能刪除，也不能更換。
// 完成與取消之前才顯示這一區。逐張上傳，失敗的列出檔名與原因。

export interface RepairPhotoUploadProps {
  caseId: string;
  repairId: string;
  /** 目前已有幾張。 */
  count: number;
  onUploaded: () => Promise<void>;
}

export default function RepairPhotoUpload({ caseId, repairId, count, onUploaded }: RepairPhotoUploadProps) {
  const scope = useId();
  const fileRef = useRef<HTMLInputElement>(null);
  const [files, setFiles] = useState<File[]>([]);
  const [caption, setCaption] = useState('');
  const [problems, setProblems] = useState<string[]>([]);
  const [notice, setNotice] = useState('');
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [uploading, setUploading] = useState(false);
  const full = count >= MAX_PHOTOS_PER_REPAIR;
  const fileId = `${scope}-file`;
  const captionId = `${scope}-caption`;

  const clearInput = () => {
    if (fileRef.current) fileRef.current.value = '';
  };

  const onPick = (picked: FileList | null) => {
    const list = Array.from(picked ?? []);
    setNotice('');
    const problem = list.length === 0 ? null : checkPhotoSelection(list, count);
    if (problem) {
      setProblems([problem]);
      setFiles([]);
      clearInput();
      return;
    }
    setProblems([]);
    setFiles(list);
  };

  const onSend = async () => {
    if (uploading || files.length === 0) return;
    setUploading(true);
    const outcome = await uploadPhotos(caseId, repairId, files, caption);
    setUploading(false);
    setConfirmOpen(false);
    setProblems(outcome.failed.map((f) => `${f.file.name}：${f.message}`));
    setFiles([]);
    clearInput();
    if (outcome.uploaded > 0) {
      setCaption('');
      setNotice(`${REPAIR_TEXT.photoUploaded}（${outcome.uploaded} 張）`);
      await onUploaded();
    }
  };

  return (
    <div className="flex flex-col gap-3">
      <p className="break-words text-sm text-muted-foreground">{REPAIR_TEXT.photoRule}</p>
      {problems.length > 0 && (
        <Alert variant="destructive" role="alert">
          <AlertDescription className="break-words">
            {problems.map((p) => (
              <span key={p} className="block">
                {p}
              </span>
            ))}
          </AlertDescription>
        </Alert>
      )}
      <div className="flex flex-col gap-1.5">
        <Label htmlFor={captionId}>{REPAIR_TEXT.photoCaption}</Label>
        <Input id={captionId} name="photoCaption" autoComplete="off" maxLength={200} value={caption} onChange={(e) => setCaption(e.target.value)} />
      </div>
      <div className="flex flex-col gap-1.5">
        <Label htmlFor={fileId}>{REPAIR_TEXT.photoPick}</Label>
        <Input ref={fileRef} id={fileId} name="photo" type="file" accept="image/jpeg,image/png" multiple disabled={uploading || full} onChange={(e) => onPick(e.target.files)} />
        {full && <p className="text-sm text-muted-foreground">已達 {MAX_PHOTOS_PER_REPAIR} 張上限。</p>}
        {files.length > 0 && <p className="text-sm text-muted-foreground">{REPAIR_TEXT.photoPicked(files.length)}</p>}
      </div>
      <div>
        <Button type="button" size="sm" variant="outline" disabled={files.length === 0 || uploading} onClick={() => setConfirmOpen(true)}>
          {REPAIR_TEXT.photoUpload}
        </Button>
      </div>
      <p role="status" className="break-words text-sm text-muted-foreground empty:hidden">
        {notice}
      </p>
      <AlertDialog open={confirmOpen} onOpenChange={(next) => !uploading && setConfirmOpen(next)}>
        <AlertDialogContent size="sm">
          <AlertDialogHeader>
            <AlertDialogTitle>{REPAIR_TEXT.photoUploadConfirmTitle}</AlertDialogTitle>
            <AlertDialogDescription>{REPAIR_TEXT.photoUploadConfirmBody(files.length)}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={uploading}>{REPAIR_TEXT.photoUploadConfirmBack}</AlertDialogCancel>
            <AlertDialogAction
              disabled={uploading}
              aria-busy={uploading}
              onClick={(e) => {
                e.preventDefault();
                void onSend();
              }}
            >
              {uploading ? REPAIR_TEXT.photoUploading : REPAIR_TEXT.photoUploadConfirmOk}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
