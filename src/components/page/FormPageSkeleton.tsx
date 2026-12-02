'use client';

import { Card, Flex, Skeleton } from 'antd';

// 表單頁的骨架畫面（#273）：頁首加一張卡片，版面與表單頁（PageHeader 加 Card）對齊。
// 放進 Next.js 的 loading.tsx，資料載入時顯示，取代整頁轉圈。

export default function FormPageSkeleton() {
  return (
    <Flex vertical gap="large" aria-busy="true" aria-label="載入中">
      <Skeleton.Input active />
      <Card size="small">
        <Skeleton active paragraph={{ rows: 8 }} />
      </Card>
    </Flex>
  );
}
