import { deriveSubleaseNotice, SUBLEASE_NOTICE_DAYS } from '../../case-model';
import { actForCurrentHandler } from '../../case-store/acting-handler';
import { notify } from '../../notifications';
import type { OrgTx } from '../../pg/with-tx';
import type { OrgTimer, TimerFire } from './registry';

// 轉租簽約後通知屋主的提醒（MIL-211 資料段二甲，條例第 29 條第 3 項）。組織層級：scan 與 fire 只看得到該組織的資料。
//
// 法定期限是轉租契約簽訂後 30 日內通知屋主。合約簽完時平台自動排入 email（sublease-owner-notice/queue.ts）。
// 簽完第 20 日與第 30 日，還沒有「成功通知」時，提醒主辦組織。成功通知有兩種：留存表有一列 email 通知而且那一封信已經寄出（sent_at 有值），
// 或業者已記錄系統外的書面通知（origin 是 external_record，MIL-259）。
// 寄送失敗、還在排隊、案件沒有屋主可以通知，都算還沒有成功通知。
//
// 兩個事件，都只寫主辦組織的站內通知，不寄信，不改任何狀態，內文沒有次承租人的資料：
//
//   owner_notice_day_20   簽完日加 20 日。subject 是轉租案件 ID，日期是簽完日加 20 日。
//   owner_notice_day_30   簽完日加 30 日，是通知期限的最後一天。
//
// 簽完日是案件 `contract_completed` 事件的台北日期。日期取條件首次成立的那一天（registry.ts 的規則），
// 所以補跑與重跑只提醒一次。案件已結案或中止時不提醒。fire 內不呼叫外部 API。

export const OWNER_NOTICE_REMINDER_KIND = 'sublease.owner_notice_reminder';
export const OWNER_NOTICE_REMINDER_EVENTS = { day20: 'owner_notice_day_20', day30: 'owner_notice_day_30' } as const;
const DAYS: Record<string, number> = { owner_notice_day_20: 20, owner_notice_day_30: 30 };

const IN_ORG = `current_setting('app.org_id', true)`;

/**
 * 轉租案件的目前合約已簽完，沒有任何一封已寄出的通知，業者也沒有記錄系統外的書面通知（MIL-259），案件還在進行中。給 scan 與 fire 共用。
 * 記錄之後這份轉租合約的提醒停止。
 */
const PENDING_FROM = `
  FROM org.cases k
  JOIN org.contracts c ON c.id = org.case_contract_id(k.org_id, k.id) AND c.org_id = k.org_id AND c.case_id = k.id
                      AND c.contract_type = 'sublease' AND c.status = 'completed'
  JOIN LATERAL (
    SELECT (e.occurred_at AT TIME ZONE 'Asia/Taipei')::date AS completed_on
      FROM org.case_events e
     WHERE e.org_id = k.org_id AND e.case_id = k.id AND e.type = 'contract_completed'
     ORDER BY e.id DESC LIMIT 1) d ON true
 WHERE k.org_id = ${IN_ORG} AND k.case_kind = 'sublease' AND k.state IN ('active', 'move_out', 'settling')
   AND NOT EXISTS (
     SELECT 1 FROM org.sublease_owner_notices n
       LEFT JOIN org.notification_emails m ON m.org_id = n.org_id AND m.id = n.notification_email_id
      WHERE n.org_id = k.org_id AND n.case_id = k.id AND n.contract_id = c.id
        AND (n.origin = 'external_record' OR m.sent_at IS NOT NULL))`;

/** 第 20 日的提醒在期限前幾天。期限由案件模型決定（deriveSubleaseNotice），這裡不另寫一份天數。 */
const DAYS_BEFORE_DUE: Record<string, number> = { owner_notice_day_20: SUBLEASE_NOTICE_DAYS - 20, owner_notice_day_30: 0 };

async function scan(tx: OrgTx, today: string): Promise<TimerFire[]> {
  const { rows } = await tx.query<{ id: string; completed_on: string }>(
    `SELECT k.id, to_char(d.completed_on, 'YYYY-MM-DD') AS completed_on ${PENDING_FROM} AND d.completed_on IS NOT NULL ORDER BY k.id`,
  );
  const now = new Date(`${today}T12:00:00+08:00`);
  return Object.keys(DAYS).flatMap((event) =>
    rows.flatMap((r): TimerFire[] => {
      const duty = deriveSubleaseNotice({ effectiveOn: r.completed_on, notifiedOn: null, lessorAcceptsElectronic: null }, now)!;
      const due = new Date(`${duty.dueOn}T00:00:00Z`);
      due.setUTCDate(due.getUTCDate() - DAYS_BEFORE_DUE[event]!);
      const date = due.toISOString().slice(0, 10);
      return date <= today ? [{ subjectId: r.id, event, date }] : [];
    }),
  );
}

/** 站內通知的文字。每句 40 字以內，不放次承租人的任何資料。 */
export function ownerNoticeReminderText(days: number): { title: string; body: string } {
  if (days >= 30) {
    return {
      title: '今天是通知屋主的最後一天',
      body: '轉租合約簽完已滿 30 日，還沒有成功通知屋主。法定期限是簽約後 30 日內。請到案件頁補寄，或另以書面通知屋主後記錄。',
    };
  }
  return {
    title: '還沒有成功通知屋主',
    body: `轉租合約簽完已 ${days} 日，還沒有成功通知屋主。法定期限是簽約後 30 日內。請到案件頁檢查通知狀態，必要時補寄，或另以書面通知屋主後記錄。`,
  };
}

async function fire(tx: OrgTx, item: TimerFire): Promise<void> {
  const days = DAYS[item.event];
  if (days === undefined) throw new Error(`不認得的通知屋主提醒事件：${item.event}`);
  // scan 到 fire 之間狀態變了（剛寄出、案件剛結案），不提醒。冪等紀錄照寫，下一次不會再試
  const { rows } = await tx.query<{ id: string }>(`SELECT k.id ${PENDING_FROM} AND k.id = $1`, [item.subjectId]);
  if (rows.length === 0) return;
  await actForCurrentHandler(tx, { kind: 'case', id: item.subjectId });
  await notify(tx, { kind: OWNER_NOTICE_REMINDER_KIND, ...ownerNoticeReminderText(days), linkPath: `/cases/${item.subjectId}` });
}

export const subleaseOwnerNoticeRemindersTimer: OrgTimer = {
  name: 'sublease_owner_notice_reminders',
  scope: 'org',
  scan,
  fire,
};
