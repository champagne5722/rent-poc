import { NAV_LABEL } from '@/lib/nav/labels';
import InfoTemplate from '@/components/reui/templates/InfoTemplate';

// 找不到共有人同意書項目時的畫面。格式錯誤的 ID 與不存在的項目，是同一個畫面（MIL-227）。資訊頁版型（#1131），從麵包屑回審核台。
export default function CoOwnerConsentReviewNotFound() {
  return (
    <InfoTemplate
      list={{ label: NAV_LABEL.desk, href: '/desk' }}
      title="找不到審核項目"
      sections={[]}
      aside={{}}
      notice="這個審核項目不存在。請回審核台，從佇列選擇項目。"
    />
  );
}
