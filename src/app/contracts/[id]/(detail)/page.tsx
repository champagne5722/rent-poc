import type { Metadata } from 'next';
import { notFound, redirect } from 'next/navigation';
import ContractDetail from '@/components/ContractDetail';
import ContractDocNext from '@/components/contract-doc/ContractDocNext';
import { requestContext } from '@/lib/current-request-context';
import { contractDocAccountsFor, demoContractDoc } from '@/lib/demo-seed/mock-data/contract-doc';
import type { AccountEmail } from '@/lib/demo-seed/mock-data/codes';
import type { SpecDate } from '@/lib/demo-seed/mock-data/dates';
import { resolveDemoDetailAccount } from '@/lib/demo-seed/mock-data/case-detail';
import { taipeiDateOf } from '@/lib/review-period';
import { loadContractDetail, type ContractDetailLoad } from '@/lib/contract-detail-load';
import { Unauthenticated } from '@/lib/request-context';
import ForbiddenDetail from './ForbiddenDetail';

export const metadata: Metadata = { title: '合約詳情｜租房雲端管理平台' };

// 合約詳情（MIL-175）。資料在 server component 載入，ContractDetail 只管畫面與操作。
// 載入中的骨架畫面在同資料夾的 loading.tsx。這頁放在 (detail) 路由群組，讓骨架只套用在詳情，不套用到 /contracts/[id]/edit 的建約精靈。
// 網址帶 ui=next 時是新版的文件頁（#875）：合約是案件底下的文件，id 是示範資料的案件代號，account 選示範帳號。資料庫接上後取代下面的舊版。
export default async function ContractDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ ui?: string | string[]; account?: string | string[] }>;
}) {
  const { id } = await params;
  const { ui, account } = await searchParams;
  if (ui === 'next') return <ContractDocNextPage id={id} account={typeof account === 'string' ? account : undefined} />;
  let result: ContractDetailLoad;
  try {
    result = await loadContractDetail(id);
  } catch (error) {
    // layout 只在整頁載入時檢查登入，client 端換頁時 session 可能已失效
    if (!(error instanceof Unauthenticated)) throw error;
    redirect(`/login?next=${encodeURIComponent(`/contracts/${id}`)}`);
  }
  if (result.kind === 'not_found') notFound();
  if (result.kind === 'forbidden') return <ForbiddenDetail />;
  const { kind, ...data } = result;
  void kind;
  return <ContractDetail {...data} />;
}

/** 新版不讀資料庫，但仍要登入。日期平移到今天（台北日期），所以在 server 端算好再傳。這個帳號看不到的案件是找不到。 */
async function ContractDocNextPage({ id, account }: { id: string; account: string | undefined }) {
  try {
    await requestContext();
  } catch (error) {
    if (!(error instanceof Unauthenticated)) throw error;
    redirect(`/login?next=${encodeURIComponent(`/contracts/${id}?ui=next`)}`);
  }
  const accounts = contractDocAccountsFor(id);
  // 沒帶 account 時，用第一個看得到的帳號；帶了帳號卻看不到（含不存在的帳號），是找不到
  const email = account === undefined ? (accounts[0]?.email ?? resolveDemoDetailAccount(undefined)) : (account as AccountEmail);
  const doc = demoContractDoc(email, id, taipeiDateOf(new Date()) as SpecDate);
  if (!doc) notFound();
  return <ContractDocNext doc={doc} account={email} accounts={accounts} />;
}
