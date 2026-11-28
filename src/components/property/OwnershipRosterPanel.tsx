import { Card, Descriptions, Typography } from 'antd';
import RegistrationFacts from '@/components/ownership/RegistrationFacts';
import RosterTable from '@/components/ownership/RosterTable';
import { OWNERSHIP_ROSTER_NOTICE } from '@/lib/ownership/messages';
import { OWNERSHIP_TYPE_LABELS } from '@/lib/ownership/roster';
import type { PropertyOwnershipRoster } from '@/lib/types';

// 物件頁的所有權部區塊（MIL-223 畫面段）。只有物件已成立而且自己的節點已核對時才有資料，否則上層傳 null，這裡不畫。
// 單獨所有只顯示「單獨所有」，不列表。共有顯示類型、共有人數與每一列的遮罩姓名、應有部分，自己的那一列用文字標示。
// 不顯示其他共有人有沒有加入平台。
// 登記日期、原因發生日期、登記原因（MIL-237 畫面段）：只顯示回應有值的項目。自己那一列沒有值時三項寫「未記錄」。
// 別人的列回應是 null，不顯示欄位，也不寫「未記錄」。固定提示在每個區塊顯示一次。

function Notice() {
  return (
    <Typography.Paragraph type="secondary" className="type-caption">
      {OWNERSHIP_ROSTER_NOTICE}
    </Typography.Paragraph>
  );
}

export default function OwnershipRosterPanel({ roster }: { roster: PropertyOwnershipRoster | null }) {
  if (roster === null) return null;

  if (roster.ownership_type === 'sole') {
    const mine = roster.recorded ? roster.rows.find((r) => r.is_mine) : undefined;
    return (
      <Card size="small" title="所有權部">
        <Typography.Text strong>{OWNERSHIP_TYPE_LABELS.sole}</Typography.Text>
        {!roster.recorded && (
          <Typography.Paragraph type="secondary">這個物件核對時沒有記錄謄本的所有權部，系統視為單獨所有。下次核對時會補記。</Typography.Paragraph>
        )}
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
      </Card>
    );
  }

  return (
    <Card size="small" title="所有權部">
      <Descriptions
        size="small"
        column={1}
        items={[
          { key: 'type', label: '共有的類型', children: OWNERSHIP_TYPE_LABELS[roster.ownership_type] },
          { key: 'count', label: '共有人數', children: `${roster.row_count} 人` },
          ...(roster.printed_on ? [{ key: 'printed', label: '謄本列印日期', children: roster.printed_on }] : []),
        ]}
      />
      <RosterTable
        caption="謄本的所有權部各列"
        markerHeading="標示"
        registration
        rows={roster.rows.map((r) => ({ ...r, marker: r.is_mine ? '你的這一列' : undefined, showUnrecorded: r.is_mine }))}
      />
      <Notice />
    </Card>
  );
}
