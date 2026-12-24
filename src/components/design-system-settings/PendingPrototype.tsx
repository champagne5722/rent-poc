'use client';

import PrototypeTemplate from '@/components/reui/templates/PrototypeTemplate';
import { ACCOUNT } from '@/lib/design-system/demo-account';
import { pendingPrototype } from '@/lib/design-system/prototype-pending';
import { FORBIDDEN_NOTICE } from '@/lib/design-system/view';

// 原型裡連到、但還沒做原型的頁（#1354）：寫明尚未製作，給一條回去的路。只選版型並傳資料（G5）。
export default function PendingPrototype({ forbidden = false, path }: { forbidden?: boolean; path: readonly string[] }) {
  return <PrototypeTemplate {...pendingPrototype(path)} account={ACCOUNT} notice={forbidden ? FORBIDDEN_NOTICE : undefined} />;
}
