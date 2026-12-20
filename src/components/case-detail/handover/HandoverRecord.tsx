'use client';

import { useState, type ReactNode } from 'react';
import { CircleCheck, CircleDashed } from 'lucide-react';
import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/reui/ui/alert-dialog';
import { Button } from '@/components/reui/ui/button';
import { confirmOnSite } from '@/components/inspection/inspection-api';
import { meterReading } from '@/components/inspection/move-out-view';
import { formatTaipei } from '@/lib/case-display';
import { canRecordOnSite, completionNote, confirmationText, onSiteDialogText, tenantRows, type TenantConfirmRow } from '@/lib/case-detail/handover';
import type { CaseDetailMember } from '@/lib/case-detail/view';
import type { InspectionKind, InspectionView } from '@/lib/inspection-records/types';
import { INSPECTION_TEXT, METER_FIELD_LABELS } from '@/lib/labels/inspection-labels';
import { cn } from '@/lib/utils';

// 已送出或已確認的點交紀錄（#1040）：內容唯讀，每位承租人的確認狀態，與「記錄現場確認」（R6，API 見 #1035）。
// 現場確認不可撤銷，所以按下去先開確認視窗，寫明記錄的是哪一位。成功後把回應的紀錄換進畫面；案件因此進了結算中時重新讀取頁面。
// 確認的是承租人本人，這裡只記錄「承租人在現場確認了」；平台不代承租人確認，也沒有逾期視為確認。

export interface HandoverRecordProps {
  caseId: string;
  kind: InspectionKind;
  view: InspectionView;
  members: readonly CaseDetailMember[];
  canWrite: boolean;
  /** 退租點交確認之後要等點交證明（R11）。 */
  awaitsCertificate: boolean;
  onChanged: (view: InspectionView, caseAdvanced: boolean) => void;
  /** 放在確認狀態下面的點交證明區。 */
  children?: ReactNode;
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex min-h-9 items-start gap-3 border-b px-1 py-2 text-sm">
      <dt className="w-28 shrink-0 text-muted-foreground">{label}</dt>
      <dd className="min-w-0 flex-1 break-words">{children}</dd>
    </div>
  );
}

function OnSiteButton({ caseId, inspectionId, row, onDone }: { caseId: string; inspectionId: string; row: TenantConfirmRow; onDone: (view: InspectionView, caseAdvanced: boolean, name: string) => void }) {
  const text = onSiteDialogText(row.name);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    const result = await confirmOnSite(caseId, inspectionId, row.partyId);
    setBusy(false);
    if (!result.ok) {
      // 視窗維持開啟並顯示原因
      setError(result.message);
      return;
    }
    setOpen(false);
    onDone(result.data.view, result.data.caseAdvanced, row.name);
  };
  return (
    <>
      <Button size="sm" variant="outline" aria-label={`${text.ok}：${row.name}`} onClick={() => setOpen(true)}>
        {text.ok}
      </Button>
      <AlertDialog
        open={open}
        onOpenChange={(next) => {
          if (busy) return;
          setOpen(next);
          if (!next) setError(null);
        }}
      >
        <AlertDialogContent size="sm">
          <AlertDialogHeader>
            <AlertDialogTitle>{text.title}</AlertDialogTitle>
            <AlertDialogDescription className="break-words">{text.body}</AlertDialogDescription>
          </AlertDialogHeader>
          {error && (
            <p role="alert" className="break-words text-sm text-destructive">
              {error}
            </p>
          )}
          <AlertDialogFooter>
            <AlertDialogCancel disabled={busy}>{text.cancel}</AlertDialogCancel>
            <Button aria-busy={busy} disabled={busy} onClick={() => void run()}>
              {busy ? text.busy : text.ok}
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}

export default function HandoverRecord({ caseId, kind, view, members, canWrite, awaitsCertificate, onChanged, children }: HandoverRecordProps) {
  const { record } = view;
  const [notice, setNotice] = useState('');
  const rows = tenantRows(members, view.confirmations);
  const note = completionNote(kind, record.state, awaitsCertificate);
  const hasMoveOutCurrent = kind === 'move_out';
  return (
    <div className="flex flex-col gap-6">
      <dl className="border-t">
        <Fact label={INSPECTION_TEXT.inspectedOn}>{record.inspectedOn ?? '未填'}</Fact>
        {(['electricity', 'gas', 'water'] as const).map((key) => (
          <Fact key={key} label={METER_FIELD_LABELS[key]}>
            {meterReading(record.meters[key])}
          </Fact>
        ))}
        {record.note && <Fact label={INSPECTION_TEXT.note}>{record.note}</Fact>}
      </dl>

      {record.rows.length > 0 && (
        <section aria-label={INSPECTION_TEXT.rowsTitle}>
          <h4 className="flex min-h-9 items-center text-sm font-medium">{INSPECTION_TEXT.rowsTitle}</h4>
          <ul className="border-t">
            {record.rows.map((r) => (
              <li key={r.rowNo} className="flex min-h-11 items-start gap-3 border-b px-1 py-2 text-sm">
                <div className="min-w-0 flex-1">
                  <p className="break-words">
                    {r.name}
                    <span className="text-muted-foreground">，數量 {r.quantity}</span>
                  </p>
                  {hasMoveOutCurrent && (
                    <p className="break-words text-xs text-muted-foreground">{r.notInUnit ? INSPECTION_TEXT.rowNotInUnit : r.current ? `${INSPECTION_TEXT.rowCurrent}：${r.current.name}` : ''}</p>
                  )}
                  {r.note && <p className="break-words text-xs text-muted-foreground">{r.note}</p>}
                </div>
                <span className="shrink-0">{r.condition}</span>
              </li>
            ))}
          </ul>
        </section>
      )}

      <section aria-label={INSPECTION_TEXT.confirmationsTitle}>
        <h4 className="flex min-h-9 items-center text-sm font-medium">{INSPECTION_TEXT.confirmationsTitle}</h4>
        <ul className="border-t">
          {rows.map((row) => (
            <li key={row.partyId} className="flex min-h-11 flex-wrap items-center gap-x-3 gap-y-1 border-b px-1 py-2 text-sm">
              {row.confirmed ? <CircleCheck aria-hidden className="size-4 shrink-0 text-success" /> : <CircleDashed aria-hidden className="size-4 shrink-0 text-muted-foreground" />}
              <span className="min-w-0 flex-1 break-words">
                {row.name}
                <span className="text-muted-foreground">（{row.relationLabel}）</span>
              </span>
              {row.confirmed ? (
                <span className="shrink-0 text-xs text-muted-foreground">
                  {INSPECTION_TEXT.confirmationDone}，{confirmationText(row.confirmed)}，{formatTaipei(row.confirmed.at)}
                </span>
              ) : (
                <>
                  <span className={cn('shrink-0 text-xs', 'text-muted-foreground')}>{INSPECTION_TEXT.confirmationPending}</span>
                  {canRecordOnSite(view, canWrite, row) && (
                    <OnSiteButton
                      caseId={caseId}
                      inspectionId={record.id}
                      row={row}
                      onDone={(next, advanced, name) => {
                        setNotice(onSiteDialogText(name).done(name));
                        onChanged(next, advanced);
                      }}
                    />
                  )}
                </>
              )}
            </li>
          ))}
        </ul>
        {/* 即時區一直在畫面上，只換文字 */}
        <p role="status" className="mt-2 break-words text-sm text-muted-foreground empty:hidden">
          {notice}
        </p>
        {record.state === 'pending_lessee_confirmation' && <p className="mt-2 break-words text-sm text-muted-foreground">{INSPECTION_TEXT.waitingDetail}</p>}
        {note && <p className="mt-2 break-words text-sm">{note}</p>}
      </section>
      {children}
    </div>
  );
}
