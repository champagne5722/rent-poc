'use client';

import { NAV_LABEL } from '@/lib/nav/labels';
import InfoTemplate from '@/components/reui/templates/InfoTemplate';

// 共有人同意書核對載入失敗時的畫面（MIL-227）。資訊頁版型（#1131）只顯示原因，頁首的動作是「重新載入」；仍然失敗時從麵包屑回審核台。
export default function CoOwnerConsentReviewError({ unstable_retry }: { error: Error & { digest?: string }; unstable_retry: () => void }) {
  return (
    <InfoTemplate
      list={{ label: NAV_LABEL.desk, href: '/desk' }}
      title="共有人同意書核對"
      sections={[]}
      aside={{}}
      notice="審核項目載入失敗。請按「重新載入」，仍然失敗時請回審核台，稍後再開啟這個項目。"
      action={{ label: '重新載入', onClick: () => unstable_retry() }}
    />
  );
}
