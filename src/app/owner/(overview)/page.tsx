// 屋主資產總覽（MIL-96）。在 server 端讀事實並推導，client 元件只負責篩選與呈現。
// 資料來源是 PostgreSQL adapter（MIL-99）：單位集合、案件與屋主送出的申請。
// 委託管理案件（屋主是委託人）列在「委託管理」區塊（MIL-252）。
// 修繕數、等待簽署的角色與共有標示已接上資料（MIL-102 資料段）。帳務的來源還不存在，事實裡標成沒有資料（MIL-101）。
import OwnerOverview from '@/components/OwnerOverview';
import { currentOwnerSession } from '@/lib/current-owner-session';
import { deriveAttention, deriveMandatorCases, deriveOverview } from '@/lib/owner-overview';
import { createPgOverviewSource } from '@/lib/owner-overview-pg-source';
import { loadCanRegisterProperty } from '@/lib/property-register-load';
import { formatAsOf, todayInTaipei } from '@/lib/owner-overview-source';

const source = createPgOverviewSource();

export default async function OwnerHomePage() {
  // 沒有屋主身分時，OwnerShell 顯示空狀態，不渲染這頁
  const session = await currentOwnerSession();
  if (!session) return null;

  const facts = await source.load(session);
  // 判斷在伺服器端做：沒有登錄物件的權限（property.manage）時，畫面沒有入口
  const canRegister = await loadCanRegisterProperty();
  const today = todayInTaipei(new Date(facts.asOf));
  const { summary, rows } = deriveOverview(facts, today);

  return (
    <OwnerOverview
      summary={summary}
      rows={rows}
      attention={deriveAttention(rows, today)}
      mandates={deriveMandatorCases(facts)}
      asOfLabel={formatAsOf(summary.asOf)}
      canRegister={canRegister}
    />
  );
}
