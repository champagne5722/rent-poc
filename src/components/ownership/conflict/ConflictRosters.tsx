import { Card, Descriptions, Typography } from 'antd';
import { OWNERSHIP_ROSTER_NOTICE } from '@/lib/ownership/messages';
import { OWNERSHIP_TYPE_LABELS } from '@/lib/ownership/roster';
import { compareRosters, comparisonSummary, linkLabel, rowDiffText, type RowDiff } from '@/lib/ownership/conflict-view';
import type { OwnershipConflictRosterView, OwnershipRosterReview } from '@/lib/types';
import RosterTable, { type RosterTableRow } from '../RosterTable';
import styles from './Conflict.module.css';

// 既有的所有權部與後來一方的草稿並列（MIL-225 畫面段二）。
// 既有的每一列標示對應狀態：有活的對應、對應已失效、沒有對應。兩邊不同的列用文字標出，不只靠顏色。
// 兩份表格共用同一個區塊，固定提示 OWNERSHIP_ROSTER_NOTICE 只顯示一次。比較用位置逐列對照，與資料庫判定「內容相同」同一個做法。

const joinMarker = (parts: Array<string | null | undefined>): string => parts.filter((p): p is string => Boolean(p)).join('，');

function existingRows(roster: OwnershipConflictRosterView, diffs: readonly RowDiff[] | null): RosterTableRow[] {
  return roster.rows.map((r, i) => ({
    row_no: r.rowNo,
    registration_seq: r.registrationSeq,
    holder_masked: r.holderMasked,
    share_num: r.shareNum,
    share_den: r.shareDen,
    share_presumed: r.sharePresumed,
    marker: joinMarker([linkLabel(r.link), diffs ? rowDiffText(diffs[i] ?? 'same', '草稿') : null]),
  }));
}

function draftRows(roster: OwnershipRosterReview, diffs: readonly RowDiff[] | null): RosterTableRow[] {
  return roster.rows.map((r, i) => ({
    row_no: r.row_no,
    registration_seq: r.registration_seq,
    holder_masked: r.holder_masked,
    share_num: r.share_num,
    share_den: r.share_den,
    share_presumed: r.share_presumed,
    marker: joinMarker([r.is_applicant ? '申請人' : null, diffs ? rowDiffText(diffs[i] ?? 'same', '既有') : null]),
  }));
}

interface Props {
  existing: OwnershipConflictRosterView | null;
  draft: OwnershipRosterReview | null;
}

export default function ConflictRosters({ existing, draft }: Props) {
  const comparison = existing && draft ? compareRosters(existing, draft) : null;
  return (
    <Card size="small" title="所有權部比對">
      <div className={styles.body}>
        {comparison && <Typography.Paragraph className={styles.reasonText}>{comparisonSummary(comparison)}</Typography.Paragraph>}
        <div className={styles.rosters}>
          <div className={styles.rosterColumn}>
            <h3 className={styles.sectionTitle}>平台已記錄的所有權部</h3>
            {existing ? (
              <>
                <Descriptions
                  size="small"
                  column={1}
                  items={[
                    { key: 'printed', label: '謄本列印日期', children: existing.printedOn },
                    { key: 'type', label: '共有的類型', children: OWNERSHIP_TYPE_LABELS[existing.ownershipType] },
                  ]}
                />
                <RosterTable caption="平台已記錄的所有權部各列" markerHeading="對應狀態與差異" rows={existingRows(existing, comparison?.existing ?? null)} />
              </>
            ) : (
              <Typography.Paragraph type="secondary">平台沒有可顯示的既有所有權部。可能是還沒有記錄，或這個建號有多筆既有登錄。</Typography.Paragraph>
            )}
          </div>
          <div className={styles.rosterColumn}>
            <h3 className={styles.sectionTitle}>後來的一方的草稿</h3>
            {draft ? (
              <>
                <Descriptions
                  size="small"
                  column={1}
                  items={[
                    { key: 'printed', label: '謄本列印日期', children: draft.printed_on },
                    { key: 'type', label: '共有的類型', children: OWNERSHIP_TYPE_LABELS[draft.ownership_type] },
                  ]}
                />
                <RosterTable caption="後來的一方的草稿各列" markerHeading="申請人與差異" rows={draftRows(draft, comparison?.draft ?? null)} />
              </>
            ) : (
              <Typography.Paragraph type="secondary">這個個案沒有暫存的草稿。可能是早期開的個案。</Typography.Paragraph>
            )}
          </div>
        </div>
        <Typography.Paragraph type="secondary" className="type-caption">
          {OWNERSHIP_ROSTER_NOTICE}
        </Typography.Paragraph>
      </div>
    </Card>
  );
}
