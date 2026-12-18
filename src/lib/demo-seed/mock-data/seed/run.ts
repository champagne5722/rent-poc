import { MOCK_DATA, shiftMockData } from '../index';
import { offsetForRunDate, type SpecDate } from '../dates';
import { resolveBuildOrder } from '../build-order';
import { seedAccounts, seedDemoLogins, seedLicenses, seedMemberships, seedOperators, seedOrganizations, seedPractitioners } from './accounts-orgs';
import { recordBlockedLayer } from './blocked';
import { seedLeaseCases } from './leases';
import { seedInquiries, seedListings } from './listings';
import { seedUpstreamCases } from './cases';
import { seedHostMovables, seedMovableCatalog, seedOwnerMovables } from './movables';
import { seedRequests } from './requests';
import { seedProperties, seedRentalUnits } from './properties';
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
  cases_upstream: seedUpstreamCases,
  listings: seedListings,
  inquiries: seedInquiries,
  cases_downstream: async (ctx) => {
    await seedLeaseCases(ctx);
    recordBlockedLayer(ctx, 'proxy');
  },
  case_links: async (ctx) => recordBlockedLayer(ctx, 'case_links'),
  case_consents: async (ctx) => recordBlockedLayer(ctx, 'case_consents'),
  contracts_content: async (ctx) => recordBlockedLayer(ctx, 'contracts_content'),
  contracts_state: async (ctx) => recordBlockedLayer(ctx, 'contracts_state'),
  listing_auto_delist: async (ctx) => recordBlockedLayer(ctx, 'listing_auto_delist'),
  handovers: async (ctx) => recordBlockedLayer(ctx, 'handovers'),
  repairs: async (ctx) => recordBlockedLayer(ctx, 'repairs'),
  ledger: async (ctx) => {
    recordBlockedLayer(ctx, 'ledger');
    recordBlockedLayer(ctx, 'health');
  },
  requests: async (ctx) => {
    await seedRequests(ctx);
    // 管理方的動產要放進受託的租賃單位，位置的閘要求有效的申請，所以排在申請之後
    await seedHostMovables(ctx);
  },
};

export interface MockSeedOptions {
  /** 只做到這一步為止（含）。預設做完所有已實作的步驟。 */
  upTo?: (typeof import('../build-order'))['BUILD_STEP_KEYS'][number];
}

export function createSeedCtx(deps: MockSeedDeps): SeedCtx {
  const offsetDays = offsetForRunDate(taipeiDate(deps.now));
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
  for (const key of resolveBuildOrder()) {
    const run = RUNNERS[key];
    if (run) await run(ctx);
    if (options.upTo === key) break;
  }
  return ctx.steps;
}
