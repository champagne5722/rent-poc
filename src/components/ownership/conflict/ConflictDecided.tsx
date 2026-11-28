import { Card, Descriptions } from 'antd';
import { CONFLICT_BASIS_LABELS, CONFLICT_DECISION_LABELS, recordedByText } from '@/lib/ownership/conflict-view';
import { formatTaipeiDateTime } from '@/lib/ownership/format';
import type { OwnershipConflictView } from '@/lib/types';
import styles from './Conflict.module.css';

// 已決定的個案（MIL-225 畫面段二）：唯讀顯示決定、理由、決定的人與時間、影響的案件數。
// 影響的案件數只有後來的成立有意義：先前一方進行中的案件數。其他決定不顯示這一列。

type Props = Pick<OwnershipConflictView, 'decision' | 'decisionBasis' | 'decisionReason' | 'decidedBy' | 'decidedAt' | 'affectedCaseCount'>;

export default function ConflictDecided({ decision, decisionBasis, decisionReason, decidedBy, decidedAt, affectedCaseCount }: Props) {
  return (
    <Card size="small" title="個案的決定">
      <Descriptions
        size="small"
        column={1}
        items={[
          { key: 'decision', label: '決定', children: decision ? CONFLICT_DECISION_LABELS[decision] : '—' },
          ...(decisionBasis ? [{ key: 'basis', label: '不符的項目', children: CONFLICT_BASIS_LABELS[decisionBasis] }] : []),
          { key: 'reason', label: '決定的理由', children: <p className={styles.reasonText}>{decisionReason ?? '—'}</p> },
          { key: 'by', label: '決定的人', children: recordedByText(decidedBy) },
          { key: 'at', label: '決定的時間', children: formatTaipeiDateTime(decidedAt) },
          ...(decision === 'later_prevails'
            ? [{ key: 'cases', label: '影響的案件數', children: affectedCaseCount === null ? '—' : `${affectedCaseCount} 個進行中的案件` }]
            : []),
        ]}
      />
    </Card>
  );
}
