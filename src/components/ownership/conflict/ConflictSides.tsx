import { Card, Descriptions, Typography } from 'antd';
import { formatTaipeiDate, formatTaipeiDateTime } from '@/lib/ownership/format';
import type { OwnershipConflictSide } from '@/lib/types';
import styles from './Conflict.module.css';

// 個案的雙方並列（MIL-225 畫面段二）。先前的一方與後來的一方各一欄，窄於 768px 時上下排。
// 每一欄：組織名稱、遮罩的登記名義人、核對時間或送件時間、謄本取得時間、謄本檔的連結。
// 連結沿用現有的讀檔方式：後來的一方走項目的 file route，先前的一方走 conflict/file route，每次開啟都寫稽核事件。
// 這個畫面只給平台營運者，不顯示任何組織的 ID。

export interface LaterSubmissionFacts {
  submittedAt: string;
  acquiredAt: string;
  fileName: string;
  fileUrl: string | null;
}

interface SideProps {
  title: string;
  side: OwnershipConflictSide;
  timeLabel: string;
  time: string | null;
  acquiredAt: string | null;
  fileName: string | null;
  fileUrl: string | null;
}

function Side({ title, side, timeLabel, time, acquiredAt, fileName, fileUrl }: SideProps) {
  return (
    <Card size="small" title={title}>
      <Descriptions
        size="small"
        column={1}
        items={[
          { key: 'org', label: '組織', children: side.orgName ?? '—' },
          { key: 'holder', label: '登記名義人（已遮罩）', children: side.holderMasked ?? '—' },
          { key: 'time', label: timeLabel, children: formatTaipeiDateTime(time) },
          { key: 'acquired', label: '謄本取得時間', children: formatTaipeiDate(acquiredAt) },
          {
            key: 'file',
            label: '謄本原檔',
            children: fileUrl ? (
              <a href={fileUrl} target="_blank" rel="noreferrer">
                開啟{fileName ? ` ${fileName}` : '謄本原檔'}
              </a>
            ) : (
              '沒有謄本檔'
            ),
          },
        ]}
      />
    </Card>
  );
}

interface Props {
  itemId: string;
  earlier: OwnershipConflictSide;
  later: OwnershipConflictSide;
  laterSubmission: LaterSubmissionFacts | null;
}

export default function ConflictSides({ itemId, earlier, later, laterSubmission }: Props) {
  return (
    <section aria-label="個案的雙方" className={styles.body}>
      <div className={styles.sides}>
        <Side
          title="先前的一方"
          side={earlier}
          timeLabel="通過核對時間"
          time={earlier.verifiedAt}
          acquiredAt={earlier.acquiredAt}
          fileName={null}
          fileUrl={earlier.submissionId ? `/api/desk/ownership/${encodeURIComponent(itemId)}/conflict/file` : null}
        />
        <Side
          title="後來的一方"
          side={later}
          timeLabel="送件時間"
          time={laterSubmission?.submittedAt ?? null}
          acquiredAt={laterSubmission?.acquiredAt ?? null}
          fileName={laterSubmission?.fileName ?? null}
          fileUrl={laterSubmission?.fileUrl ?? null}
        />
      </div>
      <Typography.Text type="secondary" className="type-caption">
        每次開啟原檔都會在該組織留下稽核紀錄。
      </Typography.Text>
    </section>
  );
}
