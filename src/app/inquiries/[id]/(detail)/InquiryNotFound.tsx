import { Flex } from 'antd';
import EmptyState from '@/components/page/EmptyState';
import PageHeader from '@/components/page/PageHeader';
import { INQUIRY_TEXT } from '@/lib/inquiries/display';
import { backTo, NAV_LABEL } from '@/lib/nav/labels';

// 找不到詢問時的畫面。不存在、別的組織的、ID 格式不合，都是同一個畫面。
export default function InquiryNotFound() {
  return (
    <Flex vertical gap="large">
      <PageHeader title={INQUIRY_TEXT.notFoundTitle} back={{ href: '/inquiries', label: backTo(NAV_LABEL.inquiries) }} />
      <EmptyState description={INQUIRY_TEXT.notFoundDescription} />
    </Flex>
  );
}
