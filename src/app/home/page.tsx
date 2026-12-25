import type { Metadata } from 'next';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import SimpleHome from '@/components/auth/SimpleHome';
import type { IdentityList } from '@/components/shell/shell-data';
import { SESSION_COOKIE } from '@/lib/auth/config';
import { listSessionIdentities } from '@/lib/auth/login-flow';
import { requestContext } from '@/lib/current-request-context';
import { Unauthenticated } from '@/lib/request-context';
import { documentTitle } from '@/lib/nav/labels';

export const metadata: Metadata = { title: documentTitle('首頁') };

// 登入後的簡單落點頁（#1520，ADR-0121 決議 3）：案件列表不支援的身分（平台營運者、沒有目前身分）的落點。
// 不靠舊框架：外框是登入頁同一張置中的官方卡片，內容只有目前的登入身分、切換身分與登出。
// 沒登入導向登入頁，登入後回到這裡。
export default async function HomePage() {
  try {
    await requestContext();
  } catch (error) {
    if (!(error instanceof Unauthenticated)) throw error;
    redirect(error.reason === 'no_identity' ? '/login?notice=no-identity' : '/login?next=%2Fhome');
  }
  const list = await listSessionIdentities((await cookies()).get(SESSION_COOKIE)?.value, new Date());
  const item = (o: { kind: 'owner' | 'practice' | 'party' | 'operator'; label: string; identity: { kind: string; orgId?: string } }) => ({
    kind: o.kind,
    label: o.label,
    ...(o.identity.kind === 'org' ? { orgId: o.identity.orgId } : {}),
  });
  const identities: IdentityList = { current: list?.current ? item(list.current) : null, options: (list?.options ?? []).map(item) };
  return <SimpleHome identities={identities} />;
}
