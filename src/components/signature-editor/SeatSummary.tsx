import type { PdfPageMap } from '@/lib/pdf-layout';
import { countFieldsBySeat, seatViewsMissingStatusAnnex, type SeatView } from '@/lib/signature-routing';
import type { SignatureField } from '@/lib/types';
import { cn } from '@/lib/utils';

/** 每個席位的簽名框數與是否完成，區塊上方的清單用。 */
export default function SeatSummary({ seats, fields, pages }: { seats: readonly SeatView[]; fields: readonly SignatureField[]; pages: PdfPageMap | null }) {
  const counts = countFieldsBySeat(fields, seats);
  const annexMissing = pages ? seatViewsMissingStatusAnnex(seats, fields, pages.statusAnnexPage) : [];
  return (
    <ul className="border-y text-sm" aria-label="每位簽署人的簽名框">
      {/* 列間的線用每一列自己的上邊框：divide-y 的選擇器權重是 0，被 reui.css 的邊框重設蓋掉，畫不出來 */}
      {counts.map(({ seat, count }) => (
        <li key={seat.ruleId} className="flex min-h-11 flex-wrap items-center gap-x-3 gap-y-0.5 border-t px-1 py-2 first:border-t-0">
          <span className="w-[11em] shrink-0 text-muted-foreground">{seat.areaLabel}</span>
          <span className={cn('min-w-0 flex-1', count === 0 && 'text-destructive')}>{count === 0 ? '還沒有簽名框' : `${count} 個簽名框`}</span>
          {annexMissing.some((s) => s.ruleId === seat.ruleId) && <span className="text-xs text-destructive">現況確認附件頁還沒有</span>}
        </li>
      ))}
    </ul>
  );
}
