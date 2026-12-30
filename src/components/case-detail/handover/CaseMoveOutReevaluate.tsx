'use client';

import { useRef, useState } from 'react';
import { Alert, AlertDescription } from '@/components/reui/ui/alert';
import { Button } from '@/components/reui/ui/button';
import { reevaluateMoveOut } from '@/components/inspection/inspection-api';
import { MOVE_OUT_TEXT } from '@/lib/labels/inspection-labels';
import type { MoveOutRecordState } from './CaseMoveOutCancel';

// 「點交與修繕」頁籤的「重新檢查退租進度」（#1720，PR #1740 盲審必改 1）。
// 退租點交已確認或視為完成，案件卻還在退租中：推進到結算中的前提可能早就成立，只是成立的當下沒有被評估
// （修正之前，退租點交能在案件生效中被確認）。這時取消退租不能用，其他操作也都被擋，這顆按鈕是出口。
// 按下後系統照現有規則重新評估一次：成立就進結算中，畫面跟著更新；不成立時寫明還缺什麼、誰要做什麼。
// 它不替任何人確認，所以不需要確認視窗。權限與狀態的檢查在 API：沒有寫入權限時呼叫端不顯示。

/** 入口要不要顯示：案件在退租中，而且退租點交已確認或視為完成。這正是取消退租不再顯示的時候。 */
export function canReevaluateMoveOut(caseState: string, moveOutState: MoveOutRecordState | undefined): boolean {
  return caseState === 'move_out' && (moveOutState === 'confirmed' || moveOutState === 'deemed_completed');
}

export interface CaseMoveOutReevaluateProps {
  caseId: string;
  /** 案件進了結算中，或已經不在退租中：重新讀取點交紀錄與案件。 */
  onAdvanced: () => void | Promise<void>;
}

export default function CaseMoveOutReevaluate({ caseId, onAdvanced }: CaseMoveOutReevaluateProps) {
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  // 連點時狀態還沒更新，用 ref 擋住第二次送出
  const sending = useRef(false);

  const onSend = async () => {
    if (sending.current) return;
    sending.current = true;
    setBusy(true);
    const result = await reevaluateMoveOut(caseId);
    sending.current = false;
    setBusy(false);
    if (!result.ok) {
      setFailure(result.message);
      // 案件已不在退租中（別人先推進了，動作表回 404）：重新讀取，讓這一區消失
      if (result.status === 404 || result.code === 'not_in_move_out') await onAdvanced();
      return;
    }
    setFailure(null);
    await onAdvanced();
  };

  return (
    <section aria-label={MOVE_OUT_TEXT.reevaluateTitle}>
      <h2 className="flex min-h-9 items-center text-sm font-medium">{MOVE_OUT_TEXT.reevaluateTitle}</h2>
      <div className="flex flex-col gap-3 border-t py-3 text-sm">
        {failure && (
          <Alert variant="destructive" role="alert">
            <AlertDescription className="break-words">{failure}</AlertDescription>
          </Alert>
        )}
        <p className="break-words text-muted-foreground">{MOVE_OUT_TEXT.reevaluateHint}</p>
        <div>
          <Button size="sm" variant="outline" disabled={busy} aria-busy={busy} onClick={() => void onSend()}>
            {busy ? MOVE_OUT_TEXT.reevaluateBusy : MOVE_OUT_TEXT.reevaluateButton}
          </Button>
        </div>
      </div>
    </section>
  );
}
