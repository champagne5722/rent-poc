import { actForCurrentHandler } from '../../case-store/acting-handler';
import { notify } from '../../notifications';
import type { OrgTx } from '../../pg/with-tx';
import type { OrgTimer, TimerFire } from './registry';

// 包租到期與退租的通知（MIL-211 資料段二甲，ADR-0030 決議 5）。組織層級：scan 與 fire 只看得到該組織的資料。
//
// 只通知主辦組織（站內通知），並列出底下進行中的轉租案件。不改任何案件與合約的狀態，不自動終止任何已簽完或簽署中的契約，
// 不寄信。包租到期後不能再建立新的轉租案件、不能再送簽轉租合約，那由送簽前檢查與建案判定擋下（master-lease-validity）。
//
// 三個事件，subject 都是包租案件 ID：
//
//   expires_in_30   到期前 30 日到到期當日（含）之間。日期是 lease_end 減 30 日。包租案件在這個區間才生效時，只有這一個提醒。
//   expired         台北日期晚於 lease_end，也就是到期的隔天起。日期是 lease_end 加 1 日。
//   entered_move_out 包租案件在退租中。日期是進入退租的台北日期（最近一次 move_out_started 事件）。
//
// 到期用案件的 term_end 判定（送簽時由合約欄位同步並凍結）。日期取條件首次成立的那一天（registry.ts 的規則），
// 所以補跑與重跑只通知一次。只看狀態是 active 或 move_out 的包租案件。fire 內不呼叫外部 API。
//
// 沒有「到期前 60 日」的提醒：法律沒有要求，不加骨幹不需要的提醒（MIL-211 資料段二乙，使用者 2026-11-29 的原則）。

export const MASTER_LEASE_EXPIRY_NOTICE_KIND = 'master_lease.expiry';
export const MASTER_LEASE_EXPIRY_EVENTS = {
  in30: 'expires_in_30',
  expired: 'expired',
  moveOut: 'entered_move_out',
} as const;
const EVENT_NAMES: readonly string[] = Object.values(MASTER_LEASE_EXPIRY_EVENTS);

const IN_ORG = `current_setting('app.org_id', true)`;
const LISTED_TITLES = 10;
const IN_PROGRESS_SUBLEASE = `s.state IN ('draft', 'signing', 'active', 'move_out', 'settling')`;

async function scan(tx: OrgTx, today: string): Promise<TimerFire[]> {
  const base = `FROM org.cases k WHERE k.org_id = ${IN_ORG} AND k.case_kind = 'master_lease' AND k.term_end IS NOT NULL`;
  const window = async (event: string, dateExpr: string, condition: string): Promise<TimerFire[]> => {
    const { rows } = await tx.query<{ id: string; due: string }>(
      `SELECT k.id, to_char(${dateExpr}, 'YYYY-MM-DD') AS due ${base} AND k.state IN ('active', 'move_out') AND ${condition} ORDER BY k.id`,
      [today],
    );
    return rows.map((r): TimerFire => ({ subjectId: r.id, event, date: r.due }));
  };
  const moveOut = await tx.query<{ id: string; due: string }>(
    `SELECT k.id,
            to_char(coalesce(
              (SELECT (e.occurred_at AT TIME ZONE 'Asia/Taipei')::date FROM org.case_events e
                WHERE e.org_id = k.org_id AND e.case_id = k.id AND e.type = 'move_out_started' ORDER BY e.seq DESC NULLS LAST, e.id DESC LIMIT 1),
              (k.updated_at AT TIME ZONE 'Asia/Taipei')::date,
              $1::date), 'YYYY-MM-DD') AS due
       FROM org.cases k WHERE k.org_id = ${IN_ORG} AND k.case_kind = 'master_lease' AND k.state = 'move_out' ORDER BY k.id`,
    [today],
  );
  return [
    ...(await window(MASTER_LEASE_EXPIRY_EVENTS.in30, 'k.term_end - 30', `$1::date >= k.term_end - 30 AND $1::date <= k.term_end`)),
    ...(await window(MASTER_LEASE_EXPIRY_EVENTS.expired, 'k.term_end + 1', `$1::date > k.term_end`)),
    ...moveOut.rows.map((r): TimerFire => ({ subjectId: r.id, event: MASTER_LEASE_EXPIRY_EVENTS.moveOut, date: r.due })),
  ];
}

/** 底下進行中的轉租案件的說明。標題是主辦組織自己的資料，只寫進主辦組織的站內通知。 */
export function subleaseListText(titles: readonly string[], total: number): string {
  if (total === 0) return '目前沒有進行中的轉租案件。';
  const shown = titles.slice(0, LISTED_TITLES).map((t) => t.replace(/\s+/g, ' ').trim().slice(0, 40) || '（沒有標題）');
  return `進行中的轉租案件共 ${total} 件：${shown.join('、')}${total > shown.length ? ' 等' : ''}。`;
}

/** 站內通知的文字。每句 40 字以內。包租到期的文字不寫「自動終止」：平台不自動終止任何契約。 */
export function masterLeaseExpiryText(event: string, leaseEnd: string, list: string): { title: string; body: string } {
  const noNewSublease = '不能再建立新的轉租案件，也不能再送簽轉租合約。';
  const noAutoEnd = '已簽完與簽署中的契約不會被自動終止，請逐案處理。';
  switch (event) {
    case MASTER_LEASE_EXPIRY_EVENTS.in30:
      return {
        title: '包租合約即將到期',
        body: `包租合約的租期到 ${leaseEnd} 為止，當日仍有效。到期後${noNewSublease}${list}`,
      };
    case MASTER_LEASE_EXPIRY_EVENTS.expired:
      return { title: '包租合約已到期', body: `包租合約的租期已在 ${leaseEnd} 屆滿。${noNewSublease}${noAutoEnd}${list}` };
    default:
      return { title: '包租案件進入退租', body: `包租案件已進入退租。${noNewSublease}${noAutoEnd}${list}` };
  }
}

async function fire(tx: OrgTx, item: TimerFire): Promise<void> {
  if (!EVENT_NAMES.includes(item.event)) throw new Error(`不認得的包租到期事件：${item.event}`);
  await actForCurrentHandler(tx, { kind: 'case', id: item.subjectId });
  const { rows } = await tx.query<{ state: string; lease_end: string }>(
    `SELECT k.state, to_char(k.term_end, 'YYYY-MM-DD') AS lease_end FROM org.cases k
      WHERE k.id = $1 AND k.org_id = ${IN_ORG} AND k.case_kind = 'master_lease'`,
    [item.subjectId],
  );
  const master = rows[0];
  // scan 到 fire 之間狀態變了（案件剛結案或剛取消退租），不通知。冪等紀錄照寫，下一次不會再試
  if (!master || (master.state !== 'active' && master.state !== 'move_out')) return;
  if (item.event === MASTER_LEASE_EXPIRY_EVENTS.moveOut && master.state !== 'move_out') return;
  // 租期過了，包租業者就沒有刊登權（ADR-0106 決議 6）。進入退租時的下架由案件狀態的觸發器在同一個交易做
  if (item.event === MASTER_LEASE_EXPIRY_EVENTS.expired) await tx.query('SELECT registry.unlist_expired_master_lease($1, now())', [item.subjectId]);
  const listed = await tx.query<{ title: string }>(
    `SELECT s.title FROM org.cases s
      WHERE s.org_id = ${IN_ORG} AND s.case_kind = 'sublease' AND org.case_prerequisite_id(s.org_id, s.id, 'sublet_under') = $1 AND ${IN_PROGRESS_SUBLEASE}
      ORDER BY s.id LIMIT ${LISTED_TITLES + 1}`,
    [item.subjectId],
  );
  const total = await tx.query<{ n: number }>(
    `SELECT count(*)::int AS n FROM org.cases s
      WHERE s.org_id = ${IN_ORG} AND s.case_kind = 'sublease' AND org.case_prerequisite_id(s.org_id, s.id, 'sublet_under') = $1 AND ${IN_PROGRESS_SUBLEASE}`,
    [item.subjectId],
  );
  const list = subleaseListText(listed.rows.map((r) => r.title), total.rows[0]?.n ?? 0);
  await notify(tx, {
    kind: MASTER_LEASE_EXPIRY_NOTICE_KIND,
    ...masterLeaseExpiryText(item.event, master.lease_end, list),
    linkPath: `/cases/${item.subjectId}`,
  });
}

export const masterLeaseExpiryTimer: OrgTimer = {
  name: 'master_lease_expiry',
  scope: 'org',
  scan,
  fire,
};
