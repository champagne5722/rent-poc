import { NAV_LABEL, backTo } from '@/lib/nav/labels';
import { Flex } from 'antd';
import EmptyState from '@/components/page/EmptyState';
import PageHeader from '@/components/page/PageHeader';
import { REGISTRATIONS_TAB_HREF } from '@/lib/properties/registration-display';

// 目前的身分不能看登錄申請時的畫面（例如承租人或平台營運者）。頁首照舊，空狀態說明下一步。
export default function ForbiddenRegistration() {
  return (
    <Flex vertical gap="large">
      <PageHeader title="登錄申請" back={{ href: REGISTRATIONS_TAB_HREF, label: backTo(NAV_LABEL.properties) }} />
      <EmptyState description="目前的身分沒有查看登錄申請的權限。請從右上角切換身分。" />
    </Flex>
  );
}
