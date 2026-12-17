'use client';

import { Card, Descriptions, Flex, Typography } from 'antd';
import { PARTIES_SECTION_TITLE, PRINCIPAL_UNAVAILABLE_TEXT } from '@/lib/mandate-requests/practice-detail';
import type { PracticeRequestPrincipal } from '@/lib/types';

// 委託人與管理人員（MIL-210 畫面段）。業者的申請詳情，申請已接受或已完成時顯示。
// 委託人（姓名、email）只給 admin 與 staff：viewer 不載入，這裡不畫。讀不到時（屋主還沒同意資料告知、申請已失效）寫原因，
// 而且擬約停用（見 DraftContractEntry）。管理人員是接受時指派的人，姓名與證號是業者自己組織的資料，各角色都看得到。
// 不顯示其他共有人的名單與人數，也不顯示屋主有沒有打開連結。

export interface RequestPartiesSectionProps {
  principal: PracticeRequestPrincipal;
  /** 管理人員，或委託租賃申請的經紀人。 */
  managerTerm?: string;
  managerName: string | null;
  managerCertificateNo: string | null;
}

export default function RequestPartiesSection({ principal, managerTerm = '管理人員', managerName, managerCertificateNo }: RequestPartiesSectionProps) {
  const items = [
    ...(principal.access === 'granted'
      ? [
          { key: 'principal', label: '委託人', children: principal.display_name },
          { key: 'email', label: 'email', children: principal.email },
        ]
      : []),
    ...(principal.access === 'unavailable' ? [{ key: 'principal', label: '委託人', children: PRINCIPAL_UNAVAILABLE_TEXT }] : []),
    { key: 'manager', label: managerTerm, children: managerName ?? '—' },
    { key: 'certificate', label: '證號', children: managerCertificateNo ?? '—' },
  ];
  return (
    <Card size="small" title={PARTIES_SECTION_TITLE}>
      <Flex vertical gap="middle">
        <Descriptions size="small" column={1} items={items} />
        {principal.access === 'hidden' && <Typography.Text type="secondary">你的身分只能查看，不顯示委託人的姓名與 email。</Typography.Text>}
      </Flex>
    </Card>
  );
}
