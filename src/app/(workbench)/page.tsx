import { NAV_LABEL, documentTitle } from '@/lib/nav/labels';
import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import MyTodo from '@/components/my-todo/MyTodo';
import EmptyState from '@/components/page/EmptyState';
import PageHeader from '@/components/page/PageHeader';
import { loadMyTodo, type MyTodoLoad } from '@/lib/my-todo/load';
import { Unauthenticated } from '@/lib/request-context';

export const metadata: Metadata = { title: documentTitle(NAV_LABEL.workbench) };

// 工作台是「我的待辦」（#871、#955、#986）：新版是唯一的畫面。載入中的骨架畫面在同資料夾的 loading.tsx。
// 這頁放在 (workbench) 路由群組，骨架只套用在 "/"。一律讀資料庫（#910），看得到的是登入者自己的待辦；網址的 account 不影響結果。
export default async function WorkbenchPage() {
  return <MyTodoPage />;
}

/** 一律要登入。登入的身分不是組織（承租人、營運者）時沒有待辦可看。 */
async function MyTodoPage() {
  let load: MyTodoLoad;
  try {
    load = await loadMyTodo();
  } catch (error) {
    if (!(error instanceof Unauthenticated)) throw error;
    redirect('/login?next=%2F');
  }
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
