import type { Metadata } from 'next';
import PropertiesPrototype from '@/components/design-system-settings/PropertiesPrototype';
import { openDesignSystem } from '@/lib/design-system/access';
import { NAV_LABEL, documentTitle } from '@/lib/nav/labels';

export const metadata: Metadata = { title: documentTitle(NAV_LABEL.designSystem) };

// 登錄物件的原型（#1354），對應正式頁 /properties/new。?state=invalid、submitting、failed、forbidden 切換狀況。
// 只有平台營運者身分能開啟；權限在伺服器端判斷。這個檔只選主元件並傳資料（G5）。
export default async function PropertyNewPrototypePage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { state } = await searchParams;
  const access = await openDesignSystem('/settings/design-system/prototypes/properties/new');
  return <PropertiesPrototype forbidden={access === 'forbidden'} state={state} />;
}
