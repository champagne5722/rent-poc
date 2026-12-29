import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import type { PGliteInterface } from '@electric-sql/pglite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { asRole, createTestDb, MIGRATIONS_DIR, type TestDb } from '../pg/test-harness';

// #1784：哪一筆發起退租有效，只有一個判斷。終止日、結束原因、結案事件的來源、租賃單位履歷都採它選的那一筆。
//
// 判斷在資料庫函式 org.case_move_out（migration 0631）。程式這一側唯一的入口是 terminate.ts 的 readTermination，
// 結案事件的來源走 org.case_move_out_end_source，履歷走 registry.write_back_on_case_end，兩個都呼叫 org.case_move_out。
// 為什麼要守：這件事退回過兩次，都是同一種病，取消看一種排序、結案來源與履歷看另一種。取消應收期別不能復原，
// 各自判斷的地方只要有一個排錯，就會照另一筆事件多取消一期，或把結束原因記成另一次的。
//
// 兩道檢查，新的地方自己判斷就會失敗：
// 1. 資料庫：跑完全部 migration 之後，原始碼提到發起退租、取消退租事件，或讀事件裡結束原因與終止日的函式，只能是 DB_ALLOWED 這幾個。
//    之後的 migration 新增或改寫函式去讀這些事件，這裡會失敗。看的是資料庫裡現行的定義，被取代的舊版（0401、0481、0534）不算。
// 2. 程式：提到這兩種事件、讀事件裡的結束原因或終止日、讀有效的終止通知（#1603 的 effectiveNoticeOf）的檔，只能是 SRC_ALLOWED 這幾個。
//    PR #1716 併進來時，通知必須接在 org.case_move_out 裡面，不得在取消、結算或畫面另外讀一次。
// 3. migration 檔：重新定義結案來源或履歷觸發器的檔只能是登記的那幾個。別條線的 migration 編號可能比 0631 小（各線領自己的號碼段），
//    空資料庫照檔名順序執行時會被 0631 蓋掉、在已經跑過 0631 的資料庫卻會蓋掉 0631，兩邊結果不同。所以新的重寫必須用比現行版本大的編號，
//    從現行版本改起，並登記在這裡。履歷觸發器的現行版本在 0640（#1557，以 0631 為底），另外兩個函式仍在 0631。
// 看不到的：SQL 用字串拼出事件名稱的寫法，以及測試檔（不掃）。

const SRC = join(__dirname, '..', '..'); // src/

/** 可以讀這些事件的資料庫函式，以及理由。 */
const DB_ALLOWED: Record<string, string> = {
  'org.case_move_out': '唯一的判斷',
  'registry.mirror_case_termination': '寫入事件當下把終止日抄到期間重疊的鏡像：只看正在寫入的那一筆，不排序、不選',
  'org.termination_date_of': '事件裡的終止日怎麼算合法。唯一的判斷與鏡像（經 registry.termination_date_of 轉呼叫）共用這一個',
};

/** 可以提到這些事件的程式檔，以及理由。路徑相對於 src/。 */
const SRC_ALLOWED: Record<string, string> = {
  'lib/cases/transitions.ts': '狀態機：定義這兩種事件，不讀已經寫入的事件',
  'lib/labels/case-labels.ts': '事件在畫面上的名稱',
  'lib/jobs/timers/master-lease-expiry.ts': '包租到期提醒的日期取進入退租那一天。不判斷哪一筆終止有效，不影響帳、結案來源與履歷',
};

const EVENT_NAME = /move_out_(started|cancelled)/;
const PAYLOAD_READ = /payload\s*(\?\.|\.)\s*(terminationDate|endReason)\b|payload\s*->>?\s*'(terminationDate|endReason)'|\[\s*'(terminationDate|endReason)'\s*\]/;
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

/** 定義過這三個函式的 migration。最後一個是現行版本。 */
const REDEFINERS = [
  '0401_case_end_write_back.sql',
  '0481_case_end_source.sql',
  '0534_case_custody_function_boundary.sql',
  '0631_case_move_out_source.sql',
  // 續約（#1557）：只重寫 registry.write_back_on_case_end，以 0631 的本體為底、保留 org.case_move_out 的呼叫，只多「因續約結束時，結束日期用新約起租日」。
  // 另外兩個函式（org.case_move_out_end_source、org.case_end_source）的現行版本仍在 0631
  '0640_renewal_settlement.sql',
];

describe('哪一筆發起退租有效，只有一個判斷（#1784）', () => {
  it('重新定義結案來源或履歷觸發器的 migration 只有登記的這幾個，現行版本是編號最大的那一個', () => {
    const defines = /FUNCTION\s+(registry\.write_back_on_case_end|org\.case_move_out_end_source|org\.case_end_source)\s*\(/i;
    const found = readdirSync(MIGRATIONS_DIR).filter((name) => name.endsWith('.sql') && defines.test(readFileSync(join(MIGRATIONS_DIR, name), 'utf8'))).sort();
    expect(found, '用比現行版本大的編號，從現行版本改起並保留 org.case_move_out 的呼叫，再登記到 REDEFINERS').toEqual(REDEFINERS);
  });

  describe('資料庫', () => {
    let testDb: TestDb;
    let db: PGliteInterface;
    beforeAll(async () => {
      testDb = await createTestDb();
      db = await testDb.fresh();
    });
    afterAll(() => testDb.close());

    const functionsMatching = async (pattern: string): Promise<string[]> =>
      asRole(db, 'app_owner', async () => {
        const { rows } = await db.query<{ name: string }>(
          `SELECT n.nspname || '.' || p.proname AS name FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
            WHERE n.nspname NOT IN ('pg_catalog', 'information_schema') AND p.prosrc ~ $1 ORDER BY 1`,
          [pattern],
        );
        return rows.map((r) => r.name);
      });

    it('讀發起退租、取消退租事件，或事件裡的結束原因與終止日的函式，只有登記的這幾個', async () => {
      expect(await functionsMatching(`move_out_(started|cancelled)|'(endReason|terminationDate)'`), '改成呼叫 org.case_move_out').toEqual(Object.keys(DB_ALLOWED).sort());
    });

    it('結案事件的來源與租賃單位履歷都呼叫 org.case_move_out', async () => {
      expect(await functionsMatching(`org\\.case_move_out\\(`)).toEqual(['org.case_move_out_end_source', 'registry.write_back_on_case_end']);
    });

    it('終止日怎麼算合法只有一份：期間重疊的鏡像用的函式轉呼叫同一個', async () => {
      expect(await functionsMatching(`org\\.termination_date_of\\(`)).toEqual(['org.case_move_out', 'registry.termination_date_of']);
    });
  });

  describe('程式', () => {
    const all = sourceFiles(SRC).map(rel);
    // 終止通知自己的模組（#1603）定義 effectiveNoticeOf，不算「另外讀一次」
    const outside = all.filter((f) => !(f in SRC_ALLOWED) && !f.startsWith('lib/termination-notices/'));
    const offenders = (pattern: RegExp) => outside.filter((f) => pattern.test(code(read(f))));

    it('提到發起退租、取消退租事件的檔，只有登記的這幾個', () => {
      expect(offenders(EVENT_NAME), '改成呼叫 readTermination、getTerminationDate 或 moveOutEndSource').toEqual([]);
    });

    it('沒有檔自己讀事件裡的結束原因與終止日，或有效的終止通知', () => {
      expect(offenders(PAYLOAD_READ), '改成呼叫 readTermination 或 getTerminationDate').toEqual([]);
      expect(offenders(NOTICE_READ), '通知接在 org.case_move_out 裡面').toEqual([]);
    });

    it('登記沒有過期：登記的檔都還在，而且真的提到這些事件', () => {
      for (const file of Object.keys(SRC_ALLOWED)) expect(EVENT_NAME.test(code(read(file))), file).toBe(true);
    });

    it('程式的入口都接到同一個判斷', () => {
      const terminate = code(read('lib/case-ledger/terminate.ts'));
      expect(terminate).toMatch(/export async function readTermination\([\s\S]*?org\.case_move_out\(/);
      expect(terminate).toMatch(/export async function getTerminationDate\([\s\S]*?readTermination\(/);
      expect(terminate).toMatch(/export async function terminateCasePeriods\([\s\S]*?readTermination\(/);
      // 結算與結束此案件共用的攔截
      expect(code(read('lib/case-ledger/pending-cancellation.ts'))).toMatch(/readTermination\(/);
      expect(code(read('lib/case-settlement/record.ts'))).toMatch(/periodsCloseBlocker\(/);
      expect(code(read('lib/case-store/case-release.ts'))).toMatch(/periodsCloseBlocker\(/);
      // 結案事件的來源
      expect(code(read('lib/case-end-source/index.ts'))).toMatch(/org\.case_move_out_end_source\(/);
    });

    it('偵測規則本身有效', () => {
      expect(EVENT_NAME.test(`WHERE e.type = 'move_out_started' ORDER BY e.id DESC`)).toBe(true);
      expect(EVENT_NAME.test(`type IN ('move_out_started', 'move_out_cancelled')`)).toBe(true);
      expect(PAYLOAD_READ.test('const date = payload.terminationDate;')).toBe(true);
      expect(PAYLOAD_READ.test(`SELECT payload->>'endReason' FROM org.case_events`)).toBe(true);
      expect(PAYLOAD_READ.test('const { terminationDate } = meta;')).toBe(false);
      expect(NOTICE_READ.test('const notice = await effectiveNoticeOf(tx, caseId);')).toBe(true);
      expect(EVENT_NAME.test(code(`// 讀 move_out_started\nconst x = 1;`))).toBe(false);
    });
  });
});
