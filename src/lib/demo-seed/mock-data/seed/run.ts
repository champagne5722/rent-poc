import { MOCK_DATA, shiftMockData } from '../index';
import { offsetForRunDate, type SpecDate } from '../dates';
import { resolveBuildOrder } from '../build-order';
import { seedAcceptance } from './acceptance';
import { seedAcceptanceMandates } from './acceptance-mandate';
import { seedAcceptancePrepared } from './acceptance-prepared';
import { seedAccounts, seedDemoLogins, seedLicenses, seedMemberships, seedOperators, seedOrganizations, seedPractitioners } from './accounts-orgs';
import { recordBlockedLayer } from './blocked';
import { buildOps, runOps } from './chronicle';
import { seedMovableCatalog, seedOwnerMovables } from './movables';
import { seedProperties, seedRentalUnits } from './properties';
import { seedRenewalDemo } from './renewal-demo';
import { seedRepairs } from './repairs';
import type { MockSeedDeps, SeedCtx, SeedStepResult } from './ctx';

// 示範資料的寫入入口（#856）。照 build-order.ts 的順序，一步一步呼叫正式的寫入函式。
// 能重複執行：每一步先檢查再建，第二次執行不新增任何資料。

/** 臺北時間的日期（YYYY-MM-DD）。示範資料的「今天」依臺北日期算。 */
export function taipeiDate(now: Date): SpecDate {
  return new Date(now.getTime() + 8 * 3_600_000).toISOString().slice(0, 10) as SpecDate;
}

type StepRunner = (ctx: SeedCtx) => Promise<void>;

/** 每個建立步驟的實作。還沒做的步驟不在表裡，runMockSeed 的 only 參數可以只跑到某一步。 */
const RUNNERS: Partial<Record<(typeof import('../build-order'))['BUILD_STEP_KEYS'][number], StepRunner>> = {
  platform_operators: seedOperators,
  accounts: seedAccounts,
  organizations: seedOrganizations,
  memberships: async (ctx) => {
    await seedMemberships(ctx);
    await seedDemoLogins(ctx);
  },
  practice_credentials: async (ctx) => {
    await seedLicenses(ctx);
    await seedPractitioners(ctx);
  },
  properties: seedProperties,
  rental_units: seedRentalUnits,
  movable_catalog: seedMovableCatalog,
  movables: seedOwnerMovables,
  // 申請、案件、合約、刊登與詢問互相牽動，照時間由舊到新一起做（chronicle.ts）
  requests: async (ctx) => {
    await runOps(buildOps(ctx));
    await seedRepairs(ctx);
    // 部署後驗收專用的組織與待送簽的合約（#1059）。不在規格的組織表內，所以和上面的資料沒有關聯
    if (!ctx.skipAcceptance) {
      await seedAcceptance(ctx);
      // 委託終止與屋主推進修繕的驗收專用案件（#1188）
      await seedAcceptanceMandates(ctx);
      // 續約的示範（#1475）：一件快到期的租賃自管案件與它的續約草稿。和驗收組織一樣不在規格的組織表內。不用點點簽沙盒的份數
      await seedRenewalDemo(ctx);
      // 要先備好起點的驗收（#1774）：共有的房子、到期沒點交的租約、紙本草稿、換屋主的兩位屋主
      await seedAcceptancePrepared(ctx);
    }
    for (const key of ['organizations', 'contracts', 'case_consents', 'handovers', 'repairs', 'ledger', 'health']) recordBlockedLayer(ctx, key);
  },
};

export interface MockSeedOptions {
  /** 只做到這一步為止（含）。預設做完所有已實作的步驟。 */
  upTo?: (typeof import('../build-order'))['BUILD_STEP_KEYS'][number];
  /** 不建驗收專用的組織（#1059）與續約示範的組織（#1475）。只有測試用：重現「驗收組織加進種子之前建的示範站」（#1091）。 */
  skipAcceptance?: boolean;
}

/** offsetDays 預設由執行日算。補示範資料（#1214）傳示範站建置日的位移，補上的日期才會和既有案件的租期一致。 */
export function createSeedCtx(deps: MockSeedDeps, offsetDays: number = offsetForRunDate(taipeiDate(deps.now))): SeedCtx {
  const data = shiftMockData(MOCK_DATA, offsetDays);
  const ctx: SeedCtx = {
    deps,
    now: deps.now,
    data,
    offsetDays,
    steps: [],
    emails: new Set(data.accounts.map((a) => a.email)),
    accounts: new Map(),
    orgs: new Map(),
    operator: null,
    titleholders: new Map(),
    properties: new Map(),
    movables: new Map(),
    requests: new Map(),
    cases: new Map(),
    listings: new Map(),
    inquiries: new Map(),
  };
  return ctx;
}

export async function runMockSeed(deps: MockSeedDeps, options: MockSeedOptions = {}): Promise<SeedStepResult[]> {
  return runMockSeedWith(createSeedCtx(deps), options);
}

/** 測試與除錯用：先拿到脈絡再執行，能在步驟之間檢查資料。 */
export async function runMockSeedWith(ctx: SeedCtx, options: MockSeedOptions = {}): Promise<SeedStepResult[]> {
  ctx.skipAcceptance = options.skipAcceptance === true;
  for (const key of resolveBuildOrder()) {
    const run = RUNNERS[key];
    if (run) await run(ctx);
    if (options.upTo === key) break;
  }
  return ctx.steps;
}
