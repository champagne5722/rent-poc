import { NAV_LABEL, documentTitle } from '@/lib/nav/labels';
import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import Workbench from '@/components/Workbench';
import MyTodo from '@/components/my-todo/MyTodo';
import EmptyState from '@/components/page/EmptyState';
import PageHeader from '@/components/page/PageHeader';
import { requestContext } from '@/lib/current-request-context';
import { DEMO_TODO_ACCOUNTS, demoTodoRows, resolveDemoTodoAccount } from '@/lib/demo-seed/mock-data/my-todo-rows';
import type { SpecDate } from '@/lib/demo-seed/mock-data/dates';
import { loadOwnerRequestReminders } from '@/lib/mandate-requests/owner-reminders';
import { loadMyTodo, type MyTodoLoad } from '@/lib/my-todo/load';
import { loadWorkbench, type WorkbenchLoad } from '@/lib/workbench-load';
import { Unauthenticated } from '@/lib/request-context';
import { taipeiDateOf } from '@/lib/review-period';

export const metadata: Metadata = { title: documentTitle(NAV_LABEL.workbench) };

// 工作台（MIL-178）。資料在 server component 載入，Workbench 只管畫面。
// 載入中的骨架畫面在同資料夾的 loading.tsx。這頁放在 (workbench) 路由群組，骨架只套用在 "/"。
// 網址帶 ui=next 時是新版的「我的待辦」（#871）：預設讀資料庫（#910），看得到的是登入者自己的待辦；
// 帶 account 時用示範資料，選示範帳號逐一驗收。新版取代下面的工作台時，示範資料這一支一起拿掉。
export default async function WorkbenchPage({ searchParams }: { searchParams: Promise<{ ui?: string | string[]; account?: string | string[] }> }) {
  const { ui, account } = await searchParams;
  if (ui === 'next') return <MyTodoNext account={typeof account === 'string' ? account : undefined} />;

  let result: WorkbenchLoad;
  try {
    result = await loadWorkbench();
  } catch (error) {
    // layout 只在整頁載入時檢查登入，client 端換頁時 session 可能已失效
    if (!(error instanceof Unauthenticated)) throw error;
    redirect('/login');
  }
  if (result.kind === 'forbidden') {
    return (
      <>
        <PageHeader title={NAV_LABEL.workbench} />
        <EmptyState description="目前的身分沒有查看合約的權限。請從左上角切換身分。" />
      </>
    );
  }
  // 屋主還沒送出的申請提示（MIL-224）。業者與其他組織回空陣列，不顯示
  const requestReminders = await loadOwnerRequestReminders();
  return <Workbench contracts={result.contracts} progress={result.progress} propertyCount={result.propertyCount} requestReminders={requestReminders} />;
}

/**
 * 新版一律要登入。帶 account 時是示範資料：列的日期平移到今天（台北日期），所以在 server 端算好再傳。
 * 沒帶 account 時讀資料庫。登入的身分不是組織（承租人、營運者）時沒有待辦可看。
 */
async function MyTodoNext({ account }: { account: string | undefined }) {
  let load: MyTodoLoad | null = null;
  try {
    if (account === undefined) load = await loadMyTodo();
    else await requestContext();
  } catch (error) {
    if (!(error instanceof Unauthenticated)) throw error;
    redirect(`/login?next=${encodeURIComponent('/?ui=next')}`);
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
