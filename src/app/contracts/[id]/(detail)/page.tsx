import type { Metadata } from 'next';
import { notFound, redirect } from 'next/navigation';
import ContractDetail from '@/components/ContractDetail';
import ContractDocNext from '@/components/contract-doc/ContractDocNext';
import { demoAnnexLinks } from '@/lib/contract-annex/demo';
import { requestContext } from '@/lib/current-request-context';
import { contractDocAccountsFor, demoContractDoc } from '@/lib/demo-seed/mock-data/contract-doc';
import type { AccountEmail } from '@/lib/demo-seed/mock-data/codes';
import type { SpecDate } from '@/lib/demo-seed/mock-data/dates';
import { resolveDemoDetailAccount } from '@/lib/demo-seed/mock-data/case-detail';
import { taipeiDateOf } from '@/lib/review-period';
import { loadContractDetail, type ContractDetailLoad } from '@/lib/contract-detail-load';
import { loadContractDoc } from '@/lib/contract-doc/load';
import { isUlid } from '@/lib/pg/ulid';
import { Unauthenticated } from '@/lib/request-context';
import ForbiddenDetail from './ForbiddenDetail';

export const metadata: Metadata = { title: '合約詳情｜租房雲端管理平台' };

// 合約詳情（MIL-175）。資料在 server component 載入，ContractDetail 只管畫面與操作。
// 載入中的骨架畫面在同資料夾的 loading.tsx。這頁放在 (detail) 路由群組，讓骨架只套用在詳情，不套用到 /contracts/[id]/edit 的建約精靈。
// 網址帶 ui=next 時是新版的文件頁（#875）：合約是案件底下的文件。
// id 是合約的 ID（org.contracts.id）時讀資料庫（#914）；沒有案件的舊合約改用下面的舊版。
// id 是示範資料的案件代號時仍是示範資料（資料還沒寫進資料庫的部分），account 選示範帳號。
export default async function ContractDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ ui?: string | string[]; account?: string | string[] }>;
}) {
  const { id } = await params;
  const { ui, account } = await searchParams;
  if (ui === 'next') {
    if (!isUlid(id)) return <ContractDocDemoPage id={id} account={typeof account === 'string' ? account : undefined} />;
    const doc = await loadDoc(id);
    if (doc.kind === 'forbidden') return <ForbiddenDetail />;
    if (doc.kind === 'not_found') notFound();
    if (doc.kind === 'ok') return <ContractDocNext doc={doc.doc} />;
    // 沒有案件的舊合約：沒有「案件 › 文件」的麵包屑，改用舊版
  }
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

/** 資料庫的文件頁。layout 只在整頁載入時檢查登入，client 端換頁時 session 可能已失效。 */
async function loadDoc(id: string) {
  try {
    return await loadContractDoc(id);
  } catch (error) {
    if (!(error instanceof Unauthenticated)) throw error;
    redirect(`/login?next=${encodeURIComponent(`/contracts/${id}?ui=next`)}`);
  }
}

/** 示範資料的文件頁：還沒寫進資料庫的合約。仍要登入。日期平移到今天（台北日期），所以在 server 端算好再傳。這個帳號看不到的案件是找不到。 */
async function ContractDocDemoPage({ id, account }: { id: string; account: string | undefined }) {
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
  // 附件區段的連結由附件頁決定哪些案件有（示範資料的合約清單不放附件）
  return <ContractDocNext doc={{ ...doc, attachments: demoAnnexLinks(id) }} account={email} accounts={accounts} />;
}
