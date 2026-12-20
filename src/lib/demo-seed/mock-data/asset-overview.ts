import type { HealthCase } from '../../asset-list/live-health';
import { activeLeasesOf, EMPTY_ASSET_OVERVIEW, isEntrusted, type AssetOverviewFacts, type OverviewMovable, type OverviewProperty, type SigningTurn } from '../../asset-overview/facts';
import { assetDetailAccountsFor } from './asset-detail';
import { demoUnitFlow } from './asset-list-rows';
import { CASES, type CaseRec } from './cases';
import type { AccountEmail, OrgCode } from './codes';
import { CONTRACTS, type ContractRec } from './contracts';
import { daysBetween, offsetForRunDate, shiftDate, SPEC_BASE_DATE, type SpecDate } from './dates';
import { MOVABLE_CATEGORIES, MOVABLES, type CatalogCategory, type MovableRec } from './movables';
import { ACCOUNTS, ORGANIZATIONS } from './organizations';
import { PROPERTIES, type PropertyRec } from './properties';
import { REPAIRS, type RepairRec } from './repairs';
import { caseListFor, movablesFor, propertiesFor, vacancyDays } from './views';

// 資產總覽的示範資料（#889、#828）：把示範資料換成 asset-overview/facts.ts 的形狀。只有純函式，不連資料庫。
// 看得到哪些物件、案件與動產由 views.ts 決定（規格 4.4、4.5）；修繕只算這個組織看得到的紀錄（visibleTo），
// 加上屋主從自己動產讀得到的摘要（ownerSummaryVia，#521）。生效中的合約是看得到的租賃單位上生效中的案件，一件案件一份法定契約。
// 天數以規格基準日算，日期再平移到 today，所以哪一天打開，看到的天數都相同。
// 不動產開到資產詳情（#888）；還沒成立的登錄申請沒有詳情。連結不帶 ?account=（#981）。

const CASE_LIST: readonly CaseRec[] = CASES;
const PROPERTY_LIST: readonly PropertyRec[] = PROPERTIES;
const REPAIR_LIST: readonly RepairRec[] = REPAIRS;
const CONTRACT_LIST: readonly ContractRec[] = CONTRACTS;
const MOVABLE_LIST: readonly MovableRec[] = MOVABLES;
const CATEGORY_LIST: readonly CatalogCategory[] = MOVABLE_CATEGORIES;
const ACCOUNT_LIST: readonly { email: AccountEmail; memberships: readonly { org: OrgCode }[] }[] = ACCOUNTS;
const ENDED: ReadonlySet<CaseRec['state']> = new Set(['closed', 'expired', 'terminated', 'aborted']);

const detailHref = (property: string) => `/properties/${encodeURIComponent(property)}`;
const toHealthCase = (c: CaseRec): HealthCase => ({ kind: c.kind, state: c.state, termStart: c.termStart ?? null, termEnd: c.termEnd ?? null });

/** 輪到誰簽：等的是承租人（代號 T 開頭）就是乙方，其餘（屋主的組織或當事人）是甲方。五件簽署中的案件，主辦的業者都已簽完。 */
function turnOf(c: CaseRec): SigningTurn {
  const a = c.awaiting;
  return a && a.kind === 'party' && /^T\d+$/.test(a.party) ? 'party_b' : 'party_a';
}

/** 送簽到規格基準日的天數：合約歷程最後一次送簽。示範資料沒有這份合約的歷程時是 null。 */
function sentDaysAgoOf(c: CaseRec): number | null {
  const sent = CONTRACT_LIST.find((k) => k.case === c.code)?.history.filter((h) => h.event === 'sent_for_signing').at(-1);
  return sent ? daysBetween(sent.on, SPEC_BASE_DATE) : null;
}

export function demoAssetOverview(email: AccountEmail, today: SpecDate): AssetOverviewFacts {
  const org = ACCOUNT_LIST.find((a) => a.email === email)?.memberships[0]?.org ?? null;
  if (!org) return EMPTY_ASSET_OVERVIEW;
  const day = (d: string) => shiftDate(d as SpecDate, offsetForRunDate(today));
  const ownerSide = ORGANIZATIONS.find((o) => o.code === org)?.side === 'owner';
  const visible = new Set<string>(caseListFor(org, { includeEnded: true }));
  const cases = CASE_LIST.filter((c) => visible.has(c.code));
  const { established, underReview } = propertiesFor(org);

  const activeCases = new Set<string>();
  const placeByUnit = new Map<string, string>();
  const properties: OverviewProperty[] = [...established, ...underReview]
    .map((code) => PROPERTY_LIST.find((p) => p.code === code)!)
    .sort((a, b) => a.code.localeCompare(b.code))
    .map((p) => {
      const address = `${p.city}${p.district}${p.address}`;
      if (p.status !== 'established') {
        // 示範資料沒有申請日，所以登錄申請沒有天數，不列在要處理
        return { id: p.code, address, href: null, registration: p.status === 'under_review' ? 'under_review' : 'failed', registrationDays: null, entrusted: false, units: [], repairs: [], leases: [], signings: [] };
      }
      // 業者只看到自己主辦、還沒結束的案件所在的租賃單位；屋主看到全部（與資產列表相同）
      const units = p.units.filter((u) => ownerSide || cases.some((c) => !ENDED.has(c.state) && c.units.includes(u.code)));
      const labelOf = (u: (typeof units)[number]) => (u.kind === 'whole' ? null : u.label);
      const property: OverviewProperty = {
        id: p.code,
        address,
        href: assetDetailAccountsFor(p.code).some((a) => a.email === email) ? detailHref(p.code) : null,
        registration: null,
        registrationDays: null,
        entrusted: false,
        units: [],
        repairs: [],
        leases: [],
        signings: [],
      };
      const signed = new Set<string>();
      for (const u of units) {
        const label = labelOf(u);
        placeByUnit.set(u.code, label ? `${address} › ${label}` : address);
        const onUnit = cases.filter((c) => c.units.includes(u.code));
        const rented = demoUnitFlow(u.code) === 'renting';
        property.units.push({ label, rented, vacantDays: rented ? null : vacancyDays(u.code, SPEC_BASE_DATE) });
        if (isEntrusted(onUnit.map(toHealthCase))) property.entrusted = true;
        for (const c of onUnit) if (c.state === 'active') activeCases.add(c.code);
        for (const r of REPAIR_LIST) {
          if (r.status === 'completed' || !r.visibleTo.includes(org) || !onUnit.some((c) => c.code === r.case)) continue;
          property.repairs.push({ unitLabel: label, openDays: daysBetween(r.reportedOn, SPEC_BASE_DATE), movableId: r.movable ?? null });
        }
        for (const lease of activeLeasesOf(onUnit.map(toHealthCase), SPEC_BASE_DATE)) property.leases.push({ unitLabel: label, ...lease, endsOn: day(lease.endsOn) });
        for (const c of onUnit) {
          if (c.state !== 'signing' || signed.has(c.code)) continue;
          signed.add(c.code);
          // 一份契約涵蓋同一件物件的好幾個租賃單位時不寫單位
          const single = c.units.filter((x) => p.units.some((pu) => pu.code === x)).length === 1;
          property.signings.push({ unitLabel: single ? label : null, contract: c.kind, turn: turnOf(c), sentDaysAgo: sentDaysAgoOf(c) });
        }
      }
      return property;
    });

  const mine = new Set<string>(movablesFor(org));
  const movables: OverviewMovable[] = MOVABLE_LIST.filter((m) => mine.has(m.code)).map((m) => ({
    id: m.code,
    title: m.name,
    category: m.category,
    kind: m.kind,
    nature: CATEGORY_LIST.find((c) => c.name === m.category)?.physical ? 'physical' : 'service',
    inUnit: m.unit !== null,
    place: m.unit === null ? null : (placeByUnit.get(m.unit) ?? null),
    // 自己看得到的紀錄，加上業者主辦的案件裡連到這件動產、屋主讀得到摘要的
    repairs: REPAIR_LIST.filter((r) => r.status !== 'completed' && r.movable === m.code && (r.visibleTo.includes(org) || r.ownerSummaryVia === m.code)).map((r) => ({
      openDays: daysBetween(r.reportedOn, SPEC_BASE_DATE),
    })),
  }));
  return { properties, movables, activeContracts: activeCases.size };
}
