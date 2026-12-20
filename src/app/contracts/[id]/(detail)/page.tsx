import type { Metadata } from 'next';
import { notFound, redirect } from 'next/navigation';
import ContractDocMember from '@/components/contract-doc/ContractDocMember';
import ContractDocNext from '@/components/contract-doc/ContractDocNext';
import { demoAnnexLinks } from '@/lib/contract-annex/demo';
import { demoDataEnabled } from '@/lib/demo-seed/enabled';
import { requestContext } from '@/lib/current-request-context';
import { contractDocAccountsFor, demoContractDoc } from '@/lib/demo-seed/mock-data/contract-doc';
import type { AccountEmail } from '@/lib/demo-seed/mock-data/codes';
import type { SpecDate } from '@/lib/demo-seed/mock-data/dates';
import { resolveDemoDetailAccount } from '@/lib/demo-seed/mock-data/case-detail';
import { taipeiDateOf } from '@/lib/review-period';
import { loadContractDoc } from '@/lib/contract-doc/load';
import { isUlid } from '@/lib/pg/ulid';
import { Unauthenticated } from '@/lib/request-context';
import { SIGNING_METHOD_TEXT } from '@/lib/labels/paper-signing-labels';
import ForbiddenDetail from './ForbiddenDetail';

const NOTICES: Record<string, string | undefined> = { copied: '已複製為新草稿', voided: '合約已撤回。要修改內容，請複製為新草稿', sent: '已送簽，合約進入簽署流程，內容不能再修改', sent_paper: SIGNING_METHOD_TEXT.paperSent, '': undefined };

export const metadata: Metadata = { title: '合約詳情｜租房雲端管理平台' };

// 文件頁（MIL-175、#875、#914、#955）。合約是案件底下的文件，新版是唯一的畫面（舊的合約詳情不再有路由）。
// 載入中的骨架畫面在同資料夾的 loading.tsx。這頁放在 (detail) 路由群組，讓骨架只套用在詳情，不套用到附件頁。
// id 是合約的 ID（org.contracts.id）時讀資料庫（#914）。
// id 是示範資料的案件代號時是示範資料（資料還沒寫進資料庫的部分，只在示範與測試環境），account 選示範帳號。
export default async function ContractDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ account?: string | string[]; notice?: string | string[] }>;
}) {
  const { id } = await params;
  const { account, notice } = await searchParams;
  if (!isUlid(id)) return <ContractDocDemoPage id={id} account={typeof account === 'string' ? account : undefined} />;
  const doc = await loadDoc(id);
  if (doc.kind === 'forbidden') return <ForbiddenDetail />;
  // 案件成員（屋主、委託人）的縮減檢視（#952）
  if (doc.kind === 'member') return <ContractDocMember doc={doc.doc} />;
  // 沒有案件的合約（no_case）也是找不到：文件頁的麵包屑是「案件 › 文件」，沒有案件就沒有頁面可放。
  // 正式的建立流程一律先建案件、再建合約（createContract 的呼叫端都帶 case_id），資料庫重設後（ADR-0111）不會再出現，所以不另做去處。
  if (doc.kind !== 'ok') notFound();
  // notice 只認固定的一個值（複製為新草稿後導過來），其他值忽略，不把網址上的文字直接顯示出來
  return <ContractDocNext doc={doc.doc} notice={NOTICES[notice === 'copied' || notice === 'voided' || notice === 'sent' || notice === 'sent_paper' ? notice : ''] } />;
}

/** 資料庫的文件頁。layout 只在整頁載入時檢查登入，client 端換頁時 session 可能已失效。 */
async function loadDoc(id: string) {
  try {
    return await loadContractDoc(id);
  } catch (error) {
    if (!(error instanceof Unauthenticated)) throw error;
    redirect(`/login?next=${encodeURIComponent(`/contracts/${id}`)}`);
  }
}

/** 示範資料的文件頁：還沒寫進資料庫的合約，只在示範與測試環境有效，其他環境是找不到。仍要登入。日期平移到今天（台北日期），所以在 server 端算好再傳。這個帳號看不到的案件是找不到。 */
async function ContractDocDemoPage({ id, account }: { id: string; account: string | undefined }) {
  try {
    await requestContext();
  } catch (error) {
    if (!(error instanceof Unauthenticated)) throw error;
    redirect(`/login?next=${encodeURIComponent(`/contracts/${id}`)}`);
  }
  if (!demoDataEnabled()) notFound();
  const accounts = contractDocAccountsFor(id);
  // 沒帶 account 時，用第一個看得到的帳號；帶了帳號卻看不到（含不存在的帳號），是找不到
  const email = account === undefined ? (accounts[0]?.email ?? resolveDemoDetailAccount(undefined)) : (account as AccountEmail);
  const doc = demoContractDoc(email, id, taipeiDateOf(new Date()) as SpecDate);
  if (!doc) notFound();
  // 附件區段的連結由附件頁決定哪些案件有（示範資料的合約清單不放附件）
  return <ContractDocNext doc={{ ...doc, attachments: demoAnnexLinks(id) }} />;
}
