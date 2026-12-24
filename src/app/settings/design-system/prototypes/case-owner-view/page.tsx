import type { Metadata } from 'next';
import OwnerViewPrototype from '@/components/design-system-settings/OwnerViewPrototype';
import { openDesignSystem } from '@/lib/design-system/access';
import { OWNER_VIEW_HREF, ownerViewParams } from '@/lib/design-system/prototype-owner-view';
import { NAV_LABEL, documentTitle } from '@/lib/nav/labels';

export const metadata: Metadata = { title: documentTitle(NAV_LABEL.designSystem) };

// 屋主看包租案件的原型（#1379）。?who= 誰在看（host、owner），?way= 屋主看到的做法（1、2），?phase= 案件走到哪（before、after），?state= 狀況。
// 只有平台營運者身分能開啟；權限在伺服器端判斷。這個檔只選主元件並傳資料（G5）。
export default async function CaseOwnerViewPrototypePage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const params = ownerViewParams(await searchParams);
  const access = await openDesignSystem(OWNER_VIEW_HREF);
  return <OwnerViewPrototype params={params} forbidden={access === 'forbidden'} />;
}
