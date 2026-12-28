import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { describe, expect, it } from 'vitest';

// #1784（PR #1735 盲審必改 5）：終止日只有一個來源，讀取、取消、結算、結束此案件都用它。
//
// 來源是 src/lib/case-ledger/terminate.ts 的 readTermination（getTerminationDate 是它的包裝）。
// 為什麼要守：取消應收期別不能復原。讀取顯示一個日期、取消比對另一個日期、結算又用第三個，
// 終止日更正之後（#1603 的終止通知）就會照舊的日期多取消一整期。
//
// 這個測試掃原始碼：下面兩種寫法只能出現在 terminate.ts。
// - 讀發起退租事件記下的終止日（move_out_started 事件的 terminationDate）。
// - 讀有效的終止通知（#1603 的 effectiveNoticeOf）。PR #1716 併進來時，通知必須接在 readTermination 裡面，
//   不得在取消、結算或畫面另外讀一次。
// 寫入發起退租事件的檔（發起退租本身）與只顯示事件內容的檔，列在 ALLOWED。

const SRC = join(__dirname, '..', '..'); // src/
const SOURCE = 'lib/case-ledger/terminate.ts';

/** 可以碰到這兩種寫法的檔，以及理由。路徑相對於 src/。 */
const ALLOWED: Record<string, string> = {
  [SOURCE]: '唯一的來源',
  'lib/inspection-records/move-out.ts': '發起退租：寫入事件',
  'lib/inspection-records/end-reason.ts': '發起退租：檢查本文、組出事件的內容',
};

const EVENT_DATE_READ = /payload\s*(\?\.|\.)\s*terminationDate|payload\s*->>?\s*'terminationDate'|\[\s*'terminationDate'\s*\]/;
const NOTICE_READ = /\beffectiveNoticeOf\(/;

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === 'node_modules' ? [] : sourceFiles(path);
    return /\.(ts|tsx|mjs)$/.test(name) && !/\.test\.|test-kit|-suite\./.test(name) ? [path] : [];
  });
}
const rel = (file: string) => relative(SRC, file).split(sep).join('/');
const read = (file: string) => readFileSync(join(SRC, file), 'utf8');
/** 去掉註解，免得說明文字被當成程式。 */
const code = (source: string) => source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

describe('終止日只有一個來源（#1784）', () => {
  const all = sourceFiles(SRC).map(rel);
  // 終止通知自己的模組（#1603）定義 effectiveNoticeOf，不算「另外讀一次」
  const outside = all.filter((f) => !(f in ALLOWED) && !f.startsWith('lib/termination-notices/'));

  it('發起退租事件記下的終止日，只有 terminate.ts 讀', () => {
    expect(outside.filter((f) => EVENT_DATE_READ.test(code(read(f)))), '改成呼叫 getTerminationDate 或 readTermination').toEqual([]);
  });

  it('有效的終止通知，只有 terminate.ts 讀', () => {
    expect(outside.filter((f) => NOTICE_READ.test(code(read(f)))), '改成呼叫 getTerminationDate 或 readTermination').toEqual([]);
  });

  it('來源真的在 terminate.ts：readTermination 讀事件，getTerminationDate 用它', () => {
    const source = code(read(SOURCE));
    expect(source).toMatch(/export async function readTermination\(/);
    expect(EVENT_DATE_READ.test(source)).toBe(true);
    expect(source).toMatch(/export async function getTerminationDate\([\s\S]*?readTermination\(/);
  });

  it('取消、待取消的判斷都經過這個來源', () => {
    // 取消應收期別：比對的日期來自 readTermination
    expect(code(read(SOURCE))).toMatch(/export async function terminateCasePeriods\([\s\S]*?readTermination\(/);
    // 結算與結束此案件共用的判斷
    expect(code(read('lib/case-ledger/pending-cancellation.ts'))).toMatch(/readTermination\(/);
    expect(code(read('lib/case-settlement/record.ts'))).toMatch(/periodsCloseBlocker\(/);
    expect(code(read('lib/case-store/case-release.ts'))).toMatch(/periodsCloseBlocker\(/);
  });

  it('偵測規則本身有效', () => {
    expect(EVENT_DATE_READ.test('const date = payload.terminationDate;')).toBe(true);
    expect(EVENT_DATE_READ.test("SELECT payload->>'terminationDate' FROM org.case_events")).toBe(true);
    expect(EVENT_DATE_READ.test('const { terminationDate } = meta;')).toBe(false);
    expect(NOTICE_READ.test('const notice = await effectiveNoticeOf(tx, caseId);')).toBe(true);
    expect(NOTICE_READ.test(code('// 讀 effectiveNoticeOf(tx)\nconst x = 1;'))).toBe(false);
  });
});
