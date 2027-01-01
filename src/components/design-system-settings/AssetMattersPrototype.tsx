'use client';

import { useAssetPrototype } from '@/components/asset-prototype/use-asset-prototype';
import PrototypeTemplate from '@/components/reui/templates/PrototypeTemplate';
import { ACCOUNT } from '@/lib/design-system/demo-account';
import type { AssetParams } from '@/lib/design-system/prototype-asset/pages';
import { FORBIDDEN_NOTICE } from '@/lib/design-system/view';

/** 正在辦的事的原型（#1834）。只選版型並傳資料，內容由 components/asset-prototype 提供。 */
export default function AssetMattersPrototype({ params, forbidden }: { params: AssetParams; forbidden: boolean }) {
  const prototype = useAssetPrototype('matters', params);
  return <PrototypeTemplate {...prototype} account={ACCOUNT} notice={forbidden ? FORBIDDEN_NOTICE : undefined} />;
}
