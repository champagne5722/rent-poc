import { Flex } from 'antd';
import EmptyState from '@/components/page/EmptyState';
import PageHeader from '@/components/page/PageHeader';
import { PROXY_REQUEST_TEXT as T } from '@/lib/labels/proxy-request-labels';
import { PROXY_REQUEST_NOT_FOUND_MESSAGE } from '@/lib/proxy-requests/texts';

// 找不到代辦申請時的畫面（MIL-258 畫面段甲）。不存在、別的組織的、一般申請、ID 格式不合，都是同一個畫面。
export default function ProxyRequestNotFound() {
  return (
    <Flex vertical gap="large">
      <PageHeader title={PROXY_REQUEST_NOT_FOUND_MESSAGE} back={{ href: '/requests', label: T.backToList }} />
      <EmptyState description="這份代辦申請不存在，或目前的身分不能查看。請回到申請列表選擇申請。" />
    </Flex>
  );
}
