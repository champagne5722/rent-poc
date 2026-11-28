import { Alert, Descriptions } from 'antd';
import { earlierLiveSummary, openReasonText } from '@/lib/ownership/conflict-view';
import { formatTaipeiDateTime } from '@/lib/ownership/format';
import type { OwnershipConflictView } from '@/lib/types';

// 個案的概要（MIL-225 畫面段二）：為什麼開個案，與先前一方還有幾個有效的登錄。
// 開個案的原因是六個值之一，各對到一句說明。舊個案沒有記原因，顯示「未記錄」。

type Props = Pick<OwnershipConflictView, 'openReason' | 'earlierLiveCount' | 'unlinkedLiveCount' | 'createdAt'>;

export default function ConflictOverview({ openReason, earlierLiveCount, unlinkedLiveCount, createdAt }: Props) {
  return (
    <Alert
      type="warning"
      showIcon
      title="兩方都通過核對，需要你決定"
      description={
        <Descriptions
          size="small"
          column={1}
          items={[
            { key: 'reason', label: '開個案的原因', children: openReasonText(openReason) },
            { key: 'live', label: '先前一方的登錄', children: earlierLiveSummary({ earlierLiveCount, unlinkedLiveCount }) },
            { key: 'created', label: '開個案的時間', children: formatTaipeiDateTime(createdAt) },
          ]}
        />
      }
    />
  );
}
