import type { Metadata } from 'next';
import SecondAdminPrototype from '@/components/design-system-settings/SecondAdminPrototype';
import { openDesignSystem } from '@/lib/design-system/access';
import { SECOND_ADMIN_HREF, secondAdminParams } from '@/lib/design-system/prototype-second-admin';
import { NAV_LABEL, documentTitle } from '@/lib/nav/labels';

export const metadata: Metadata = { title: documentTitle(NAV_LABEL.designSystem) };

// 只有一位管理員的提醒的原型（#1788）。?screen= 畫面（members、todo），?state= 組織的狀況，?data= 資料的狀況。
// 只有平台營運者身分能開啟；權限在伺服器端判斷。這個檔只選主元件並傳資料（G5）。
export default async function SecondAdminPrototypePage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const params = secondAdminParams(await searchParams);
  const access = await openDesignSystem(SECOND_ADMIN_HREF);
  return <SecondAdminPrototype params={params} forbidden={access === 'forbidden'} />;
}
