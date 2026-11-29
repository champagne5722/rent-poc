import type { InspectionKind } from './types';

// 點交提醒的文字與間隔（MIL-136，事實檔 F14）。集中放在這裡，reminders.test.ts 守住。
//
// 7 天只是內部提醒的間隔，不是法定數字。條例第 12 條第 1 項只寫「相當期限」，沒有天數。
// 任何訊息、欄位名、通知都不得寫「幾天後視為完成」。催告的所定期限由出租方決定，平台不判斷是否相當。
// 提醒只寫進主辦組織的站內通知，不寄信給承租人，也不替承租人確認。

/** 點交送出後，承租人這麼多天還沒有確認，提醒出租方。內部設定，不是法定期間。 */
export const REMINDER_INTERVAL_DAYS = 7;

export const REMINDER_NOTICE_KIND = 'inspection.reminder';

/** 計時器事件名。事件名是冪等鍵的一部分，改名會讓已提醒過的點交再提醒一次。 */
export const REMINDER_EVENTS = {
  /** 點交送出滿間隔天數，承租人還沒有確認。subject 是點交紀錄 ID，日期是送出日加間隔。 */
  unconfirmed: 'inspection_unconfirmed',
  /** 催告的所定期限已過。subject 是所定期限最晚的那一筆催告 ID，日期是所定期限的隔天。 */
  deadlinePassed: 'inspection_deadline_passed',
} as const;

export interface ReminderText {
  title: string;
  body: string;
}

/** 承租人還沒確認的提醒。退租點交多一句能記催告。 */
export function unconfirmedReminderText(kind: InspectionKind): ReminderText {
  if (kind === 'move_in') {
    return {
      title: '入住點交承租人還沒確認',
      body: `入住點交已送出 ${REMINDER_INTERVAL_DAYS} 天，承租人還沒有確認。請聯絡承租人。平台不會代替承租人確認。`,
    };
  }
  return {
    title: '退租點交承租人還沒確認',
    body: `退租點交已送出 ${REMINDER_INTERVAL_DAYS} 天，承租人還沒有確認。承租人不配合時，能在案件頁記催告。所定期限由你決定，平台不判斷期限是否相當。`,
  };
}

/** 催告的所定期限已過的提醒。能標記視為完成，但不會自動完成。 */
export function deadlinePassedReminderText(): ReminderText {
  return {
    title: '催告的所定期限已到',
    body: '退租點交的催告所定期限已到，承租人仍沒有確認。你能標記依條例第 12 條第 1 項視為完成點交。標記前請自行確認期限是否相當，平台不判斷。',
  };
}
