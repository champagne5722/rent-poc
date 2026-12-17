import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';
import { deadlinePassedReminderText, REMINDER_EVENTS, REMINDER_INTERVAL_DAYS, unconfirmedReminderText } from './reminders';

// 事實檔 F14：7 天只是內部提醒的間隔，不是法定數字。任何訊息、欄位名、通知都不得寫「幾天後視為完成」。
// 條例第 12 條第 1 項只寫「相當期限」。催告的所定期限由出租方決定，平台不判斷是否相當。

/** 數字（含中文數字）加天或日，後面不遠處接「視為」。例：7 天後視為完成、七日內視為完成。 */
const DAYS_THEN_DEEMED = /[0-9０-９一二三四五六七八九十兩]+\s*(天|日)[^。\n]{0,8}視為/;

describe('點交提醒的文字', () => {
  const texts = [
    ['入住點交', unconfirmedReminderText('move_in')],
    ['退租點交', unconfirmedReminderText('move_out')],
    ['期限已到', deadlinePassedReminderText()],
  ] as const;

  it.each(texts)('%s：不把天數與視為完成連在一起', (_name, text) => {
    expect(`${text.title}${text.body}`).not.toMatch(DAYS_THEN_DEEMED);
  });

  it('間隔天數是常數 7，只用在「已送出幾天」的敘述', () => {
    expect(REMINDER_INTERVAL_DAYS).toBe(7);
    expect(unconfirmedReminderText('move_in').body).toContain('已送出 7 天');
    expect(unconfirmedReminderText('move_out').body).toContain('已送出 7 天');
  });

  it('承租人還沒確認的提醒沒有提到視為完成；平台不代為確認', () => {
    for (const kind of ['move_in', 'move_out'] as const) {
      expect(unconfirmedReminderText(kind).body).not.toContain('視為完成');
    }
    expect(unconfirmedReminderText('move_in').body).toContain('平台不會代替承租人確認');
  });

  it('期限已到的提醒寫「能標記」，不寫已經完成；標記前自行確認期限是否相當', () => {
    const { body } = deadlinePassedReminderText();
    expect(body).toContain('能標記');
    expect(body).toContain('自行確認期限是否相當');
    expect(body).not.toMatch(/已(經)?視為完成|自動/);
  });

  it('事件名與常數名不含天數', () => {
    for (const name of Object.values(REMINDER_EVENTS)) expect(name).not.toMatch(/\d|seven|days/i);
  });
});

// 守門：本票新增與改動的文字來源，不得出現「幾天後視為完成」的寫法。
describe('原始碼與 migration 守門', () => {
  const root = join(__dirname, '..', '..', '..');
  const files: string[] = [];
  function walk(dir: string) {
    for (const entry of readdirSync(dir)) {
      const path = join(dir, entry);
      if (statSync(path).isDirectory()) walk(path);
      else if (/\.(ts|tsx|sql|md)$/.test(entry) && !/\.test\.ts$/.test(entry)) files.push(path);
    }
  }
  for (const dir of ['src/lib/inspection-records', 'src/lib/tenancy-records', 'src/app/api/cases', 'src/lib/jobs/timers', 'src/lib/notifications']) walk(join(root, dir));
  files.push(join(root, 'db/migrations/0110_inspections_and_repairs.sql'));

  it('有掃到檔案', () => {
    expect(files.length).toBeGreaterThan(10);
  });

  it.each(files.map((f) => [relative(root, f), f] as const))('%s 沒有「幾天後視為完成」', (_name, file) => {
    const offending = readFileSync(file, 'utf8')
      .split('\n')
      .filter((line) => DAYS_THEN_DEEMED.test(line));
    expect(offending).toEqual([]);
  });
});
