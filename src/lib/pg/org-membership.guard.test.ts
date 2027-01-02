import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';
import { describe, expect, it } from 'vitest';

// 守門：人員身分動資料只有一個入口，不確認成員資格的交易都看得出是誰開的（議題 #1789）。
//
// 擋的主體是型別，不是這個檔：正式程式的 withTx（database.ts）只收「帶當事人與角色的人員脈絡」與「明確的入口開出的脈絡」，
// 自己寫的常值、轉交、別名都編不過（tx-entry-types.guard.test.ts 實際編給你看），執行期也再檢查一次（with-tx-contract.ts）。
// 這裡只做型別做不到的三件事，都用識別字與 import 判斷，不看物件常值長什麼樣子：
//   1. 明確的入口（不確認成員資格）在哪些檔案被用到：逐檔登記理由，審查時逐筆看。有人在操作的動作不得用。
//   2. 繞過型別的寫法：把東西轉型成交易脈絡、在交易中途自己換組織或當事人、不經 withTx 拿連線。
//   3. 測試用的寬鬆入口（test-tx.ts、createWithTx）不得被正式程式引用。「測試檔」只看檔名，所以另外檢查正式程式沒有引用任何測試檔：
//      檔名像測試的共用程式一旦被正式程式引用，這條就會失敗，不會因為檔名而整類略過。
// 不需要資料庫。

const SRC = join(__dirname, '..', '..'); // src/
const rel = (path: string) => relative(SRC, path).split(sep).join('/');

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === 'node_modules' ? [] : sourceFiles(path);
    return /\.(ts|tsx)$/.test(name) ? [path] : [];
  });
}

/** 測試與測試用的資料準備。demo-seed 會在正式的 repo 執行，不算測試。 */
const isTestCode = (path: string) => /\.test\.tsx?$|\.walk\.ts$|-suite\.ts$|-kit\.ts$|test-(harness|support|parties|cases|env|tx)\.ts$|with-tx-contract\.ts$|\/rls-cases\/|\/rls-cases\.ts$/.test(path);

/** 去掉註解，註解裡的範例不算。 */
const code = (source: string) => source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`])\/\/.*$/gm, '$1');

type Registry = Record<string, { count: number; reason: string }>;

interface Rule {
  title: string;
  fix: string;
  count: (source: string) => number;
  registered: Registry;
}

const matches = (source: string, pattern: RegExp) => source.match(pattern)?.length ?? 0;
/** 識別字出現的次數（含 import 那一次）：存成別名、傳給別的函式，也都要先寫出這個名字。 */
const uses = (name: string) => (s: string) => matches(s, new RegExp(`\\b${name}\\b`, 'g'));

const RULES: Rule[] = [
  {
    title: '系統工作的入口（systemWork）逐檔登記',
    fix: '有人在操作的動作用人員脈絡（toDbContext(rc)、memberContext(actor)），不得寫成系統工作',
    count: uses('systemWork'),
    registered: {
      'lib/jobs/scan-timers.ts': { count: 3, reason: '排程：逐組織掃描與觸發，沒有人在操作' },
      'lib/notifications/dispatch.ts': { count: 3, reason: '通知的派送排程與提交後立刻派送，寄出的內容在動作的交易裡已經寫定' },
      'lib/paper-signing/scan-reader.ts': { count: 2, reason: '沒有登入的簽署人從連結讀紙本掃描，由連結的代碼決定讀得到哪一份' },
      'lib/pg/with-tx.ts': { count: 1, reason: '明確的入口本身，定義在這個檔' },
      'lib/signing-module/module.ts': { count: 6, reason: '簽署的派送排程、補查與服務商回報，沒有人在操作；另一處是把系統工作帶上標的' },
      'lib/sublease-consent-delivery/dispatch.ts': { count: 2, reason: '同意書送達的派送排程，沒有人在操作' },
    },
  },
  {
    title: '沒有人員身分的組織範圍工作的入口（unattendedOrg）逐檔登記',
    fix: '有人登入在操作時用人員脈絡',
    count: uses('unattendedOrg'),
    registered: {
      'lib/audit/anchor/verify-audit.ts': { count: 2, reason: '平台的稽核鏈驗證指令，逐組織讀，沒有人在操作' },
      'lib/demo-seed/mock-data/seed/proxy-requests.ts': { count: 2, reason: '示範資料：模擬補送排程' },
      'lib/inquiries/submit.ts': { count: 3, reason: '房客從前台送詢問，對方不是組織的成員，由資料庫函式限定只寫這一筆詢問' },
      'lib/inquiries/viewing.ts': { count: 2, reason: '沒有登入的承租人從信件連結確認看屋時間之後，收掉沒寄出的信' },
      'lib/pg/with-tx.ts': { count: 1, reason: '明確的入口本身，定義在這個檔' },
      'lib/proxy-requests/resubmit-after-decision.ts': { count: 3, reason: '核對通過後立刻補送代辦申請，和排程同一種脈絡；資料庫函式只收沒有成員身分的脈絡' },
    },
  },
  {
    title: '加入的入口（joiningOrg）逐檔登記',
    fix: '已經是成員的人用人員脈絡',
    count: uses('joiningOrg'),
    registered: {
      'lib/auth/login-flow.ts': { count: 2, reason: '登入時接受邀請，成員資格在這個交易裡建立' },
      'lib/demo-seed/mock-data/seed/accounts-orgs.ts': { count: 3, reason: '示範資料：帳號接受邀請加入組織' },
      'lib/orgs/onboarding.ts': { count: 3, reason: '建組織，第一位管理員的成員資格在這個交易裡建立' },
      'lib/pg/with-tx.ts': { count: 1, reason: '明確的入口本身，定義在這個檔' },
      'lib/proxy-requests/confirm.ts': { count: 2, reason: '屋主確認代辦申請，組織與成員資格在這個交易裡建立' },
    },
  },
  {
    title: '登入紀錄的入口（ownSession）逐檔登記',
    fix: '讀寫組織資料的動作用人員脈絡',
    count: uses('ownSession'),
    registered: {
      'lib/auth/session-service.ts': { count: 2, reason: '登入、登出與拒絕失效身分的紀錄，不讀寫組織的資料' },
      'lib/pg/with-tx.ts': { count: 1, reason: '明確的入口本身，定義在這個檔' },
    },
  },
  {
    title: '已成立的工作的入口（settledWork）逐檔登記',
    fix: '動作的第一個交易一律用人員脈絡；只有它提交之後的結果寫回與收尾才用這個入口',
    count: uses('settledWork'),
    registered: {
      'app/api/cases/[id]/repairs/export/route.ts': { count: 2, reason: '修繕匯出：準備紀錄提交、信已交給寄信服務之後，記下寄送結果' },
      'lib/mandate-requests/flows.ts': { count: 2, reason: '屋主確認代填資料提交之後，把他同意轉送的那一份謄本送核對' },
      'lib/pg/with-tx.ts': { count: 1, reason: '明確的入口本身，定義在這個檔' },
      'lib/proxy-requests/confirm.ts': { count: 2, reason: '代辦確認成立之後，記下謄本沒有轉成的結果' },
      'lib/signing-module/module.ts': { count: 2, reason: '送簽、撤回、重寄、補抓文件排入並提交之後：認領、服務商回報、結果寫回與收尾' },
    },
  },
  {
    title: '成員管理的交易（membership: managing）逐檔登記',
    fix: '只有移除成員與改角色用；它仍然確認成員資格與角色',
    count: (s) => matches(s, /\bmembership: 'managing'/g),
    registered: {
      'lib/org-route.ts': { count: 1, reason: '移除成員與改角色，先鎖全部管理員再確認' },
    },
  },
  {
    title: '不得把東西轉型成交易脈絡',
    fix: '用人員脈絡或明確的入口',
    count: (s) => matches(s, /\bas\s+(unknown\s+as\s+)?(Loose)?(Db|Org|Member|System|Unattended|UnverifiedMember)Context\b/g),
    registered: {
      'lib/pg/with-tx.ts': { count: 6, reason: '明確的入口本身：只有這裡能把常值標成入口開出來的脈絡' },
    },
  },
  {
    title: '交易中途換組織或換當事人逐檔登記',
    fix: '用 withCaseHandlerTx 或 withCaseMemberTx',
    count: (s) => matches(s, /set_config\('app\.(org_id|home_org_id|party_id|actor_org_id|actor_case_id|system_task)'/g),
    registered: {
      'lib/case-store/handler-tx.ts': { count: 3, reason: 'withCaseHandlerTx 本身：交易開頭已確認成員資格，再切到案件所在的組織' },
      'lib/case-store/member-tx.ts': { count: 1, reason: 'withCaseMemberTx 本身：org.lock_case_relations_of_current_party 已確認並握住成員資格' },
      'lib/proxy-requests/resubmit.ts': { count: 1, reason: '排程補送代辦申請：行為者是申請的代辦帳號，由資料庫查出，沒有人在操作' },
    },
  },
  {
    title: '不經 withTx 拿資料庫連線、或拿測試用的寬鬆入口，逐檔登記',
    fix: '用 database.ts 的 withTx',
    count: (s) => matches(s, /\bgetPgPool\(|\bnew (pg\.)?(Pool|Client)\(|\.connect\(\)|\bpgDriver\(|\bcreateWithTx\b|\bcurrentTxDriver\b|\bLoose(Db|Org)Context\b/g),
    registered: {
      'lib/pg/database.ts': { count: 6, reason: 'withTx 本身：連線池與目前的驅動' },
      'lib/pg/drivers.ts': { count: 4, reason: 'withTx 的連線池；scripts 只用它關閉連線' },
      'lib/pg/with-tx.ts': { count: 9, reason: 'withTx 本身與寬鬆脈絡的型別定義' },
    },
  },
];

const files = sourceFiles(SRC).map(rel).filter((f) => !isTestCode(f)).map((file) => ({ file, source: code(readFileSync(join(SRC, file), 'utf8')) }));

describe('人員身分動資料只有一個入口，不確認成員資格的交易逐檔登記', () => {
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

  it('正式程式沒有引用任何測試檔（含測試用的寬鬆入口 test-tx.ts）', () => {
    const offenders: string[] = [];
    for (const { file, source } of files) {
      for (const [, spec] of source.matchAll(/(?:\bfrom\s+|\bimport\s*\(\s*|\brequire\s*\(\s*)['"]([^'"]+)['"]/g)) {
        if (!spec.startsWith('.') && !spec.startsWith('@/')) continue;
        const target = spec.startsWith('@/') ? spec.slice(2) : join(dirname(file), spec).split(sep).join('/');
        if (isTestCode(`${target}.ts`) || isTestCode(target)) offenders.push(`${file} 引用 ${spec}`);
      }
    }
    expect(offenders, '正式程式引用了測試檔：把共用的部分搬到不是測試檔名的檔案，那個檔就會受型別與這裡的檢查').toEqual([]);
  });

  it('守門認得出每一種寫法（自我檢查）', () => {
    const count = (title: string, source: string) => RULES.find((r) => r.title.includes(title))!.count(code(source));
    // 存成別名再呼叫：名字仍然要先寫出來，所以照樣被數到
    expect(count('systemWork', `import { systemWork } from './with-tx'; const s = systemWork; withTx(s(orgId), fn)`)).toBe(2);
    expect(count('unattendedOrg', `withTx(unattendedOrg(orgId), fn)`)).toBe(1);
    expect(count('joiningOrg', `withTx(joiningOrg(orgId, partyId), fn)`)).toBe(1);
    expect(count('ownSession', `withTx(ownSession(orgId, partyId), fn)`)).toBe(1);
    expect(count('settledWork', `withTx(settledWork(rc), fn)`)).toBe(1);
    expect(count('managing', `withTx({ ...toDbContext(rc), membership: 'managing' }, fn)`)).toBe(1);
    expect(count('轉型', `withTx({ kind: 'org', orgId } as unknown as DbContext, fn); withTx(x as OrgContext, fn)`)).toBe(2);
    expect(count('中途', "tx.query(`SELECT set_config('app.org_id', $1, true)`)")).toBe(1);
    expect(count('連線', `const c = await pool.connect(); createWithTx(driver); const x: LooseDbContext = y`)).toBe(3);
    const good = `withTx(toDbContext(rc), fn) // withTx(systemWork(orgId), fn)`;
    expect(RULES.map((r) => r.count(code(good)))).toEqual(RULES.map(() => 0));
    // 檔名像測試的檔案：不論是不是真的測試，正式程式都不得引用
    for (const name of ['lib/x/shared-kit.ts', 'lib/x/flow-suite.ts', 'lib/pg/test-tx.ts', 'lib/x/a.test.ts']) expect(isTestCode(name), name).toBe(true);
    expect(isTestCode('lib/org-route.ts')).toBe(false);
  });
});
