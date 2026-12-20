'use client';

import { useRef, useState } from 'react';
import { Alert, AlertDescription } from '@/components/reui/ui/alert';
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/reui/ui/alert-dialog';
import { Button } from '@/components/reui/ui/button';
import { cancelMoveOut } from '@/components/inspection/inspection-api';
import type { InspectionView } from '@/lib/inspection-records/types';
import { MOVE_OUT_TEXT } from '@/lib/labels/inspection-labels';

// 新版案件詳情「點交與修繕」頁籤的「取消退租」（#1043，規格 #1028 R10，API 在 #1038）。
// 案件在退租中、而且退租點交是草稿或待承租人確認時，發起者得取消，案件回到生效中，之後能重新發起退租。
// 待承租人確認的退租點交取消時會一併撤回，承租人不能再確認；所以先開確認視窗，確認前不呼叫 API。
// 已確認或視為完成時不顯示取消（伺服器仍會回 409 inspection_submitted，顯示伺服器訊息）。
// 權限與狀態的檢查在 API：沒有寫入權限時呼叫端不顯示。

export type MoveOutRecordState = InspectionView['record']['state'];

/** 取消退租的入口要不要顯示：退租中，沒有退租點交，或退租點交是草稿、待承租人確認。 */
export function canCancelMoveOut(caseState: string, moveOutState: MoveOutRecordState | undefined): boolean {
  if (caseState !== 'move_out') return false;
  return moveOutState === undefined || moveOutState === 'draft' || moveOutState === 'pending_lessee_confirmation';
}

export interface CaseMoveOutCancelProps {
  caseId: string;
  /** 取消成功之後：重新讀取點交紀錄與案件，畫面回到生效中。 */
  onCancelled: () => void | Promise<void>;
}

export default function CaseMoveOutCancel({ caseId, onCancelled }: CaseMoveOutCancelProps) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  // 連點時狀態還沒更新，用 ref 擋住第二次送出
  const sending = useRef(false);

  const onSend = async () => {
    if (sending.current) return;
    sending.current = true;
    setBusy(true);
    const result = await cancelMoveOut(caseId);
    sending.current = false;
    setBusy(false);
    setOpen(false);
    if (!result.ok) {
      setFailure(result.message);
      // 案件已不在退租中（別人先取消了）：重新讀取，讓這一區消失
      if (result.code === 'wrong_state') await onCancelled();
      return;
    }
    setFailure(null);
    await onCancelled();
  };

  return (
    <section aria-label={MOVE_OUT_TEXT.cancelButton}>
      <h2 className="flex min-h-9 items-center text-sm font-medium">{MOVE_OUT_TEXT.cancelButton}</h2>
      <div className="flex flex-col gap-3 border-t py-3 text-sm">
        {failure && (
          <Alert variant="destructive" role="alert">
            <AlertDescription className="break-words">{failure}</AlertDescription>
          </Alert>
        )}
        <p className="break-words text-muted-foreground">{MOVE_OUT_TEXT.cancelHint}</p>
        <div>
          <Button size="sm" variant="destructive" disabled={busy} onClick={() => setOpen(true)}>
            {MOVE_OUT_TEXT.cancelButton}
          </Button>
        </div>
      </div>
      <AlertDialog open={open} onOpenChange={(next) => !busy && setOpen(next)}>
        <AlertDialogContent size="sm">
          <AlertDialogHeader>
            <AlertDialogTitle>{MOVE_OUT_TEXT.cancelConfirmTitle}</AlertDialogTitle>
            <AlertDialogDescription className="break-words">{MOVE_OUT_TEXT.cancelConfirmBody}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={busy}>{MOVE_OUT_TEXT.keepButton}</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              disabled={busy}
              aria-busy={busy}
              onClick={(e) => {
                e.preventDefault();
                void onSend();
              }}
            >
              {busy ? MOVE_OUT_TEXT.cancelBusy : MOVE_OUT_TEXT.cancelConfirmOk}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  );
}
