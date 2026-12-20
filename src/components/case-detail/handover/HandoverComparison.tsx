import { Badge } from '@/components/reui/ui/badge';
import { deltaText, meterReading } from '@/components/inspection/move-out-view';
import type { MoveOutComparison } from '@/lib/inspection-records/types';
import { COMPARISON_METER_LABELS, COMPARISON_ROW_LABELS, METER_SHORT_LABELS, MOVE_OUT_TEXT } from '@/lib/labels/inspection-labels';
import type { RowDiff } from '@/lib/tenancy-records/compare';

// 退租點交與入住點交的設備逐列對照（#1100，舊版 MIL-136 的新版畫面）。草稿與唯讀都顯示。
// 只描述差異：每列入住時與退租時的狀態，度數的入住、退租與差值。不寫誰該負責，不寫扣多少，也不評論差異是否合理。
// 基準是合約附件時沒有入住的狀態：只顯示退租時的狀態，度數寫「無入住度數可比」。

export interface HandoverComparisonProps {
  data: MoveOutComparison;
  /** 草稿時加一句說明：對照的是已儲存的內容。 */
  draft?: boolean;
}

const stateText = (value: string): string => (value === '' ? MOVE_OUT_TEXT.comparisonUnfilled : value);

function Line({ label, children }: { label: string; children: string }) {
  return (
    <p className="break-words">
      {label}：{children}
    </p>
  );
}

function ComparisonRow({ row, annex }: { row: RowDiff; annex: boolean }) {
  // 合約附件沒有入住的狀態，每列只顯示退租時的狀態，不標「有變動」
  if (annex) {
    const to = row.kind === 'changed' ? row.to : row.kind === 'missing' ? '' : row.condition;
    return (
      <>
        <p className="break-words font-medium">{row.name}</p>
        <Line label={MOVE_OUT_TEXT.comparisonMoveOut}>{stateText(to)}</Line>
      </>
    );
  }
  return (
    <>
      <p className="flex flex-wrap items-center gap-2 break-words font-medium">
        {row.name}
        <Badge variant={row.kind === 'unchanged' ? 'outline' : 'secondary'}>{COMPARISON_ROW_LABELS[row.kind]}</Badge>
      </p>
      {row.kind === 'unchanged' && <Line label={`${MOVE_OUT_TEXT.comparisonMoveIn}與${MOVE_OUT_TEXT.comparisonMoveOut}`}>{stateText(row.condition)}</Line>}
      {row.kind === 'changed' && (
        <>
          <Line label={MOVE_OUT_TEXT.comparisonMoveIn}>{stateText(row.from)}</Line>
          <Line label={MOVE_OUT_TEXT.comparisonMoveOut}>{stateText(row.to)}</Line>
        </>
      )}
      {row.kind === 'added' && (
        <>
          <p className="text-muted-foreground">{MOVE_OUT_TEXT.comparisonRowAdded}</p>
          <Line label={MOVE_OUT_TEXT.comparisonMoveOut}>{stateText(row.condition)}</Line>
        </>
      )}
      {row.kind === 'missing' && (
        <>
          <Line label={MOVE_OUT_TEXT.comparisonMoveIn}>{stateText(row.condition)}</Line>
          <p className="text-muted-foreground">{MOVE_OUT_TEXT.comparisonRowMissing}</p>
        </>
      )}
    </>
  );
}

export default function HandoverComparison({ data, draft = false }: HandoverComparisonProps) {
  const { comparison, baseline } = data;
  const annex = baseline === 'contract_annex';
  return (
    <section aria-label={MOVE_OUT_TEXT.comparisonTitle} className="flex flex-col gap-2">
      <h4 className="flex min-h-9 items-center text-sm font-medium">{MOVE_OUT_TEXT.comparisonTitle}</h4>
      {annex && <p className="break-words text-sm text-muted-foreground">{MOVE_OUT_TEXT.comparisonAnnexNote}</p>}
      {draft && <p className="break-words text-sm text-muted-foreground">{MOVE_OUT_TEXT.comparisonDraftNote}</p>}
      {comparison.rows.length === 0 ? (
        <p className="text-sm text-muted-foreground">{MOVE_OUT_TEXT.comparisonEmpty}</p>
      ) : (
        <>
          {!annex && <p className="text-sm text-muted-foreground">{MOVE_OUT_TEXT.comparisonCounts(comparison.counts)}</p>}
          <ul className="border-t">
            {comparison.rows.map((row) => (
              <li key={`${row.kind}-${row.rowNo}`} className="flex flex-col gap-0.5 border-b px-1 py-2 text-sm">
                <ComparisonRow row={row} annex={annex} />
              </li>
            ))}
          </ul>
        </>
      )}
      <h5 className="flex min-h-9 items-center text-sm font-medium">{MOVE_OUT_TEXT.comparisonMeters}</h5>
      <ul className="border-t">
        {comparison.meters.map((meter) => (
          <li key={meter.meter} className="flex flex-col gap-0.5 border-b px-1 py-2 text-sm">
            <p className="flex flex-wrap items-center gap-2 font-medium">
              {METER_SHORT_LABELS[meter.meter]}
              <Badge variant="outline">{COMPARISON_METER_LABELS[meter.status]}</Badge>
            </p>
            {!annex && <Line label={MOVE_OUT_TEXT.comparisonMoveIn}>{meterReading(meter.moveIn)}</Line>}
            <Line label={MOVE_OUT_TEXT.comparisonMoveOut}>{meterReading(meter.moveOut)}</Line>
            {meter.delta !== null && meter.status !== 'same' && <p className="text-muted-foreground">{`${MOVE_OUT_TEXT.comparisonDelta}：${deltaText(meter.delta)}`}</p>}
          </li>
        ))}
      </ul>
    </section>
  );
}
