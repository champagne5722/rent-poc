'use client';

import PrototypeTemplate from '@/components/reui/templates/PrototypeTemplate';
import { ACCOUNT } from '@/lib/design-system/demo-account';
import { ownerViewPrototype, type OwnerViewParams } from '@/lib/design-system/prototype-owner-view';
import { FORBIDDEN_NOTICE } from '@/lib/design-system/view';

// 屋主看包租案件的原型（#1379）：假資料，不讀資料庫。只選版型並傳資料（G5）。params 是已經解析好的一種組合。
export default function OwnerViewPrototype({ params, forbidden = false }: { params: OwnerViewParams; forbidden?: boolean }) {
  return <PrototypeTemplate {...ownerViewPrototype(params)} account={ACCOUNT} notice={forbidden ? FORBIDDEN_NOTICE : undefined} />;
}
