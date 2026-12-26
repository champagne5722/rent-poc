'use client';

import { useEffect, useSyncExternalStore } from 'react';
import { useRouter } from 'next/navigation';
import PrototypeTemplate from '@/components/reui/templates/PrototypeTemplate';
import { ACCOUNT } from '@/lib/design-system/demo-account';
import { ASSET_FLOW_HREF, FIXTURE_WORLD, RESET_STATE, assetFlowPage, type Run } from '@/lib/design-system/prototype-asset-flow';
import type { World } from '@/lib/design-system/prototype-asset-flow-model';
import { FORBIDDEN_NOTICE } from '@/lib/design-system/view';

// 資產流動的原型：假資料放在記憶體裡，換頁還在，重新整理就回到一開始。不讀資料庫、不寫入資料。只選版型並傳資料（G5）。

let world: World = FIXTURE_WORLD;
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};
const run: Run = (update) => {
  world = update(world);
  listeners.forEach((listener) => listener());
};

export default function AssetFlowPrototype({ forbidden = false, path = [], state }: { forbidden?: boolean; path?: readonly string[]; state?: string }) {
  const router = useRouter();
  const current = useSyncExternalStore(subscribe, () => world, () => FIXTURE_WORLD);
  const reset = state === RESET_STATE;
  useEffect(() => {
    if (!reset) return;
    run(() => FIXTURE_WORLD);
    router.replace(ASSET_FLOW_HREF, { scroll: false });
  }, [reset, router]);
  return <PrototypeTemplate {...assetFlowPage(current, path, state, run)} account={ACCOUNT} notice={forbidden ? FORBIDDEN_NOTICE : undefined} />;
}
