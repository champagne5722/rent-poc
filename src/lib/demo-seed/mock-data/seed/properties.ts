import { currentNotice, NOTICE_CATALOG } from '../../../consent';
import { getFileStore } from '../../../file-store';
import { decideOwnershipFlow, type OperatorRuns } from '../../../ownership/desk';
import { submitTranscriptFlow } from '../../../ownership/flows';
import type { RosterInput } from '../../../ownership/roster';
import { getOwnershipGate, recordTranscriptConsent } from '../../../ownership/repository';
import { withTx } from '../../../pg/database';
import { listQueue } from '../../../practice-entities/desk';
import { deskTicket } from '../../../practice-entities/ticket';
import { createSubletUnit, parsePropertyCreateInput, registerProperty, updateProperty } from '../../../properties';
import { SECTION_CODE_SEED } from '../../../registry/section-code/seed-data';
import type { PropertyType } from '../../../types';
import type { UnitCode } from '../codes';
import { claimedNameOf, type PartyRec } from '../parties';
import type { PropertyRec } from '../properties';
import { orgOf, orgContextOf, record, type SeedCtx } from './ctx';

// 物件、核對與租賃單位（build-order：properties、ownership_review、rental_units）。
// 登錄走 registerProperty；通過核對走謄本送件加營運者判定，持有關係由判定時的所有權部寫入（registry.record_holding）。
// 規格的段碼 9999 不在段碼表內，正式的登錄函式不收，所以每個行政區改用段碼表裡的第一個段，建號仍用 99001 起的示範值。

const NOTICE = () => currentNotice(NOTICE_CATALOG, 'transcript_id_pii').version;

export function nameOf(property: PropertyRec): string {
  return `${property.city}${property.district}${property.address}`;
}

/** 縣市與行政區換成段碼表的代碼，取該區第一個未廢止的段。label 只用在錯誤訊息。 */
export function anchorKeyFor(label: string, cityName: string, districtName: string, buildingNo: string) {
  const city = SECTION_CODE_SEED.cities.find((c) => c.name === cityName);
  const town = city ? SECTION_CODE_SEED.towns.find((t) => t.cityCode === city.code && t.name === districtName) : undefined;
  const section = town ? SECTION_CODE_SEED.sections.find((s) => s.cityCode === town.cityCode && s.townCode === town.code && !s.canceled) : undefined;
  if (!city || !town || !section) throw new Error(`${label} 的行政區不在段碼表：${cityName}${districtName}`);
  return { city: city.code, town: town.code, section: section.code, buildingNo, subNo: '' };
}

export function anchorKeyOf(property: PropertyRec) {
  // 登錄申請（RA-）還沒有成立的物件，規格沒給建號；正式的登錄一定要建號，所以用代號的編號補一個示範建號
  const buildingNo = property.anchor?.buildingNo ?? String(99000 + Number(property.code.slice(3)));
  return anchorKeyFor(property.code, property.city, property.district, buildingNo);
}

const TYPE_OF_LAYOUT: Record<string, PropertyType> = { 套房: '套房', 雅房: '雅房' };
const typeOf = (layout: string): PropertyType => TYPE_OF_LAYOUT[layout] ?? '整層住家';
const UNIT_TYPE: Record<'whole' | 'suite' | 'room', PropertyType> = { whole: '整層住家', suite: '套房', room: '雅房' };

/** 組織沒有所有權人時的申請人（只有業者自己登錄的物件）。完整的假姓名，不是遮罩姓名。 */
const DEMO_APPLICANT = 'PT-DEMO-APPLICANT';
const DEMO_APPLICANT_PARTY: PartyRec = { code: DEMO_APPLICANT as PartyRec['code'], name: '示範申請人', fullName: '吳志成', kind: 'natural', hasAccount: false, note: '示範資料' };

/** 這個組織自己的所有權人姓名（遮罩）。 */
function partyName(ctx: SeedCtx, code: string): PartyRec {
  if (code === DEMO_APPLICANT) return DEMO_APPLICANT_PARTY;
  const party = ctx.data.parties.find((p) => p.code === code);
  if (!party) throw new Error(`找不到所有權人：${code}`);
  return party;
}

/** 申請人：屬於這個組織的第一位持有人，沒有時是第一位持有人（與 rosterOf 的 is_applicant 相同）。 */
function applicantPartyOf(ctx: SeedCtx, property: PropertyRec): string {
  const org = ctx.data.organizations.find((o) => o.code === property.org)!;
  const holding = property.holding;
  // 規格沒有寫持有方式的物件：申請人是組織的第一位所有權人
  if (!holding) return org.ownerParties[0] ?? DEMO_APPLICANT;
  const applicant = holding.holders.findIndex((h) => (org.ownerParties as readonly string[]).includes(h.party));
  return holding.holders[Math.max(applicant, 0)].party;
}

/** 物件的所有權部。申請人是屬於這個組織的第一位持有人。 */
export function rosterOf(ctx: SeedCtx, property: PropertyRec, printedOn: string): RosterInput {
  const holding = property.holding!;
  const org = ctx.data.organizations.find((o) => o.code === property.org)!;
  const applicant = holding.holders.findIndex((h) => (org.ownerParties as readonly string[]).includes(h.party));
  const type = holding.form === 'sole' || holding.form === 'trust' ? 'sole' : holding.form === 'tenants_in_common' ? 'common' : 'joint';
  return {
    printed_on: printedOn,
    ownership_type: type,
    rows: holding.holders.map((h, i) => ({
      registration_seq: String(i + 1).padStart(4, '0'),
      holder_masked: partyName(ctx, h.party).name,
      share_num: type === 'common' ? h.share[0] : null,
      share_den: type === 'common' ? h.share[1] : null,
      is_applicant: i === Math.max(applicant, 0),
    })),
  };
}

/**
 * 示範謄本檔的內容。種子的每一份謄本送件（自營、代辦、驗收組織）都用這一份，所以雜湊固定。
 * migration 0461 用它的 sha256 分辨示範種子的送件與使用者自己的送件（#1286）。示範站既有的送件都用這份內容，
 * 所以不得改內容；要改時，先確認 0461 已在示範站執行過（demo-owner-names-0461.test.ts 比對兩邊的雜湊）。
 */
export const DEMO_TRANSCRIPT_BYTES = new TextEncoder().encode('%PDF-1.7\n示範資料，不是真實謄本。');

export const TRANSCRIPT = { fileName: '示範謄本.pdf', contentType: 'application/pdf', bytes: DEMO_TRANSCRIPT_BYTES } as const;

async function findPropertyId(ctx: SeedCtx, property: PropertyRec): Promise<string | null> {
  return withTx(orgContextOf(ctx, property.org), async (tx) => {
    const { rows } = await tx.query<{ id: string }>('SELECT id FROM org.properties WHERE name = $1 ORDER BY created_at LIMIT 1', [nameOf(property)]);
    return rows[0]?.id ?? null;
  });
}

export async function nodeStatusOf(ctx: SeedCtx, property: PropertyRec, propertyId: string) {
  return withTx(orgContextOf(ctx, property.org), async (tx) => {
    const { rows } = await tx.query<{ rental_unit_id: string }>('SELECT rental_unit_id FROM org.properties WHERE id = $1', [propertyId]);
    return getOwnershipGate(tx, rows[0].rental_unit_id);
  });
}

/** 物件待核對的審核項目。 */
async function reviewItemOf(ctx: SeedCtx, property: PropertyRec, propertyId: string, runs: OperatorRuns) {
  const fresh = await nodeStatusOf(ctx, property, propertyId);
  const items = await runs.platform(deskTicket('queue'), (tx) => listQueue(tx, 'open', ctx.now));
  const item = items.find((i) => i.type === 'leasing_authority' && i.subjectId === fresh.node?.id);
  if (!item) throw new Error(`${property.code} 找不到待核對的審核項目`);
  return item;
}

/** 平台營運者判定謄本相符，物件成立。謄本的列印日是 at 的三天前。 */
export async function approveOwnership(ctx: SeedCtx, property: PropertyRec, propertyId: string, runs: OperatorRuns, at: Date): Promise<void> {
  const item = await reviewItemOf(ctx, property, propertyId, runs);
  const roster = rosterOf(ctx, property, new Date(at.getTime() - 3 * 86_400_000).toISOString().slice(0, 10));
  const decided = await decideOwnershipFlow(runs, item.id, {
    keyMatch: true,
    holderMatch: true,
    holderMasked: roster.rows.find((r) => r.is_applicant)!.holder_masked,
    reason: '示範資料，種子判定通過',
    roster,
  });
  if (decided.status !== 'recorded' || decided.outcome !== 'verified') throw new Error(`${property.code} 核對失敗：${decided.status}`);
}

export async function seedProperties(ctx: SeedCtx): Promise<void> {
  for (const property of ctx.data.properties) {
    // 代辦帳號的物件由代辦申請建立（proxy-requests.ts）
    if (property.org === 'OW-LEE') continue;
    const org = orgOf(ctx, property.org);
    const name = nameOf(property);
    let propertyId = await findPropertyId(ctx, property);
    const existed = propertyId !== null;
    if (!propertyId) {
      const parsed = parsePropertyCreateInput({
        name,
        address: name,
        type: typeOf(property.layout),
        size: property.areaPing,
        default_rent: property.units.length === 1 ? property.units[0].defaultRent : null,
        note: property.note,
        anchor: { key: anchorKeyOf(property) },
      });
      if (!parsed.ok) throw new Error(`${property.code} 內容不合格：${parsed.error}`);
      await withTx(orgContextOf(ctx, property.org), async (tx) => {
        const result = await registerProperty(tx, parsed.value);
        if (result.kind !== 'created') throw new Error(`${property.code} 登錄失敗：${JSON.stringify(result)}`);
      });
      propertyId = await findPropertyId(ctx, property);
    }
    if (!propertyId) throw new Error(`${property.code} 找不到物件`);
    ctx.properties.set(property.code, { propertyId, units: new Map() });
    record(ctx, `物件登錄：${property.code}`, !existed);

    // 核對：送謄本、營運者判定
    const gate = await nodeStatusOf(ctx, property, propertyId);
    const settled = property.status === 'established' ? 'verified' : property.status === 'under_review' ? 'pending_verification' : 'failed';
    if (gate.nodeStatus === settled) {
      record(ctx, `物件核對：${property.code}`, false);
      continue;
    }
    // 謄本上的遮罩姓名（營運者比對用）與送件時主張的完整姓名（契約上印這個，#1286）分開
    const applicantName = property.holding ? rosterOf(ctx, property, ctx.now.toISOString().slice(0, 10)).rows.find((r) => r.is_applicant)!.holder_masked : '示範申請人';
    const claimedName = claimedNameOf(partyName(ctx, applicantPartyOf(ctx, property)));
    if (gate.nodeStatus !== 'pending_verification') {
      await withTx(orgContextOf(ctx, property.org), (tx) => recordTranscriptConsent(tx, propertyId!, org.admin.partyId, 'agree', 'in_app', NOTICE()));
      const trust = property.holding?.form === 'trust';
      const submitted = await submitTranscriptFlow(
        { orgId: org.orgId, partyId: org.admin.partyId, role: 'admin' },
        propertyId,
        {
          claimedOwner: claimedName,
          acquiredAt: ctx.now.toISOString().slice(0, 10),
          ...(trust
            ? {
                hasTrust: true,
                trustRegisteredOwner: applicantName,
                trustRelatedParties: `${partyName(ctx, property.holding!.trust!.related).name}（${property.holding!.trust!.relatedRole}）`,
                trustRegistrationStatus: '信託登記中',
                trustLeaseClause: '受託人得為出租（示範）',
              }
            : {}),
        },
        TRANSCRIPT,
        { store: ctx.deps.store ?? getFileStore('general'), now: () => ctx.now },
      );
      if (submitted.status !== 'submitted') throw new Error(`${property.code} 謄本送出失敗：${submitted.status}`);
    }
    if (property.status === 'under_review') {
      record(ctx, `物件核對：${property.code}（審核中）`, true);
      continue;
    }
    const runs = ctx.operator!.runs;
    if (property.status === 'returned_for_supplement') {
      const item = await reviewItemOf(ctx, property, propertyId, runs);
      const decided = await decideOwnershipFlow(runs, item.id, { keyMatch: false, holderMatch: true, holderMasked: applicantName, reason: '示範資料：建號與謄本不符，退回補件' });
      if (decided.status !== 'recorded') throw new Error(`${property.code} 退回失敗：${decided.status}`);
      record(ctx, `物件核對：${property.code}（退回補件）`, true);
      continue;
    }
    await approveOwnership(ctx, property, propertyId, runs, ctx.now);
    record(ctx, `物件核對：${property.code}`, true);
  }
}

/** 租賃單位：整戶用物件登錄時的 0000；分租單位依序新增，後綴由登錄處發號（從 0001 起）。 */
export async function seedRentalUnits(ctx: SeedCtx): Promise<void> {
  for (const property of ctx.data.properties) {
    if (property.status !== 'established' || property.org === 'OW-LEE') continue;
    const handle = ctx.properties.get(property.code)!;
    const orgContext = orgContextOf(ctx, property.org);
    const siblings = await withTx(orgContext, async (tx) => {
      const { rows } = await tx.query<{ rental_unit_id: string }>('SELECT rental_unit_id FROM org.properties WHERE id = $1', [handle.propertyId]);
      const { rows: units } = await tx.query<{ property_id: string | null; unit_id: string; suffix: string }>(
        'SELECT property_id, unit_id, suffix FROM registry.get_sibling_units($1)',
        [rows[0].rental_unit_id],
      );
      return units;
    });
    const bySuffix = new Map(siblings.map((s) => [s.suffix, s]));
    let created = false;
    for (const unit of property.units) {
      const suffix = unit.code.slice(unit.code.indexOf('/') + 1);
      if (suffix === '0000') {
        const whole = bySuffix.get('0000')!;
        handle.units.set(unit.code, { unitId: whole.unit_id, propertyId: handle.propertyId });
        continue;
      }
      let found = bySuffix.get(suffix);
      if (!found) {
        const result = await withTx(orgContext, (tx) => createSubletUnit(tx, handle.propertyId, { label: unit.label, floor: null, name: null, type: UNIT_TYPE[unit.kind], confirmed: true }));
        if (result.kind !== 'created') throw new Error(`${unit.code} 新增分租單位失敗：${result.kind}`);
        if (result.suffix !== suffix) throw new Error(`${unit.code} 的單位後綴是 ${result.suffix}，與規格不同`);
        found = { property_id: result.id, unit_id: result.unitId, suffix: result.suffix };
        bySuffix.set(suffix, found);
        created = true;
      }
      const unitPropertyId = found.property_id ?? (await withTx(orgContext, async (tx) => (await tx.query<{ id: string }>('SELECT id FROM org.properties WHERE rental_unit_id = $1 ORDER BY created_at LIMIT 1', [found!.unit_id])).rows[0].id));
      handle.units.set(unit.code, { unitId: found.unit_id, propertyId: unitPropertyId });
      await withTx(orgContext, async (tx) => {
        const { rows } = await tx.query<{ name: string; address: string; note: string }>('SELECT name, address, note FROM org.properties WHERE id = $1', [unitPropertyId]);
        await updateProperty(tx, unitPropertyId, { name: rows[0].name, address: rows[0].address, type: UNIT_TYPE[unit.kind], size: null, default_rent: unit.defaultRent, note: property.note });
      });
    }
    record(ctx, `租賃單位：${property.code}`, created);
  }
}

export function unitHandle(ctx: SeedCtx, unit: UnitCode) {
  const property = ctx.data.properties.find((p) => p.units.some((u) => u.code === unit));
  const handle = property && ctx.properties.get(property.code);
  const found = handle?.units.get(unit);
  if (!found) throw new Error(`租賃單位還沒建立：${unit}`);
  return found;
}
