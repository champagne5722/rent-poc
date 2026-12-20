import RegistrationFacts from '@/components/ownership/RegistrationFacts';
import RosterTable from '@/components/ownership/RosterTable';
import { OWNERSHIP_ROSTER_NOTICE } from '@/lib/ownership/messages';
import { OWNERSHIP_TYPE_LABELS } from '@/lib/ownership/roster';
import type { PropertyOwnershipRoster } from '@/lib/types';
import { Section } from './shared';

// 資產詳情的所有權部區塊（MIL-223 畫面段，#1123 第 3 項補回舊物件頁的 OwnershipRosterPanel）。
// 只有物件已成立而且自己的節點已核對時才有資料，否則上層傳 null，這裡不畫。
// 單獨所有只顯示「單獨所有」，不列表。共有顯示類型、共有人數與每一列的遮罩姓名、應有部分，自己的那一列用文字標示。
// 不顯示其他共有人有沒有加入平台。
// 登記日期、原因發生日期、登記原因（MIL-237 畫面段）：只顯示回應有值的項目。自己那一列沒有值時三項寫「未記錄」。
// 別人的列回應是 null，不顯示欄位，也不寫「未記錄」。固定提示在每個區塊顯示一次。

function Notice() {
  return <p className="mt-2 text-xs text-muted-foreground">{OWNERSHIP_ROSTER_NOTICE}</p>;
}

function Line({ label, children }: { label: string; children: string }) {
  return (
    <li className="flex min-h-9 items-baseline gap-3 border-b px-1 py-1.5 text-sm">
      <span className="w-[7em] shrink-0 text-muted-foreground">{label}</span>
      <span className="min-w-0 break-words">{children}</span>
    </li>
  );
}

export default function OwnershipRosterSection({ roster }: { roster: PropertyOwnershipRoster | null }) {
  if (roster === null) return null;

  if (roster.ownership_type === 'sole') {
    const mine = roster.recorded ? roster.rows.find((r) => r.is_mine) : undefined;
    return (
      <Section title="所有權部">
        <div className="border-t pt-3 text-sm">
          <p className="font-medium">{OWNERSHIP_TYPE_LABELS.sole}</p>
          {!roster.recorded && <p className="mt-1 text-muted-foreground">這個物件核對時沒有記錄謄本的所有權部，系統視為單獨所有。下次核對時會補記。</p>}
          {mine && (
            <RegistrationFacts
              registeredOn={mine.registered_on}
              causeOccurredOn={mine.cause_occurred_on}
              reason={mine.registration_reason}
              reasonOther={mine.registration_reason_other}
              showUnrecorded
            />
          )}
          <Notice />
        </div>
      </Section>
    );
  }

  return (
    <Section title="所有權部">
      <ul className="border-t">
        <Line label="共有的類型">{OWNERSHIP_TYPE_LABELS[roster.ownership_type]}</Line>
        <Line label="共有人數">{`${roster.row_count} 人`}</Line>
        {roster.printed_on && <Line label="謄本列印日期">{roster.printed_on}</Line>}
      </ul>
      <div className="mt-3">
        <RosterTable
          caption="謄本的所有權部各列"
          markerHeading="標示"
          registration
          rows={roster.rows.map((r) => ({ ...r, marker: r.is_mine ? '你的這一列' : undefined, showUnrecorded: r.is_mine }))}
        />
      </div>
      <Notice />
    </Section>
  );
}
