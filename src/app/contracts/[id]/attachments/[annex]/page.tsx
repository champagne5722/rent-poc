import type { Metadata } from 'next';
import { notFound, redirect } from 'next/navigation';
import ContractAnnexNext from '@/components/contract-annex/ContractAnnexNext';
import { annexAccountsFor, demoContractAnnex } from '@/lib/contract-annex/demo';
import { loadContractAnnex } from '@/lib/contract-annex/load';
import { isUlid } from '@/lib/pg/ulid';
import ForbiddenDetail from '../../(detail)/ForbiddenDetail';
import { isAnnexKind, type AnnexKind } from '@/lib/contract-annex/view';
import { demoDataEnabled } from '@/lib/demo-seed/enabled';
import { requestContext } from '@/lib/current-request-context';
import type { AccountEmail } from '@/lib/demo-seed/mock-data/codes';
import type { SpecDate } from '@/lib/demo-seed/mock-data/dates';
import { resolveDemoDetailAccount } from '@/lib/demo-seed/mock-data/case-detail';
import { taipeiDateOf } from '@/lib/review-period';
import { Unauthenticated } from '@/lib/request-context';

export const metadata: Metadata = { title: '合約附件｜租房雲端管理平台' };

// 包租契約書的附件一（現況確認書）與附件三（出租人負擔修繕費用確認書）的填寫畫面（#862）。
// 只有新版，沒有舊版可退回。annex 是 condition（附件一）或 repair（附件三）。
// id 是合約的 ULID 時讀資料庫（ContractAnnexDbPage）；否則是案件代號，讀示範資料。
// 示範資料仍要登入。日期平移到今天（台北日期），所以在 server 端算好再傳。這個帳號看不到的案件是找不到。
export default async function ContractAnnexPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string; annex: string }>;
  searchParams: Promise<{ account?: string | string[] }>;
}) {
  const { id, annex } = await params;
  const { account } = await searchParams;
  if (!isAnnexKind(annex)) notFound();
  if (isUlid(id)) return <ContractAnnexDbPage id={id} annex={annex} />;
  try {
    await requestContext();
  } catch (error) {
    if (!(error instanceof Unauthenticated)) throw error;
    const back = `/contracts/${encodeURIComponent(id)}/attachments/${annex}${typeof account === 'string' && account !== '' ? `?account=${encodeURIComponent(account)}` : ''}`;
    redirect(`/login?next=${encodeURIComponent(back)}`);
  }
  // 示範資料只在示範與測試環境有效，其他環境是找不到
  if (!demoDataEnabled()) notFound();
  const accounts = annexAccountsFor(id);
  // 沒帶 account 時，用第一個看得到的帳號；帶了帳號卻看不到（含不存在的帳號），是找不到
  const requested = typeof account === 'string' && account !== '' ? account : undefined;
  const email = requested === undefined ? (accounts[0]?.email ?? resolveDemoDetailAccount(undefined)) : (requested as AccountEmail);
  const view = demoContractAnnex(email, id, annex, taipeiDateOf(new Date()) as SpecDate);
  if (!view) notFound();
  return <ContractAnnexNext key={`${view.id}-${view.kind}-${email}`} view={view} account={email} accounts={accounts} />;
}

/** 資料庫的合約（#862）：id 是合約的 ID。包租契約書範本 v4 以上才有附件，其他合約是找不到。沒登入時導向登入頁。 */
async function ContractAnnexDbPage({ id, annex }: { id: string; annex: AnnexKind }) {
  let loaded;
  try {
    loaded = await loadContractAnnex(id, annex);
  } catch (error) {
    if (!(error instanceof Unauthenticated)) throw error;
    redirect(`/login?next=${encodeURIComponent(`/contracts/${id}/attachments/${annex}`)}`);
  }
  if (loaded.kind === 'forbidden') return <ForbiddenDetail />;
  if (loaded.kind === 'not_found') notFound();
  return <ContractAnnexNext key={`${loaded.view.id}-${annex}`} view={loaded.view} demo={false} />;
}
