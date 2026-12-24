import type { Metadata } from 'next';
import CasesPrototype from '@/components/design-system-settings/CasesPrototype';
import { openDesignSystem } from '@/lib/design-system/access';
import { NAV_LABEL, documentTitle } from '@/lib/nav/labels';

export const metadata: Metadata = { title: documentTitle(NAV_LABEL.designSystem) };

// 案件列表的原型（#1222）。?state=empty、long、loading、error 切換狀況；?viewer=owner 是自租的屋主看到的列表（#1468）。
// 只有平台營運者身分能開啟；權限在伺服器端判斷。這個檔只選主元件並傳資料（G5）。
export default async function CasesPrototypePage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { state, viewer } = await searchParams;
  const access = await openDesignSystem('/settings/design-system/prototypes/cases');
  return <CasesPrototype forbidden={access === 'forbidden'} state={state} viewer={viewer} />;
}
