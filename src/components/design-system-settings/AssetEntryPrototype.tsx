'use client';

import { useAssetPrototype } from '@/components/asset-prototype/use-asset-prototype';
import PrototypeTemplate from '@/components/reui/templates/PrototypeTemplate';
import { ACCOUNT } from '@/lib/design-system/demo-account';
import type { AssetParams } from '@/lib/design-system/prototype-asset/pages';
import { FORBIDDEN_NOTICE } from '@/lib/design-system/view';

/** 記一筆的原型（#1834）。只選版型並傳資料，內容由 components/asset-prototype 提供。換起點或狀況時整張表單重新開始。 */
export default function AssetEntryPrototype({ params, forbidden }: { params: AssetParams; forbidden: boolean }) {
  const prototype = useAssetPrototype('entry', params);
  return <PrototypeTemplate key={[params.start, params.later, params.state, params.fix].join('|')} {...prototype} account={ACCOUNT} notice={forbidden ? FORBIDDEN_NOTICE : undefined} />;
}
