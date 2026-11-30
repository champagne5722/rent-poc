'use client';

import { NAV_LABEL, backTo } from '@/lib/nav/labels';
import { Button, Flex } from 'antd';
import EmptyState from '@/components/page/EmptyState';
import PageHeader from '@/components/page/PageHeader';

// 共有人同意書核對載入失敗時的畫面（MIL-227）。說明下一步：重新載入，仍然失敗時回審核台。
export default function CoOwnerConsentReviewError({ unstable_retry }: { error: Error & { digest?: string }; unstable_retry: () => void }) {
  return (
    <Flex vertical gap="large">
      <PageHeader title="共有人同意書核對" back={{ href: '/desk', label: backTo(NAV_LABEL.desk) }} />
      <EmptyState
        description="審核項目載入失敗。請按「重新載入」，仍然失敗時請回審核台，稍後再開啟這個項目。"
        action={<Button onClick={() => unstable_retry()}>重新載入</Button>}
      />
    </Flex>
  );
}
