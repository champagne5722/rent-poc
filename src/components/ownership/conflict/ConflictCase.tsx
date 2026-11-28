import { Card, Flex } from 'antd';
import type { OwnershipConflictView, OwnershipRosterReview } from '@/lib/types';
import ConflictContactForm from './ConflictContactForm';
import ConflictContactList from './ConflictContactList';
import ConflictDecided from './ConflictDecided';
import ConflictDecision from './ConflictDecision';
import ConflictOverview from './ConflictOverview';
import ConflictRosters from './ConflictRosters';
import ConflictSides, { type LaterSubmissionFacts } from './ConflictSides';

// 審核台的矛盾個案區塊（MIL-225 畫面段二）。項目有個案時，顯示這一塊，取代一般的判定表單。
// 這個畫面只給平台營運者：資料來自 GET /api/desk/ownership/[id]/conflict，屋主與業者的頁面不會載入這個元件。
// 個案還開著：概要、雙方並列、所有權部比對、聯絡紀錄與新增表單、三種決定。
// 個案已決定：唯讀顯示決定與聯絡紀錄，雙方並列保留。所有權部由項目頁既有的區塊顯示，這裡不重複，固定提示才只出現一次。

export interface ConflictCaseProps {
  itemId: string;
  conflict: OwnershipConflictView;
  laterSubmission: LaterSubmissionFacts | null;
  /** 後來的一方的草稿（項目詳情的 roster，status 是 draft）。沒有時所有權部比對只顯示既有的一份。 */
  draft: OwnershipRosterReview | null;
}

export default function ConflictCase({ itemId, conflict, laterSubmission, draft }: ConflictCaseProps) {
  const open = conflict.status === 'open';
  return (
    <Flex vertical gap="large" aria-label="矛盾個案">
      {open ? (
        <ConflictOverview
          openReason={conflict.openReason}
          earlierLiveCount={conflict.earlierLiveCount}
          unlinkedLiveCount={conflict.unlinkedLiveCount}
          createdAt={conflict.createdAt}
        />
      ) : (
        <ConflictDecided
          decision={conflict.decision}
          decisionBasis={conflict.decisionBasis}
          decisionReason={conflict.decisionReason}
          decidedBy={conflict.decidedBy}
          decidedAt={conflict.decidedAt}
          affectedCaseCount={conflict.affectedCaseCount}
        />
      )}
      <ConflictSides itemId={itemId} earlier={conflict.earlier} later={conflict.later} laterSubmission={laterSubmission} />
      {open && <ConflictRosters existing={conflict.existingRoster} draft={draft} />}
      <Card size="small" title="聯絡紀錄">
        <Flex vertical gap="large">
          <ConflictContactList contacts={conflict.contacts} />
          {open && <ConflictContactForm itemId={itemId} />}
        </Flex>
      </Card>
      {open && (
        <Card size="small" title="決定">
          <ConflictDecision itemId={itemId} />
        </Card>
      )}
    </Flex>
  );
}
