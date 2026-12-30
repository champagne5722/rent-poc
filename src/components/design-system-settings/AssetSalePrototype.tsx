'use client';

import { useAssetPrototype } from '@/components/asset-prototype/use-asset-prototype';
import PrototypeTemplate from '@/components/reui/templates/PrototypeTemplate';
import { ACCOUNT } from '@/lib/design-system/demo-account';
import type { AssetParams } from '@/lib/design-system/prototype-asset/pages';
import { FORBIDDEN_NOTICE } from '@/lib/design-system/view';

/** 賣掉這棟的原型（#1709）。只選版型並傳資料，內容由 components/asset-prototype 提供。 */
export default function AssetSalePrototype({ params, forbidden }: { params: AssetParams; forbidden: boolean }) {
  const prototype = useAssetPrototype('sale', params);
  return <PrototypeTemplate {...prototype} account={ACCOUNT} notice={forbidden ? FORBIDDEN_NOTICE : undefined} />;
}
