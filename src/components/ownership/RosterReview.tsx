import { Card, Descriptions, Typography } from 'antd';
import { OWNERSHIP_ROSTER_NOTICE } from '@/lib/ownership/messages';
import { OWNERSHIP_TYPE_LABELS } from '@/lib/ownership/roster';
import type { OwnershipRosterReview } from '@/lib/types';
import RosterTable from './RosterTable';

// 審核台的所有權部唯讀顯示（MIL-223 畫面段）。
// 已判定的項目顯示判定時記下的所有權部。被個案擋住（held）的項目顯示暫存的草稿，草稿還沒套用到物件。
// 每一列顯示登記日期、原因發生日期、登記原因，沒有值時寫「未記錄」（MIL-237 畫面段）。固定提示只顯示一次。

export default function RosterReview({ roster }: { roster: OwnershipRosterReview }) {
  const draft = roster.status === 'draft';
  return (
    <Card size="small" title={draft ? '謄本的所有權部（暫存草稿）' : '謄本的所有權部'}>
      {draft && <Typography.Paragraph type="secondary">這份所有權部是判定時暫存的草稿，還沒套用到物件。個案處理完成後才會落地。</Typography.Paragraph>}
      <Descriptions
        size="small"
        column={1}
        items={[
          { key: 'printed', label: '謄本列印日期', children: roster.printed_on },
          { key: 'type', label: '共有的類型', children: OWNERSHIP_TYPE_LABELS[roster.ownership_type] },
          { key: 'count', label: '列數', children: `${roster.rows.length} 列` },
        ]}
      />
      <RosterTable
        caption="謄本的所有權部各列"
        markerHeading="申請人"
        registration
        rows={roster.rows.map((r) => ({ ...r, marker: r.is_applicant ? '申請人' : undefined, showUnrecorded: true }))}
      />
      <Typography.Paragraph type="secondary" className="type-caption">
        {OWNERSHIP_ROSTER_NOTICE}
      </Typography.Paragraph>
    </Card>
  );
}
