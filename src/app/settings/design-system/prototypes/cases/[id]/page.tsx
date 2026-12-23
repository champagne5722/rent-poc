import type { Metadata } from 'next';
import CasesPrototype from '@/components/design-system-settings/CasesPrototype';
import { openDesignSystem } from '@/lib/design-system/access';
import { NAV_LABEL, documentTitle } from '@/lib/nav/labels';

export const metadata: Metadata = { title: documentTitle(NAV_LABEL.designSystem) };

// 案件列表原型（#1222）的下一頁：案件詳情與新增案件還沒做，這裡是寫明「尚未製作」的暫用頁。
export default async function CasePagePrototypePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const access = await openDesignSystem(`/settings/design-system/prototypes/cases/${encodeURIComponent(id)}`);
  return <CasesPrototype forbidden={access === 'forbidden'} caseId={id} />;
}
