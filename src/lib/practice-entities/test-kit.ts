import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PLATFORM_ORG_ID } from '../auth/config';
import { createTestAccount } from '../auth/test-accounts';
import { completeLogin, loadLiveSession, requestLoginCode, resolveRequestContext, type LoginDeps } from '../auth/login-flow';
import { createLocalFileStore } from '../file-store/local-file-store';
import type { FileStore } from '../file-store';
import { createMockMailer, type MockMailer } from '../mailer/mock-mailer';
import { withTx } from '../pg/database';
import { setupRouteDb, type RouteDb } from '../pg/route-test-kit';
import type { OrgTx } from '../pg/with-tx';
import { createPracticeOrg } from '../orgs/onboarding';
import type { OperatorRun, FlowDeps, SubmitActor } from './flows';
import type { EvidenceUpload } from './rules';

// MIL-109 整合測試的共用工具：真的 migration、app_rw 連線、本機 FileStore、mock 寄信。

export const PDF_BYTES = new TextEncoder().encode('%PDF-1.7\n證書影本');
export const pdf = (name = '許可函.pdf'): EvidenceUpload => ({ fileName: name, contentType: 'application/pdf', bytes: PDF_BYTES });

export interface PracticeKit {
  kit: RouteDb;
  mailer: MockMailer;
  store: FileStore;
  storeRoot: string;
  deps: FlowDeps;
  operatorRun: OperatorRun;
  login(email: string): Promise<{ token: string }>;
  practiceAccount(email: string, form?: Record<string, unknown>): Promise<Account>;
  /**
   * 同 practiceAccount，另外把業別直接寫成已驗證（不走送件與核對）。
   * 執業主體有業別通過驗證之後，才能登錄證書與任職（migration 0612）。要測業別送件與核對的測試用 practiceAccount。
   */
  verifiedPracticeAccount(email: string, form?: Record<string, unknown>): Promise<Account>;
  operatorAccount(email?: string): Promise<{ token: string; userId: string; run: OperatorRun }>;
  /** 營運者查 registry。asOwner 的簡寫。 */
  registry<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T[]>;
  /** FileStore 根目錄下所有檔案的相對路徑。 */
  storeFiles(): string[];
  close(): Promise<void>;
  reset(): Promise<void>;
}

export interface Account extends SubmitActor {
  token: string;
}

// 假時鐘的起點取自資料庫的 now()，不寫死日期。route 用 new Date() 判斷 session 有沒有到期（存活 7 天），
// 起點寫死的話，過了那一天加 7 天之後，所有 route 測試都會回 Unauthenticated: expired（MIL-231）。
// 資料庫函式用自己的 now() 判斷「今天」（台北日期，例如專任規則的 exclusivity_verdict）。
// 測試的流程時鐘與資料庫用同一個時鐘，台北午夜前後才不會一邊已跨日、另一邊還沒（MIL-260）。
async function databaseNow(kit: RouteDb): Promise<Date> {
  const rows = await kit.asOwner(async (db) => (await db.query<{ ms: string }>(`SELECT (extract(epoch FROM now()) * 1000)::bigint::text AS ms`)).rows);
  return new Date(Number(rows[0].ms));
}

export interface PracticeKitOptions {
  /**
   * 登入時鐘的起點，只給測試注入。預設取自資料庫的 now()。
   * 登入時鐘每次登入前進 120 秒（躲驗證碼的重寄間隔），只用在登入與 session。
   * 流程時鐘（`deps.now`）不受它影響，永遠跟著資料庫的時鐘走。
   */
  loginClockOrigin?: Date;
}

export async function setupPracticeKit(options: PracticeKitOptions = {}): Promise<PracticeKit> {
  const kit = await setupRouteDb();
  const storeRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'practice-entities-'));
  const store = createLocalFileStore(storeRoot);
  let mailer = createMockMailer();
  // 流程時鐘：起點是資料庫現在的時間，之後跟著真實經過的時間走，所以任何時候都與資料庫的 now() 差不到幾秒。
  // 測試庫在第一次 reset() 才建立，之後每次 reset() 都重新對時。在那之前用本機時間。
  let dbOrigin = new Date();
  let localOrigin = Date.now();
  // 登入時鐘：起點可注入，每次登入前進 120 秒。
  let T0 = options.loginClockOrigin ?? dbOrigin;
  let clock = 0;
  const env = { PLATFORM_OPERATOR_EMAILS: 'ops@example.com' };
  const loginNow = () => new Date(T0.getTime() + clock);
  const now = () => new Date(dbOrigin.getTime() + (Date.now() - localOrigin));
  const deps = (): LoginDeps => {
    clock += 120_000;
    return { now: loginNow(), secret: 'test-secret', mailer, env };
  };

  async function login(email: string) {
    const d = deps();
    await createTestAccount(email, d);
    const sent = await requestLoginCode(email, d);
    if (sent.status !== 'sent') throw new Error(`寄驗證碼失敗：${sent.status}`);
    const code = mailer.sent.at(-1)!.text.match(/\d{6}/)![0];
    const result = await completeLogin(email, code, d);
    if (result.status !== 'ok') throw new Error('登入失敗');
    return result;
  }

  const operatorRunFor = (operatorId: string): OperatorRun => (ticketId, fn) =>
    withTx({ kind: 'operator', operatorId, orgId: PLATFORM_ORG_ID, ticketId }, (tx) => fn(tx as OrgTx));

  const self: PracticeKit = {
    kit,
    get mailer() {
      return mailer;
    },
    store,
    storeRoot,
    get deps() {
      return { store, mailer, now };
    },
    operatorRun: operatorRunFor('00000000000000000000000003'),
    login,
    async practiceAccount(email, form = {}) {
      const { token } = await login(email);
      const result = await createPracticeOrg(
        token,
        { name: '安心代管有限公司', taxId: '12345678', entityType: 'company', kinds: ['management'], ...form },
        { now: loginNow() },
      );
      if (result.status !== 'ok') throw new Error(`建執業主體組織失敗：${JSON.stringify(result)}`);
      const rc = await resolveRequestContext(token, loginNow(), 'test');
      if (rc.kind !== 'org') throw new Error('建完組織後應該是組織身分');
      return { token, orgId: rc.orgId, hasPracticeEntity: rc.hasPracticeEntity, role: rc.role, userId: rc.userId, partyId: rc.partyId };
    },
    async verifiedPracticeAccount(email, form = {}) {
      const account = await self.practiceAccount(email, form);
      const updated = await self.registry<{ id: string }>(
        `UPDATE registry.practice_licenses SET state = 'verified', permit_no = coalesce(permit_no, '測試字第000001號'), submitted_at = coalesce(submitted_at, now())
          WHERE entity_id = (SELECT id FROM registry.practice_entities WHERE org_id = $1) RETURNING id`,
        [account.orgId],
      );
      if (updated.length === 0) throw new Error('這個組織沒有執業主體（統編已被登錄，走了認領），沒有業別可以驗證');
      return account;
    },
    async operatorAccount(email = 'ops@example.com') {
      const { token } = await login(email);
      const session = await loadLiveSession(token, loginNow());
      if (!session) throw new Error('沒有 session');
      return { token, userId: session.userId, run: operatorRunFor(session.userId) };
    },
    storeFiles() {
      const out: string[] = [];
      const walk = (dir: string) => {
        for (const entry of fs.existsSync(dir) ? fs.readdirSync(dir, { withFileTypes: true }) : []) {
          const full = path.join(dir, entry.name);
          if (entry.isDirectory()) walk(full);
          else out.push(path.relative(storeRoot, full));
        }
      };
      walk(storeRoot);
      return out.sort();
    },
    // vault 的表歸 vault_owner，app_owner 沒有 vault 的 USAGE，所以查 vault 時換成 vault_owner
    registry: (sql, params) =>
      kit.asOwner(async (db) => {
        if (/\bvault\./.test(sql)) await db.exec('SET ROLE vault_owner');
        return (await db.query(sql, params)).rows as never;
      }),
    async reset() {
      await kit.reset();
      mailer = createMockMailer();
      dbOrigin = await databaseNow(kit);
      localOrigin = Date.now();
      T0 = options.loginClockOrigin ?? dbOrigin;
      clock = 0;
      fs.rmSync(storeRoot, { recursive: true, force: true });
      fs.mkdirSync(storeRoot, { recursive: true });
    },
    async close() {
      await kit.close();
      fs.rmSync(storeRoot, { recursive: true, force: true });
    },
  };
  return self;
}
