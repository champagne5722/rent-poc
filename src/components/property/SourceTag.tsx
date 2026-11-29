'use client';

import { Tag } from 'antd';
import Link from 'next/link';
import { sourceHref, sourceTagText } from '@/lib/properties/source-display';
import type { PropertySource } from '@/lib/types';

// 來源標籤（MIL-210 畫面段）：物件列表的物件列與租賃單位列、物件詳情的頁首共用。
// 業者因為屋主的申請持有的物件，標籤寫申請的法定名稱，連到業者自己的申請詳情。不顯示屋主的名稱與組織名。
// 自己登錄的物件沒有來源，不畫標籤。

export default function SourceTag({ source }: { source: PropertySource | null }) {
  const text = sourceTagText(source);
  if (!source || !text) return null;
  return (
    <Link href={sourceHref(source)}>
      <Tag color="processing">{text}</Tag>
    </Link>
  );
}
