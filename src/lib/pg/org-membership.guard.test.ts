import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { describe, expect, it } from 'vitest';

// 守門：組織成員的動作一定在動資料的那個交易裡確認成員資格（議題 #1789）。
//
// 確認只做在一處：withTx 的開頭（control.hold_org_membership，migration 0610）。條件是 org 脈絡帶 partyId，而且沒有寫 membership 的例外。
// 所以新的入口有四種方式會漏掉它，這裡各擋一種。做不到時在對應的表登記檔案、次數與理由，審查時逐筆看：
//   1. 開 org 脈絡時不帶 partyId，也不是系統工作。
//   2. 寫 membership 的例外。
//   3. 在交易中途自己換組織、換當事人（set_config）。
//   4. 不經 withTx，自己拿資料庫連線。
// 系統工作（system: true）沒有人在操作，也逐檔登記，避免把人的動作寫成系統工作。不需要資料庫。

const SRC = join(__dirname, '..', '..'); // src/
const rel = (path: string) => relative(SRC, path).split(sep).join('/');

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === 'node_modules' ? [] : sourceFiles(path);
    return /\.(ts|tsx)$/.test(name) ? [path] : [];
  });
}

/** 測試與測試用的資料準備不算。demo-seed 會在正式的 repo 執行，照算。 */
const isTestCode = (path: string) => /\.test\.tsx?$|\.walk\.ts$|-suite\.ts$|-kit\.ts$|test-(harness|support|parties|cases|env)\.ts$|with-tx-contract\.ts$|\/rls-cases\//.test(path);

/** 去掉註解，註解裡的範例不算。 */
const code = (source: string) => source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`])\/\/.*$/gm, '$1');

type Registry = Record<string, { count: number; reason: string }>;

interface Rule {
  title: string;
  fix: string;
  count: (source: string) => number;
  registered: Registry;
}

/** 開 org 脈絡的物件常值。型別宣告用分號，交易物件（有 query）不是脈絡，都不算。 */
const orgContexts = (source: string): string[] => (source.match(/\{[^{};]*\bkind: 'org'[^{};]*\}/g) ?? []).filter((o) => /[{,]\s*orgId\b/.test(o) && !/\bquery:/.test(o));
const matches = (source: string, pattern: RegExp) => source.match(pattern)?.length ?? 0;

const RULES: Rule[] = [
  {
    title: '開 org 脈絡時帶 partyId，或登記沒有人在操作的理由',
    fix: '把動作的人的 partyId 帶進去（route 用 inOrgTx 或 toDbContext(rc)）',
    count: (s) => orgContexts(s).filter((o) => !/\bpartyId\b/.test(o) && !/\bsystem: true\b/.test(o)).length,
    registered: {
      'lib/audit/anchor/verify-audit.ts': { count: 1, reason: '平台的稽核鏈驗證指令，逐組織讀，沒有人在操作' },
      'lib/auth/account-service.ts': { count: 1, reason: '不是脈絡，是登入時列出的身分選項' },
      'lib/auth/login-flow.ts': { count: 1, reason: '不是脈絡，是解析出來的請求身分（帶 partyId，由 base 展開）' },
      'lib/auth/session-service.ts': { count: 1, reason: '不是脈絡，是 session 記的身分' },
      'lib/demo-seed/mock-data/seed/proxy-requests.ts': { count: 1, reason: '示範資料：模擬補送排程' },
      'lib/inquiries/submit.ts': { count: 2, reason: '房客從前台送詢問，對方不是組織的成員，由資料庫函式限定只寫這一筆詢問' },
      'lib/inquiries/viewing.ts': { count: 1, reason: '沒有登入的承租人從信件連結確認看屋時間之後，收掉沒寄出的信' },
      'lib/proxy-requests/resubmit-after-decision.ts': { count: 2, reason: '核對通過後立刻補送代辦申請，和排程同一種脈絡；資料庫函式只收沒有成員身分的脈絡' },
    },
  },
  {
    title: '系統工作逐檔登記',
    fix: '有人在操作的動作帶 partyId，不得寫成系統工作',
    count: (s) => orgContexts(s).filter((o) => /\bsystem: true\b/.test(o)).length,
    registered: {
      'lib/jobs/scan-timers.ts': { count: 2, reason: '排程：逐組織掃描與觸發，沒有人在操作' },
      'lib/notifications/dispatch.ts': { count: 2, reason: '通知的派送排程與提交後立刻派送，寄出的內容在動作的交易裡已經寫定' },
      'lib/paper-signing/scan-reader.ts': { count: 1, reason: '沒有登入的簽署人從連結讀紙本掃描，由連結的代碼決定讀得到哪一份' },
      'lib/signing-module/module.ts': { count: 4, reason: '簽署的派送排程、補查與服務商回報，沒有人在操作；另一處是把系統工作帶上標的' },
      'lib/sublease-consent-delivery/dispatch.ts': { count: 1, reason: '同意書送達的派送排程，沒有人在操作' },
    },
  },
  {
    title: '不照一般方式確認成員資格的交易逐檔登記',
    fix: '拿掉 membership，讓 withTx 照一般方式確認',
    count: (s) => matches(s, /\bmembership: '(managing|joining|session|settling)'/g),
    registered: {
      'lib/auth/login-flow.ts': { count: 1, reason: 'joining：登入時接受邀請，成員資格在這個交易裡建立' },
      'lib/auth/session-service.ts': { count: 1, reason: 'session：登入、登出與拒絕失效身分的紀錄，不讀寫組織的資料' },
      'lib/demo-seed/mock-data/seed/accounts-orgs.ts': { count: 2, reason: 'joining：示範資料接受邀請' },
      'lib/org-route.ts': { count: 1, reason: 'managing：移除成員與改角色，仍然確認，只是先鎖全部管理員' },
      'lib/orgs/onboarding.ts': { count: 2, reason: 'joining：建組織，第一位管理員的成員資格在這個交易裡建立' },
      'lib/proxy-requests/confirm.ts': { count: 1, reason: 'joining：屋主確認代辦申請，組織與成員資格在這個交易裡建立' },
      'lib/signing-module/module.ts': { count: 1, reason: 'settling：發起的交易已確認並提交、服務商可能已呼叫，之後只記結果與收尾' },
    },
  },
  {
    title: '交易中途換組織或換當事人逐檔登記',
    fix: '用 withCaseHandlerTx 或 withCaseMemberTx',
    count: (s) => matches(s, /set_config\('app\.(org_id|party_id|actor_org_id|actor_case_id)'/g),
    registered: {
      'lib/case-store/handler-tx.ts': { count: 3, reason: 'withCaseHandlerTx 本身：交易開頭已確認成員資格，再切到案件所在的組織' },
      'lib/case-store/member-tx.ts': { count: 1, reason: 'withCaseMemberTx 本身：org.lock_case_relations_of_current_party 已確認並握住成員資格' },
      'lib/proxy-requests/resubmit.ts': { count: 1, reason: '排程補送代辦申請：行為者是申請的代辦帳號，由資料庫查出，沒有人在操作' },
    },
  },
  {
    title: '不經 withTx 拿資料庫連線逐檔登記',
    fix: '用 withTx',
    count: (s) => matches(s, /\bgetPgPool\(|\bnew (pg\.)?(Pool|Client)\(|\.connect\(\)|\bpgDriver\(|\bcreateWithTx\(/g),
    registered: {
      'lib/pg/database.ts': { count: 3, reason: 'withTx 本身' },
      'lib/pg/drivers.ts': { count: 4, reason: 'withTx 的連線池；scripts 只用它關閉連線' },
      'lib/pg/with-tx.ts': { count: 1, reason: 'withTx 本身' },
    },
  },
];

const files = sourceFiles(SRC).map(rel).filter((f) => !isTestCode(f)).map((file) => ({ file, source: code(readFileSync(join(SRC, file), 'utf8')) }));

describe('組織成員的動作一定在動資料的交易裡確認成員資格', () => {
  it('掃得到正式的入口', () => {
    expect(files.length).toBeGreaterThan(500);
    expect(files.some((f) => f.file === 'lib/org-route.ts')).toBe(true);
  });

  for (const rule of RULES) {
    it(rule.title, () => {
      const found = Object.fromEntries(files.map((f) => [f.file, rule.count(f.source)] as const).filter(([, n]) => n > 0));
      const registered = Object.fromEntries(Object.entries(rule.registered).map(([file, r]) => [file, r.count]));
      expect(found, `多出來的先修（${rule.fix}）；確定不需要才登記並寫理由。少掉的刪登記`).toEqual(registered);
      for (const [file, r] of Object.entries(rule.registered)) expect(r.reason.length, file).toBeGreaterThan(8);
    });
  }

  it('守門認得出每一種漏法（自我檢查）', () => {
    const bad = [
      `withTx({ kind: 'org', orgId }, fn)`,
      `withTx({ kind: 'org', orgId, system: true }, fn)`,
      `withTx({ kind: 'org', orgId, partyId, membership: 'settling' }, fn)`,
      "tx.query(`SELECT set_config('app.org_id', $1, true)`)",
      `const c = await pool.connect()`,
    ];
    for (const [i, source] of bad.entries()) expect(RULES[i].count(code(source)), source).toBe(1);
    const good = `withTx({ kind: 'org', orgId, partyId }, fn) // { kind: 'org', orgId }`;
    expect(RULES.map((r) => r.count(code(good)))).toEqual([0, 0, 0, 0, 0]);
  });
});
