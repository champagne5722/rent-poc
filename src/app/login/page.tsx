import type { Metadata } from 'next';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import LoginForm from '@/components/auth/LoginForm';
import { SESSION_COOKIE } from '@/lib/auth/config';
import { demoLoginAccountsFor } from '@/lib/demo-seed/login-accounts';
import { listSessionIdentities } from '@/lib/auth/login-flow';
import { safeNextPath } from '@/lib/auth/safe-next';
import { requestContext } from '@/lib/current-request-context';
import { landingPath, landingPathFor } from '@/lib/orgs/onboarding-rules';
import { Unauthenticated } from '@/lib/request-context';
import { documentTitle } from '@/lib/nav/labels';

export const metadata: Metadata = { title: documentTitle('登入') };

export default async function LoginPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const params = await searchParams;
  const next = safeNextPath(params.next);

  // 已經登入而且有身分的人不必再看登入頁
  let signedIn = false;
  let noIdentity = false;
  try {
    await requestContext();
    signedIn = true;
  } catch (error) {
    if (!(error instanceof Unauthenticated)) throw error;
    noIdentity = error.reason === 'no_identity';
  }
  if (signedIn) {
    // 沒有明確的 ?next= 時，依身分落地（MIL-106）
    if (next !== '/') redirect(next);
    const list = await listSessionIdentities((await cookies()).get(SESSION_COOKIE)?.value, new Date());
    // 目前身分的落點；session 沒有目前身分時看第一個選項（和登入當下的規則相同）
    redirect(list ? (list.current ? landingPathFor(list.current) : landingPath(list.options)) : '/');
  }

  return <LoginForm next={next} noIdentity={noIdentity} demoAccounts={demoLoginAccountsFor()} />;
}
