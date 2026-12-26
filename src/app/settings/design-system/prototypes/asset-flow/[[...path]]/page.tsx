import type { Metadata } from 'next';
import AssetFlowPrototype from '@/components/design-system-settings/AssetFlowPrototype';
import { openDesignSystem } from '@/lib/design-system/access';
import { NAV_LABEL, documentTitle } from '@/lib/nav/labels';

export const metadata: Metadata = { title: documentTitle(NAV_LABEL.designSystem) };

// 資產流動的原型：列表、登錄資產、資產、安排資產、一件流動，都在這個網址底下。?state= 切換狀況。
// 只有平台營運者身分能開啟；權限在伺服器端判斷。這個檔只選主元件並傳資料（G5）。
export default async function AssetFlowPrototypePage({ params, searchParams }: { params: Promise<{ path?: string[] }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { path = [] } = await params;
  const { state } = await searchParams;
  const access = await openDesignSystem(['/settings/design-system/prototypes/asset-flow', ...path.map(encodeURIComponent)].join('/'));
  return <AssetFlowPrototype forbidden={access === 'forbidden'} path={path} state={typeof state === 'string' ? state : undefined} />;
}
