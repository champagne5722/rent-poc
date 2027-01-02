import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { describe, expect, it } from 'vitest';

// 守門：應用程式問「我在這件案件是什麼關係」時，和資料庫的讀取政策用同一個判斷（migration 0610）。
//
// 直接查 org.case_members、用當事人編號當條件，只看得到「有沒有這一列、期間有沒有效」，
// 看不到「這一列現在算不算數」（靠在職身分才有的列，當事人離開組織後不算數）。
// 所以這類查詢必須改用資料庫函式：
//   - 讀目前身分的關係：org.case_relations_of_current_party（src/lib/cases/member-live-sql.ts 的 LIVE_RELATIONS_OF_CURRENT_PARTY_SQL）
//   - 讀指定當事人的關係：同檔的 LIVE_RELATIONS_OF_PARTY_SQL
//   - 成員寫入的入口：org.lock_case_relations_of_current_party
//   - 清單類的查詢：在條件裡加 org.case_member_live（同檔的 memberLiveSql）
// 確定不需要時，在 REVIEWED 登記並寫理由。不需要資料庫。

const SRC = join(__dirname, '..', '..'); // src/
const rel = (path: string) => relative(SRC, path).split(sep).join('/');

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === 'node_modules' ? [] : sourceFiles(path);
    return /\.(ts|tsx)$/.test(name) ? [path] : [];
  });
}

/** 測試與測試用的資料準備不算：它們直接寫入與觀察資料表。 */
const isTestCode = (path: string) => /\.test\.tsx?$|-suite\.ts$|-kit\.ts$|test-(harness|support|parties|cases)\.ts$|\/rls-cases\/|\/demo-seed\//.test(path);

/** 一句 SQL 裡，查成員表而且拿當事人編號（參數或目前身分）當條件。 */
const READS_MEMBERS = /\borg\.case_members\b/;
const BY_PARTY = /\bparty_id\s*=\s*(\$\d+|current_setting\('app\.party_id', true\))/;
const USES_RULE = /case_member_live|memberLiveSql|case_relations_of_current_party/;

/** 讀過、確認不需要的查詢。鍵是「檔案路徑」，值是理由。同一個檔有新的查詢時仍會被下面的數量檢查擋下。 */
const REVIEWED: Record<string, { count: number; reason: string }> = {
  'lib/contracts/send-check.ts': { count: 1, reason: '查的是「選通知方式的人是不是目前的委託人」。委託人本人就是當事人，不靠任何組織的成員資格' },
  'lib/case-store/commands.ts': { count: 1, reason: '更正承租人 Email 時，找續約案件裡同一位承租人的成員列一起更正。對象是被更正的人，不是在問呼叫者的關係；在經手的組織內執行' },
  'lib/case-store/mandate-link.ts': { count: 1, reason: '新的委託連到既有的代管租賃時，比對出租人是不是這位委託人。代管租賃的出租人本人就是當事人；在經手的組織內執行' },
  'lib/case-store/repository.ts': { count: 1, reason: '剛加進來的那一列成員的編號（新增與更正的回應用它，#1783）。對象是被加的人，不是在問呼叫者的關係；在經手的組織內執行' },
};

interface Hit {
  file: string;
  statements: number;
}

/** 檔案裡的每一段樣板字串或字串常值當成一句 SQL 看。 */
function unruledStatements(source: string): number {
  const literals = source.match(/`[^`]*`|'(?:[^'\\\n]|\\.)*'/g) ?? [];
  return literals.filter((sql) => READS_MEMBERS.test(sql) && BY_PARTY.test(sql) && !USES_RULE.test(sql)).length;
}

function scan(): Hit[] {
  return sourceFiles(SRC)
    .filter((f) => !isTestCode(rel(f)))
    .map((f) => ({ file: rel(f), statements: unruledStatements(readFileSync(f, 'utf8')) }))
    .filter((h) => h.statements > 0);
}

describe('應用程式查自己的案件成員關係', () => {
  it('有掃到 src 底下的檔案，而且認得出這種查詢', () => {
    expect(sourceFiles(SRC).length).toBeGreaterThan(500);
    expect(unruledStatements("x(`SELECT relation FROM org.case_members WHERE case_id = $1 AND party_id = $2`)")).toBe(1);
    expect(unruledStatements("x(`SELECT 1 FROM org.case_members m WHERE m.party_id = current_setting('app.party_id', true)`)")).toBe(1);
    expect(unruledStatements("x(`SELECT 1 FROM org.case_members m WHERE m.party_id = $1 AND org.case_member_live(m.org_id)`)")).toBe(0);
    expect(unruledStatements("x(`SELECT 1 FROM org.case_members m WHERE m.party_id = $1 AND ${memberLiveSql('m')}`)")).toBe(0);
    expect(unruledStatements("x(`SELECT m.id FROM org.case_members m WHERE m.case_id = $1`)")).toBe(0);
  });

  it('都經過資料庫的同一個判斷，或登記了不需要的理由', () => {
    const offenders = scan()
      .filter((h) => (REVIEWED[h.file]?.count ?? 0) !== h.statements)
      .map((h) => `${h.file}（${h.statements} 句）`);
    // 修法見檔頭。確定不需要時在 REVIEWED 登記檔案、句數與理由
    expect(offenders).toEqual([]);
  });

  it('登記的每一筆都還在（查詢拿掉時一起刪登記）', () => {
    const found = new Map(scan().map((h) => [h.file, h.statements]));
    expect(Object.keys(REVIEWED).filter((k) => found.get(k) !== REVIEWED[k].count)).toEqual([]);
  });
});
