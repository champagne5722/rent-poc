'use client';

import { useId, useState } from 'react';
import { Alert, AlertDescription } from '@/components/reui/ui/alert';
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/reui/ui/alert-dialog';
import { Button } from '@/components/reui/ui/button';
import { addRepairNote } from '@/components/repairs/repair-api';
import { fieldId, validateNote } from '@/components/repairs/form-state';
import { formatTaipei } from '@/lib/case-display';
import { REPAIR_TEXT } from '@/lib/labels/repair-labels';
import type { RepairInternalNote } from '@/lib/repairs/types';
import { AreaRow } from './RepairFields';

// 內部備註（#1107）：只有主辦組織看得到與新增。備註只能新增，不能修改或刪除，所以按下新增後先開確認視窗。
// 完成與取消之後仍能新增。onAdded 沒給時（唯讀）只列出備註。

export interface RepairNotesProps {
  caseId: string;
  repairId: string;
  notes: readonly RepairInternalNote[];
  onAdded?: () => Promise<void>;
}

export default function RepairNotes({ caseId, repairId, notes, onAdded }: RepairNotesProps) {
  const scope = useId();
  const [body, setBody] = useState('');
  const [submitted, setSubmitted] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const errors = submitted ? validateNote(body) : {};

  const onAsk = () => {
    setSubmitted(true);
    setFailure(null);
    if (Object.keys(validateNote(body)).length > 0) {
      document.getElementById(fieldId(scope, 'body'))?.focus();
      return;
    }
    setConfirmOpen(true);
  };

  const onSend = async () => {
    if (busy) return;
    setBusy(true);
    const result = await addRepairNote(caseId, repairId, body.trim());
    setBusy(false);
    setConfirmOpen(false);
    if (!result.ok) {
      setFailure(result.message);
      return;
    }
    setBody('');
    setSubmitted(false);
    await onAdded?.();
  };

  return (
    <section aria-label={REPAIR_TEXT.notesTitle} className="flex flex-col gap-2">
      <h3 className="text-sm font-medium">{REPAIR_TEXT.notesTitle}</h3>
      <p className="text-sm text-muted-foreground">{REPAIR_TEXT.notesHint}</p>
      {notes.length === 0 ? (
        <p className="text-sm text-muted-foreground">{REPAIR_TEXT.notesEmpty}</p>
      ) : (
        <ul className="flex flex-col gap-2">
          {notes.map((n) => (
            <li key={n.id} className="flex flex-col gap-0.5 rounded-md border px-3 py-2 text-sm">
              <span className="text-xs text-muted-foreground">
                {n.authorName}　{formatTaipei(n.createdAt)}
              </span>
              <p className="whitespace-pre-wrap break-words">{n.body}</p>
            </li>
          ))}
        </ul>
      )}
      {onAdded && (
        <form
          noValidate
          className="flex flex-col gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            onAsk();
          }}
        >
          <p className="text-sm text-muted-foreground">{REPAIR_TEXT.noteImmutable}</p>
          {failure && (
            <Alert variant="destructive" role="alert">
              <AlertDescription className="break-words">{failure}</AlertDescription>
            </Alert>
          )}
          <AreaRow scope={scope} name="body" label={REPAIR_TEXT.noteLabel} required value={body} error={errors.body} onChange={setBody} />
          <div>
            <Button type="submit" size="sm" variant="outline">
              {REPAIR_TEXT.noteSubmit}
            </Button>
          </div>
        </form>
      )}
      <AlertDialog open={confirmOpen} onOpenChange={(next) => !busy && setConfirmOpen(next)}>
        <AlertDialogContent size="sm">
          <AlertDialogHeader>
            <AlertDialogTitle>{REPAIR_TEXT.noteConfirmTitle}</AlertDialogTitle>
            <AlertDialogDescription>{REPAIR_TEXT.noteConfirmBody}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={busy}>{REPAIR_TEXT.noteConfirmBack}</AlertDialogCancel>
            <AlertDialogAction
              disabled={busy}
              aria-busy={busy}
              onClick={(e) => {
                e.preventDefault();
                void onSend();
              }}
            >
              {REPAIR_TEXT.noteConfirmOk}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  );
}
