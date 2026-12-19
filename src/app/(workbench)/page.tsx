import { NAV_LABEL, documentTitle } from '@/lib/nav/labels';
import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import MyTodo from '@/components/my-todo/MyTodo';
import EmptyState from '@/components/page/EmptyState';
import PageHeader from '@/components/page/PageHeader';
import { requestContext } from '@/lib/current-request-context';
import { DEMO_TODO_ACCOUNTS, demoTodoRows, resolveDemoTodoAccount } from '@/lib/demo-seed/mock-data/my-todo-rows';
import { demoDataEnabled } from '@/lib/demo-seed/enabled';
import type { SpecDate } from '@/lib/demo-seed/mock-data/dates';
import { loadMyTodo, type MyTodoLoad } from '@/lib/my-todo/load';
import { Unauthenticated } from '@/lib/request-context';
import { taipeiDateOf } from '@/lib/review-period';

export const metadata: Metadata = { title: documentTitle(NAV_LABEL.workbench) };

// 工作台是「我的待辦」（#871、#955）：新版是唯一的畫面。載入中的骨架畫面在同資料夾的 loading.tsx。
// 這頁放在 (workbench) 路由群組，骨架只套用在 "/"。預設讀資料庫（#910），看得到的是登入者自己的待辦。
// 網址帶 account 是示範資料，選示範帳號逐一驗收；只在示範與測試環境有效，其他環境忽略 account，讀資料庫（#955）。
export default async function WorkbenchPage({ searchParams }: { searchParams: Promise<{ account?: string | string[] }> }) {
  const { account } = await searchParams;
  return <MyTodoPage account={typeof account === 'string' && demoDataEnabled() ? account : undefined} />;
}

/**
 * 一律要登入。帶 account 時是示範資料：列的日期平移到今天（台北日期），所以在 server 端算好再傳。
 * 沒帶 account 時讀資料庫。登入的身分不是組織（承租人、營運者）時沒有待辦可看。
 */
async function MyTodoPage({ account }: { account: string | undefined }) {
  let load: MyTodoLoad | null = null;
  try {
    if (account === undefined) load = await loadMyTodo();
    else await requestContext();
  } catch (error) {
    if (!(error instanceof Unauthenticated)) throw error;
    redirect(`/login?next=${encodeURIComponent(account === undefined ? '/' : `/?account=${encodeURIComponent(account)}`)}`);
  }
  if (load) {
    if (load.kind === 'forbidden') {
      return (
        <>
          <PageHeader title={NAV_LABEL.workbench} />
          <EmptyState description="目前的身分沒有待辦。請從左上角切換身分。" />
        </>
      );
    }
    return <MyTodo rows={load.rows} />;
  }
  const email = resolveDemoTodoAccount(account);
  const today = taipeiDateOf(new Date()) as SpecDate;
  return <MyTodo rows={demoTodoRows(email, today)} account={email} accounts={DEMO_TODO_ACCOUNTS} />;
}
