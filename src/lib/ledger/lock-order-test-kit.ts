import ts from 'typescript';

// 上鎖順序守門（lock-order.guard.test.ts）的檢查邏輯（#1784）。只給測試用。
//
// 吃「檔名 → 原始碼」，回問題清單。不讀磁碟，所以守門測試能用假的原始碼確認它真的抓得到
// 「沒登記的鎖」與「順序反過來」。用 TypeScript 的語法樹看，不用整檔的文字先後：同一個檔有兩個函式時，
// 第一個函式先鎖案件，不能替第二個函式擔保。
//
// 什麼算「鎖住押金台帳列」：會和 FOR UPDATE 衝突的都算，也就是所有會取列鎖的 SQL。
// - SELECT … FOR UPDATE、FOR NO KEY UPDATE、FOR SHARE、FOR KEY SHARE（FOR … OF 別名 只列別的表時不算）。
// - UPDATE、DELETE、MERGE，以及 INSERT … ON CONFLICT … DO UPDATE。
// - LOCK TABLE。
// 單純 INSERT 不算：新的一列還沒有別的交易看得到。
//
// 什麼算「鎖住案件」：呼叫 lockCase 或 lockReceiptCase，或自己寫 SELECT … FROM org.cases … FOR UPDATE／FOR NO KEY UPDATE。
// FOR SHARE 與 FOR KEY SHARE 不算：後者和 lockCase 不互斥，前者之後還要升級，會互等。
//
// 帶引號的識別字（"org"."deposit_ledgers"）和不帶的算同一張表。
//
// 這是防失手的輔助，不是證明。看不到的：
// - 執行時走哪一條路。這裡只比原始碼的文字先後：案件鎖寫在條件式、迴圈、提早 return 之後或回呼裡而可能被略過時，照樣通過。
//   所以每個鎖押金台帳的入口必須另外登記一項真實 PostgreSQL 的執行測試（runtimeTest），由那項測試確認交易真的先在案件這一關等。
// - 表名由參數帶入或用字串拼出來的 SQL。
// - 資料庫函式與觸發器裡的鎖。migration 裡目前沒有鎖押金台帳列的函式。

/** 執行測試：檔名（相對於 src/，必須是 .pg.test.ts）與那一項測試名稱的開頭。 */
export interface RuntimeTest {
  file: string;
  title: string;
}

/** 案件由誰鎖。 */
export type CaseLock =
  /** 這個檔的每個函式自己先鎖案件。鎖押金台帳的入口必須登記 runtimeTest。 */
  | { by: 'self'; runtimeTest?: RuntimeTest }
  /** 由呼叫端鎖。fn 是這個檔匯出的函式，callers 是每個呼叫它的檔與那裡由誰鎖。沒列到的呼叫端會被抓到。 */
  | { by: 'caller'; fn: string; callers: Record<string, CaseLock> };

export interface LockRegistry {
  /** 寫分錄的檔（呼叫 postJournal 或 reverseJournal）。 */
  journalWriters: Record<string, CaseLock>;
  /** 會鎖住押金台帳列的檔。 */
  depositLedgerLockers: Record<string, CaseLock>;
}

const ROW_LOCK = /\bFOR\s+(NO\s+KEY\s+UPDATE|UPDATE|KEY\s+SHARE|SHARE)\b(?:\s+OF\s+([\w.]+(?:\s*,\s*[\w.]+)*))?/gi;
const NOT_ALIAS = new Set(['where', 'join', 'on', 'left', 'right', 'inner', 'cross', 'full', 'natural', 'for', 'order', 'group', 'limit', 'set', 'using', 'union', 'returning', 'offset', 'having', 'window', 'fetch']);

/** 拿掉識別字的引號。一般字串裡引號前有反斜線，一起拿掉。 */
const unquote = (sql: string): string => sql.replace(/\\?"/g, '');

/** 這段 SQL 裡，table 的列有沒有被 strengths 其中一種 FOR 子句鎖住。 */
function rowLocked(quoted: string, table: string, strengths: readonly string[]): boolean {
  const sql = unquote(quoted);
  const mentions = [...sql.matchAll(new RegExp(`\\b(?:org\\.)?${table}\\b(?:\\s+(?:AS\\s+)?(\\w+))?`, 'gi'))];
  if (mentions.length === 0) return false;
  const names = new Set([table, ...mentions.map((m) => m[1]?.toLowerCase()).filter((a): a is string => a !== undefined && !NOT_ALIAS.has(a))]);
  return [...sql.matchAll(ROW_LOCK)].some((m) => {
    if (!strengths.includes(m[1].toUpperCase().replace(/\s+/g, ' '))) return false;
    // 沒寫 OF 時鎖住 FROM 裡的每一張表
    return m[2] === undefined || m[2].split(',').some((name) => names.has(name.trim().replace(/^org\./, '').toLowerCase()));
  });
}

/** 這段 SQL 會不會鎖住既有的押金台帳列。 */
export function locksDepositLedger(quoted: string): boolean {
  const sql = unquote(quoted);
  if (rowLocked(sql, 'deposit_ledgers', ['UPDATE', 'NO KEY UPDATE', 'SHARE', 'KEY SHARE'])) return true;
  const table = '(?:ONLY\\s+)?(?:org\\.)?deposit_ledgers\\b';
  return [
    new RegExp(`\\bUPDATE\\s+${table}`, 'i'),
    new RegExp(`\\bDELETE\\s+FROM\\s+${table}`, 'i'),
    new RegExp(`\\bMERGE\\s+INTO\\s+${table}`, 'i'),
    new RegExp(`\\bLOCK\\s+(?:TABLE\\s+)?${table}`, 'i'),
    new RegExp(`\\bINSERT\\s+INTO\\s+${table}[\\s\\S]*\\bON\\s+CONFLICT\\b[\\s\\S]*\\bDO\\s+UPDATE\\b`, 'i'),
  ].some((pattern) => pattern.test(sql));
}

/** 這段 SQL 會不會鎖住案件列，強度足以和 lockCase 互斥。 */
export const locksCase = (sql: string): boolean => rowLocked(sql, 'cases', ['UPDATE', 'NO KEY UPDATE']);

type Mark = { at: number; line: number; what: 'case' | 'deposit' | `call:${string}` };
interface Scope {
  /** 最外層函式的名稱。寫在函式外面的（模組層的常數）是 null。 */
  name: string | null;
  marks: Mark[];
}

const isText = (node: ts.Node): boolean => ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node) || ts.isTemplateExpression(node);
const isConcat = (node: ts.Node): boolean => ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken;

function nameOf(node: ts.Node): string {
  if ((ts.isFunctionDeclaration(node) || ts.isMethodDeclaration(node)) && node.name) return node.name.getText();
  if (node.parent && ts.isVariableDeclaration(node.parent)) return node.parent.name.getText();
  return '（沒有名稱的函式）';
}

/** 每個最外層函式裡，鎖案件、鎖押金台帳與函式呼叫各出現在哪裡（依原始碼的先後）。註解不算。 */
export function scanLocks(source: string): Scope[] {
  const file = ts.createSourceFile('x.tsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const outside: Scope = { name: null, marks: [] };
  const scopes: Scope[] = [outside];
  const visit = (node: ts.Node, scope: Scope): void => {
    const mark = (what: Mark['what']) => scope.marks.push({ at: node.getStart(), line: file.getLineAndCharacterOfPosition(node.getStart()).line + 1, what });
    if (ts.isImportDeclaration(node)) return;
    if (ts.isFunctionLike(node) && scope === outside) {
      const inner: Scope = { name: nameOf(node), marks: [] };
      scopes.push(inner);
      ts.forEachChild(node, (child) => visit(child, inner));
      return;
    }
    if (ts.isCallExpression(node)) {
      const callee = ts.isPropertyAccessExpression(node.expression) ? node.expression.name.text : ts.isIdentifier(node.expression) ? node.expression.text : null;
      if (callee !== null) mark(callee === 'lockCase' || callee === 'lockReceiptCase' ? 'case' : `call:${callee}`);
    }
    // 整段看：含 ${} 裡的字串，以及用 + 接起來的字串（FOR UPDATE 常寫在另一段）
    if (isText(node) || isConcat(node)) {
      const sql = node.getText();
      if (locksDepositLedger(sql)) mark('deposit');
      if (locksCase(sql)) mark('case');
      if (!ts.isTemplateExpression(node) && !isConcat(node)) return;
      // 裡面還可能有函式呼叫。字串已經看過，不重複算
      const inside = (child: ts.Node): void => {
        if (isText(child) || isConcat(child)) ts.forEachChild(child, inside);
        else visit(child, scope);
      };
      ts.forEachChild(node, inside);
      return;
    }
    ts.forEachChild(node, (child) => visit(child, scope));
  };
  visit(file, outside);
  for (const scope of scopes) scope.marks.sort((a, b) => a.at - b.at);
  return scopes;
}

const JOURNAL_CALLS = ['call:postJournal', 'call:reverseJournal'];

/** 函式裡每一個 target 之前都要先鎖案件。 */
function orderProblems(file: string, scopes: Scope[], isTarget: (what: string) => boolean, targetName: string): string[] {
  const problems: string[] = [];
  let found = false;
  for (const scope of scopes) {
    const target = scope.marks.find((m) => isTarget(m.what));
    if (!target) continue;
    found = true;
    const where = `${file}:${target.line}`;
    if (scope.name === null) {
      problems.push(`${where}：${targetName}寫在函式外面，看不出什麼時候執行。把 SQL 寫在使用它的函式裡`);
      continue;
    }
    const lock = scope.marks.find((m) => m.what === 'case');
    if (!lock) problems.push(`${where}：${scope.name} ${targetName}，但沒有先鎖案件`);
    else if (lock.at > target.at) problems.push(`${where}：${scope.name} 鎖案件必須在${targetName}之前`);
  }
  return found ? problems : [`${file}：登記過期，沒有${targetName}`];
}

/**
 * 檢查全部原始碼。沒有問題時回空陣列。
 * files 只放正式程式（不含測試），tests 放測試檔（找登記的執行測試）。鍵是相對於 src/ 的路徑。
 */
export function lockOrderProblems(files: Record<string, string>, registry: LockRegistry, tests: Record<string, string> = {}): string[] {
  const scans = new Map<string, Scope[]>();
  const scan = (file: string): Scope[] => {
    let scopes = scans.get(file);
    if (!scopes) scans.set(file, (scopes = scanLocks(files[file] ?? '')));
    return scopes;
  };
  const uses = (file: string, isTarget: (what: string) => boolean) => scan(file).some((s) => s.marks.some((m) => isTarget(m.what)));
  /** 先用文字挑出可能的檔再解析語法樹：整個 src/ 都解析要好幾秒。 */
  const candidates = (word: RegExp) => Object.keys(files).filter((f) => word.test(files[f]));
  const problems: string[] = [];

  /** 鎖押金台帳的入口（自己鎖案件的那一層）必須登記一項存在的執行測試。 */
  const runtimeProblems = (file: string, test: RuntimeTest | undefined): string[] => {
    if (!test) return [`${file}：鎖押金台帳的入口沒有登記執行測試（真實 PostgreSQL，確認先在案件這一關等）`];
    if (!test.file.endsWith('.pg.test.ts') || !(test.file in tests)) return [`${file}：登記的執行測試 ${test.file} 不存在，或不是 .pg.test.ts`];
    return tests[test.file].includes(test.title) ? [] : [`${file}：登記的執行測試 ${test.file} 裡找不到「${test.title}」`];
  };

  const check = (file: string, lock: CaseLock, isTarget: (what: string) => boolean, targetName: string, needsRuntimeTest: boolean): void => {
    if (!(file in files)) {
      problems.push(`${file}：登記過期，檔案不存在`);
      return;
    }
    if (lock.by === 'self') {
      problems.push(...orderProblems(file, scan(file), isTarget, targetName));
      if (needsRuntimeTest) problems.push(...runtimeProblems(file, lock.runtimeTest));
      return;
    }
    if (!uses(file, isTarget)) problems.push(`${file}：登記過期，沒有${targetName}`);
    const isCall = (what: string) => what === `call:${lock.fn}`;
    const callers = candidates(new RegExp(`\\b${lock.fn}\\b`)).filter((f) => f !== file && uses(f, isCall));
    for (const caller of callers) if (!(caller in lock.callers)) problems.push(`${caller}：呼叫 ${lock.fn}，沒有登記案件由誰鎖`);
    for (const [caller, next] of Object.entries(lock.callers)) check(caller, next, isCall, `呼叫 ${lock.fn}`, needsRuntimeTest);
  };

  const isJournal = (what: string) => JOURNAL_CALLS.includes(what);
  const isDeposit = (what: string) => what === 'deposit';
  const writers = candidates(/\b(postJournal|reverseJournal)\b/).filter((f) => f.startsWith('lib/ledger/') && f !== 'lib/ledger/post.ts' && uses(f, isJournal));
  for (const f of writers) if (!(f in registry.journalWriters)) problems.push(`${f}：新的寫分錄入口，沒有登記案件由誰鎖`);
  const lockers = candidates(/\bdeposit_ledgers\b/).filter((f) => uses(f, isDeposit));
  for (const f of lockers) if (!(f in registry.depositLedgerLockers)) problems.push(`${f}：新的押金台帳鎖，沒有登記案件由誰鎖`);

  for (const [file, lock] of Object.entries(registry.journalWriters)) check(file, lock, isJournal, '寫分錄', false);
  for (const [file, lock] of Object.entries(registry.depositLedgerLockers)) check(file, lock, isDeposit, '鎖押金台帳', true);
  return [...new Set(problems)];
}
