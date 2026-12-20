'use client';

import { useState, type FormEvent } from 'react';
import { Button } from '@/components/reui/ui/button';
import { DialogFooter } from '@/components/reui/ui/dialog';
import { Input } from '@/components/reui/ui/input';
import { Label } from '@/components/reui/ui/label';
import { errorProps } from '@/components/field-error';
import { disclosureFileProblem } from './brokering-api';

// 上傳不動產說明書的對話框內容（#1048）。未選檔或檔案不合格時送出鈕停用；失敗原因寫在欄位旁。
// 標題與說明在 CaseBrokering 的對話框，這裡只有欄位與按鈕。

const UPLOAD_ERROR_ID = 'disclosure-upload-error';

export function UploadDisclosureForm({
  replacing,
  busy,
  error,
  onSubmit,
  onCancel,
  onEdit,
}: {
  replacing: boolean;
  busy: boolean;
  error: string | null;
  onSubmit: (file: File) => void;
  onCancel: () => void;
  onEdit: () => void;
}) {
  const [file, setFile] = useState<File | null>(null);
  const problem = file ? disclosureFileProblem(file) : null;
  const shown = error ?? problem;
  return (
    <form
      onSubmit={(e: FormEvent) => {
        e.preventDefault();
        if (file && !problem) onSubmit(file);
      }}
      className="flex flex-col gap-4"
    >
      <div className="flex flex-col gap-1.5">
        <Label htmlFor="disclosure-file">不動產說明書（PDF）</Label>
        <Input
          id="disclosure-file"
          name="file"
          type="file"
          accept="application/pdf"
          required
          disabled={busy}
          {...errorProps(shown !== null, UPLOAD_ERROR_ID)}
          onChange={(e) => {
            setFile(e.target.files?.[0] ?? null);
            onEdit();
          }}
        />
        <p className="text-sm text-muted-foreground">只收 PDF，10 MB 以內。經紀人、出租人、承租人依序簽完後，租賃合約才能送簽。</p>
        {replacing && <p className="text-sm text-muted-foreground">換檔會取代目前這一份。</p>}
      </div>
      {shown && (
        <p id={UPLOAD_ERROR_ID} role="alert" className="text-sm text-destructive">
          {shown}
        </p>
      )}
      <DialogFooter>
        <Button type="button" variant="outline" onClick={onCancel}>
          取消
        </Button>
        <Button type="submit" disabled={busy || !file || problem !== null} aria-busy={busy}>
          {busy ? '上傳中…' : '上傳'}
        </Button>
      </DialogFooter>
    </form>
  );
}
