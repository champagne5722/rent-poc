import { actForCurrentHandler } from '../../case-store/acting-handler';
import {
  deadlinePassedReminderText,
  REMINDER_EVENTS,
  REMINDER_INTERVAL_DAYS,
  REMINDER_NOTICE_KIND,
  unconfirmedReminderText,
} from '../../inspection-records/reminders';
import type { InspectionKind } from '../../inspection-records/types';
import { notify } from '../../notifications';
import type { OrgTx } from '../../pg/with-tx';
import type { OrgTimer, TimerFire } from './registry';

// 點交提醒的計時器（MIL-136，事實檔第 6 節）。組織層級：scan-timers 逐組織開組織交易，scan 與 fire 只看得到該組織的資料。
//
// 兩個事件，都只通知主辦組織（站內通知，組織所有成員看得到），不寄信給承租人，不替承租人確認，不改任何點交與案件的狀態：
//
//   inspection_unconfirmed       點交送出滿 REMINDER_INTERVAL_DAYS 天，承租人還沒確認，而且還沒有催告。入住與退租點交都適用。
//                                退租點交的提醒多一句「能記催告」。subject 是點交紀錄 ID，日期是送出日（台北）加間隔天數。
//   inspection_deadline_passed   退租點交在待承租人確認，所定期限最晚的那一筆催告已屆至。提醒出租方「能標記視為完成」。
//                                subject 是那一筆催告的 ID，日期是所定期限的隔天。
//
// 日期取條件首次成立的那一天（registry.ts 的規則），所以補跑與重跑只提醒一次。
// 7 天是內部間隔，不是法定數字。文字見 inspection-records/reminders.ts。fire 內不呼叫外部 API。

const IN_ORG = `current_setting('app.org_id', true)`;

async function scan(tx: OrgTx, today: string): Promise<TimerFire[]> {
  const unconfirmed = await tx.query<{ id: string; due: string }>(
    `SELECT r.id, to_char((r.submitted_at AT TIME ZONE 'Asia/Taipei')::date + $2::int, 'YYYY-MM-DD') AS due
       FROM org.inspection_records r
      WHERE r.org_id = ${IN_ORG} AND r.state = 'pending_lessee_confirmation'
        AND (r.submitted_at AT TIME ZONE 'Asia/Taipei')::date + $2::int <= $1::date
        AND NOT EXISTS (SELECT 1 FROM org.inspection_demand_notices n WHERE n.org_id = r.org_id AND n.record_id = r.id)
      ORDER BY r.id`,
    [today, REMINDER_INTERVAL_DAYS],
  );
  const passed = await tx.query<{ id: string; due: string }>(
    `SELECT n.id, to_char(n.deadline_on + 1, 'YYYY-MM-DD') AS due
       FROM org.inspection_records r
       JOIN LATERAL (
         SELECT id, deadline_on FROM org.inspection_demand_notices
          WHERE org_id = r.org_id AND record_id = r.id ORDER BY deadline_on DESC, id DESC LIMIT 1) n ON true
      WHERE r.org_id = ${IN_ORG} AND r.kind = 'move_out' AND r.state = 'pending_lessee_confirmation' AND n.deadline_on < $1::date
      ORDER BY n.id`,
    [today],
  );
  return [
    ...unconfirmed.rows.map((r): TimerFire => ({ subjectId: r.id, event: REMINDER_EVENTS.unconfirmed, date: r.due })),
    ...passed.rows.map((r): TimerFire => ({ subjectId: r.id, event: REMINDER_EVENTS.deadlinePassed, date: r.due })),
  ];
}

interface RecordFacts {
  case_id: string;
  kind: InspectionKind;
  state: string;
}

async function fire(tx: OrgTx, item: TimerFire): Promise<void> {
  if (item.event === REMINDER_EVENTS.unconfirmed) {
    const { rows } = await tx.query<RecordFacts>(`SELECT case_id, kind, state FROM org.inspection_records WHERE id = $1 AND org_id = ${IN_ORG}`, [item.subjectId]);
    // scan 到 fire 之間狀態變了（承租人剛確認、剛記了催告），不提醒。冪等紀錄照寫，下一次不會再試
    const facts = rows[0];
    if (!facts || facts.state !== 'pending_lessee_confirmation') return;
    const noticed = await tx.query(`SELECT 1 FROM org.inspection_demand_notices WHERE record_id = $1 AND org_id = ${IN_ORG} LIMIT 1`, [item.subjectId]);
    if (noticed.rows.length > 0) return;
    await actForCurrentHandler(tx, { kind: 'case', id: facts.case_id });
    await notify(tx, { kind: REMINDER_NOTICE_KIND, ...unconfirmedReminderText(facts.kind), linkPath: `/cases/${facts.case_id}` });
    return;
  }
  if (item.event === REMINDER_EVENTS.deadlinePassed) {
    const { rows } = await tx.query<{ case_id: string; record_id: string; state: string; latest_id: string }>(
      `SELECT n.case_id, n.record_id, r.state,
              (SELECT id FROM org.inspection_demand_notices WHERE org_id = r.org_id AND record_id = r.id ORDER BY deadline_on DESC, id DESC LIMIT 1) AS latest_id
         FROM org.inspection_demand_notices n JOIN org.inspection_records r ON r.org_id = n.org_id AND r.id = n.record_id
        WHERE n.id = $1 AND n.org_id = ${IN_ORG}`,
      [item.subjectId],
    );
    const facts = rows[0];
    // 已經標記完成、已確認，或後來又記了所定期限更晚的催告，就不提醒
    if (!facts || facts.state !== 'pending_lessee_confirmation' || facts.latest_id !== item.subjectId) return;
    await actForCurrentHandler(tx, { kind: 'case', id: facts.case_id });
    await notify(tx, { kind: REMINDER_NOTICE_KIND, ...deadlinePassedReminderText(), linkPath: `/cases/${facts.case_id}` });
    return;
  }
  throw new Error(`不認得的點交提醒事件：${item.event}`);
}

export const inspectionRemindersTimer: OrgTimer = {
  name: 'inspection_reminders',
  scope: 'org',
  scan,
  fire,
};
