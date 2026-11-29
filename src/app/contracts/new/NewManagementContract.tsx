'use client';

// 委託管理合約的入口說明（MIL-212 資料段一的最小修改）。
// 委託管理合約由受託的業者從已接受的申請建立（POST /api/contracts，`case_kind: 'management'` 加 `request_id`）。
// 屋主端不能建立，舊的建立方式（不帶案件種類）已關閉，所以這一頁不再呼叫 API，只說明並導回申請列表。
// 業者端的「擬約」入口與版面由畫面段處理。

import { Alert, Button, Card, Flex } from 'antd';
import { LeftOutlined } from '@ant-design/icons';
import Link from 'next/link';
import { WizardFrame } from '@/components/contract-wizard';
import { contractTypeDefinition } from '@/lib/contract-types';
import { STEP_PROPERTY } from '@/lib/contract-wizard';
import { PROPERTY_LIST_HREF } from '@/lib/property-case-entry';

export default function NewManagementContract() {
  const definition = contractTypeDefinition('management');

  return (
    <WizardFrame
      title="建立合約"
      current={STEP_PROPERTY}
      draft="none"
      prev={
        <Link href={PROPERTY_LIST_HREF}>
          <Button icon={<LeftOutlined />}>返回物件列表</Button>
        </Link>
      }
      next={
        <Link href="/requests">
          <Button type="primary">前往申請列表</Button>
        </Link>
      }
    >
      <Card size="small" title={definition.documentName}>
        <Flex vertical gap="middle">
          <Alert
            type="info"
            showIcon
            title="委託管理合約由受託的業者建立"
            description="屋主送出委託管理申請，業者接受後，由業者建立並擬定委託管理合約，再寄給屋主簽署。屋主不需要在這裡建立。"
          />
        </Flex>
      </Card>
    </WizardFrame>
  );
}
