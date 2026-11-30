import { NAV_LABEL, backTo } from '@/lib/nav/labels';
import { Flex } from 'antd';
import EmptyState from '@/components/page/EmptyState';
import PageHeader from '@/components/page/PageHeader';
import { REGISTRATIONS_TAB_HREF } from '@/lib/properties/registration-display';

// 找不到登錄申請時的畫面。格式錯誤的 ID、別的組織的 ID、不存在的 ID 與沒有查看權限，都是同一個畫面（P0-02 AC1）。
export default function RegistrationNotFound() {
  return (
    <Flex vertical gap="large">
      <PageHeader title="找不到登錄申請" back={{ href: REGISTRATIONS_TAB_HREF, label: backTo(NAV_LABEL.properties) }} />
      <EmptyState description="這份登錄申請不存在，或目前的身分不能查看。請回到登錄申請列表選擇申請。" />
    </Flex>
  );
}
