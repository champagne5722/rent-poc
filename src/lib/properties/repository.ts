import { appendAudit } from '@/lib/audit';
import { equipmentByUnit } from '@/lib/movables/equipment';
import { newUlid } from '@/lib/pg/ulid';
import type { OrgTx } from '@/lib/pg/with-tx';
import { canBuildOnProperty } from '@/lib/ownership/gate';
import { fetchCurrentNodeStatuses, listTranscriptFilesOfAnchor } from '@/lib/ownership/repository';
import { toPropertyVerificationStatus, type OwnershipStatus } from '@/lib/ownership/status';
import { normalizeAddress } from '@/lib/registry/address-match';
import { formatDisplayCode } from '@/lib/registry/display-code';
import { sectionLabel } from '@/lib/registry/section-code';
import type { AnchorKey } from '@/lib/registry/section-code';
import type {
  EquipmentItem,
  MandateRequestKind,
  Property,
  PropertyAnchor,
  PropertyGroup,
  PropertyGroupUnit,
  PropertySource,
  PropertyType,
  PropertyUnit,
  Registration,
  RegistrationStep,
  RentalUnitStatus,
  RentalUnitType,
  SiblingUnit,
} from '@/lib/types';
import { syncListingsWithProperty } from '@/lib/listings/repository';
import { claimAnchorKey } from './collision';
import { hasActiveLeaseForProperty, hasCasesForProperty, isOccupiedAfterHandover } from './contract-links';
import type { PropertyInput } from './input';
import { isListedAsProperty, propertyStage, registrationStep } from './stage';
import type { SubletInput } from './sublet';

// 物件的 repository（MIL-81）。這是之後各實體 repository 的範本：
// - 第一個參數是 withTx 給的 tx，型別 OrgTx，傳 control 的 tx 會讓 tsc 報錯。
// - 不傳 org_id：INSERT 取交易的 app.org_id，查詢靠 RLS 篩選。別的組織的列和不存在的列沒有差別。
// - ID 由這裡用 newUlid() 產生，呼叫端拿到的永遠是 ULID。
// - 建物件時同一個交易經 registry 函式建待驗證錨點與 0000 單位（P0-06 AC5）。

interface Row {
  id: string;
  rental_unit_id: string;
  name: string;
  address: string;
  type: PropertyType;
  size: number | null;
  default_rent: number | null;
  note: string;
  archived_at: Date | null;
  created_at: Date;
  updated_at: Date | null;
  /** 空值是組織自己登錄的列。有值是業者接受申請時建立的列（migration 0085_request_grants_and_cases），讀取政策保證申請現在有效。不得進回應。 */
  source_request_id: string | null;
}

const COLUMNS =
  'id, rental_unit_id, name, address, type, size, default_rent, note, archived_at, created_at, updated_at, source_request_id';

/**
 * 業者因為申請而看得到的物件（有來源的列）是唯讀的：業者不能修改、刪除、封存、補建號或送謄本（MIL-210 後半）。
 * 資料庫的政策與觸發器是第二道。route 轉成 409 與固定文字。
 */
export class SourcePropertyReadOnlyError extends Error {
  constructor() {
    super('這個物件來自屋主的申請，不能修改');
  }
}

/** 這一列是不是有來源的列。找不到（含別的組織的、申請已無效的）回 false，讓呼叫端照原本的「不存在」處理。 */
export async function isSourceProperty(tx: OrgTx, id: string): Promise<boolean> {
  const { rows } = await tx.query<{ source_request_id: string | null }>('SELECT source_request_id FROM org.properties WHERE id = $1', [id]);
  return rows[0]?.source_request_id != null;
}

/** 物件已合併或停用，或文件正在核對，不能修正建號。通過核對後修正建號改送審核台（MIL-201），不丟這個錯。 */
export class AnchorKeyLockedError extends Error {
  constructor() {
    super('物件目前不能修正建號');
  }
}
/** DB 端的鍵檢查沒過（段碼表與 seed 不同步、建號格式）。純函式已先驗過，所以正常不會發生。 */
export class AnchorKeyRejectedError extends Error {}

function rethrowAnchorError(error: unknown): never {
  const { code, message } = error as { code?: string; message?: string };
  if (code === '55000') throw new AnchorKeyLockedError();
  if (code === '22023') throw new AnchorKeyRejectedError(message);
  throw error;
}

interface AnchorRow {
  unit_id: string;
  anchor_id: string;
  /** 內部狀態。對外的狀態只由文件核對決定，這個欄位不得進回應。 */
  status: string;
  city_code: string | null;
  town_code: string | null;
  section_code: string | null;
  building_no: string | null;
  sub_no: string | null;
  city_name: string | null;
  town_name: string | null;
  section_name: string | null;
  section_sub_name: string | null;
  latitude: number | null;
  longitude: number | null;
  /** 存續錨點是否已成立（核對通過）。內部使用：未成立的是登錄申請。 */
  established: boolean;
}

interface UnitAnchor {
  anchorId: string;
  anchor: PropertyAnchor;
  /** 物件是否已成立。已成立的物件不得刪除，只能封存（ADR-0031）。 */
  established: boolean;
}

/**
 * 讀租賃單位所屬物件的建號。registry 只能經函式讀，函式只回呼叫者組織有物件指向的單位。
 * 未成立的錨點把呼叫者主張的鍵存在自己的欄位，函式只讀這些欄位，所以這裡看不出別的組織有沒有登錄過同一個鍵。
 * AnchorRow.status 是內部狀態，不得複製到回傳值。
 */
async function fetchAnchors(tx: OrgTx, unitIds: string[]): Promise<Map<string, UnitAnchor>> {
  if (unitIds.length === 0) return new Map();
  const { rows } = await tx.query<AnchorRow>('SELECT * FROM registry.get_anchors_for_units($1::text[])', [unitIds]);
  return new Map(
    rows.map((r) => [
      r.unit_id,
      {
        anchorId: r.anchor_id,
        established: r.established,
        anchor: {
          city_code: r.city_code,
          town_code: r.town_code,
          section_code: r.section_code,
          building_no: r.building_no,
          sub_no: r.sub_no,
          city_name: r.city_name,
          town_name: r.town_name,
          section_name: r.section_name === null ? null : sectionLabel({ name: r.section_name, subName: r.section_sub_name ?? '' }),
          latitude: r.latitude,
          longitude: r.longitude,
        },
      },
    ]),
  );
}

/** 讀一個租賃單位的錨點。讀不到（單位不是呼叫者組織的）回 undefined。 */
async function fetchUnitAnchor(tx: OrgTx, unitId: string): Promise<UnitAnchor | undefined> {
  return (await fetchAnchors(tx, [unitId])).get(unitId);
}

interface UnitRow {
  unit_id: string;
  suffix: string;
  label: string | null;
  floor: string | null;
  unit_type: RentalUnitType;
  status: RentalUnitStatus;
  display_unit_id: string;
  display_city_code: string | null;
  display_town_code: string | null;
}

/**
 * 顯示編碼（ADR-0025 決議 12）。被合併的單位用存續單位的 ID 與錨點。
 * 待驗證的錨點沒有縣市與鄉鎮編碼，回 null。
 */
function displayCodeOf(row: UnitRow): string | null {
  if (!row.display_city_code || !row.display_town_code) return null;
  return formatDisplayCode({ countyLetter: row.display_city_code, townCode: row.display_town_code, rentalUnitId: row.display_unit_id });
}

const isoOrNull = (value: Date | null): string | null => (value ? value.toISOString() : null);

function toUnit(row: UnitRow): PropertyUnit {
  return {
    suffix: row.suffix,
    label: row.label,
    floor: row.floor,
    unit_type: row.unit_type,
    status: row.status,
    display_code: displayCodeOf(row),
  };
}

/** 讀租賃單位摘要與顯示編碼。registry 只能經函式讀，函式只回呼叫者組織有物件指向的單位。 */
async function fetchUnits(tx: OrgTx, unitIds: string[]): Promise<Map<string, PropertyUnit>> {
  if (unitIds.length === 0) return new Map();
  const { rows } = await tx.query<UnitRow>('SELECT * FROM registry.get_unit_details($1::text[])', [unitIds]);
  return new Map(rows.map((r) => [r.unit_id, toUnit(r)]));
}

/**
 * 物件還沒成立，或呼叫者自己的所有權節點不是已核對，所以不能新增分租單位（MIL-222）。
 * 兩種來源：repository 先用物件的階段判定，或資料庫的 PE001（函式與觸發器，見 migration 0030_properties）。
 * 丟出時呼叫端必須讓交易回滾。route 轉成 409 與 property_not_established，文字固定，不因別人的申請或物件而不同。
 */
export class PropertyNotEstablishedError extends Error {
  constructor() {
    super('物件尚未成立');
  }
}

// migration 0030_properties 定義的 SQLSTATE：物件尚未成立
const PG_PROPERTY_NOT_ESTABLISHED = 'PE001';

/** 資料庫的閘擋下寫入（PE001）時，轉成 PropertyNotEstablishedError。其他例外原樣丟出。 */
function rethrowNotEstablished(error: unknown): never {
  if ((error as { code?: string }).code === PG_PROPERTY_NOT_ESTABLISHED) throw new PropertyNotEstablishedError();
  throw error;
}

/** 列表要列哪些階段。objects：物件與所有權已變更（預設）。all：連登錄申請一起列，只給屋主送出委託管理申請的選單用（MIL-224 之前）。 */
export type PropertyListScope = 'objects' | 'all';

interface PropertyFacts {
  anchor: PropertyAnchor | null;
  unit: PropertyUnit | null;
  /** 呼叫者自己組織在這個錨點的節點狀態：未失效的，否則最近一個已失效的。 */
  nodeStatus: OwnershipStatus | null;
  established: boolean;
  /** 來源申請的種類，依申請 ID。物件列的 source_request_id 查它。同一批列共用一份。 */
  requestKinds: ReadonlyMap<string, MandateRequestKind>;
  /** 設備清單：呼叫者組織自己放在這個租賃單位裡的使用中動產（#527）。沒有動產時不帶。 */
  equipment?: EquipmentItem[];
}

/** 物件列的來源。自己登錄的列是 null。讀得到來源列就代表來源申請存在而且是呼叫者自己的，找不到種類是不一致，不得放行。 */
function sourceOf(row: Row, kinds: ReadonlyMap<string, MandateRequestKind>): PropertySource | null {
  if (row.source_request_id === null) return null;
  const kind = kinds.get(row.source_request_id);
  if (!kind) throw new Error('來源申請讀不到');
  return { request_id: row.source_request_id, kind };
}

function toProperty(row: Row, facts: PropertyFacts): Property {
  return {
    id: row.id,
    rental_unit_id: row.rental_unit_id,
    unit: facts.unit,
    archived_at: isoOrNull(row.archived_at),
    anchor: facts.anchor,
    // 對外狀態只由呼叫者自己組織的所有權節點決定，不讀 registry.anchors.status（ADR-0028 決議 2）。沒有節點就是等平台核對文件，已失效的節點同樣
    verification_status: toPropertyVerificationStatus(facts.nodeStatus === 'lapsed' ? null : facts.nodeStatus),
    // 階段只由呼叫者自己的物件與節點決定（MIL-221）。別的組織的申請與物件不影響它
    stage: propertyStage(facts),
    source: sourceOf(row, facts.requestKinds),
    name: row.name,
    address: row.address,
    type: row.type,
    size: row.size,
    default_rent: row.default_rent,
    note: row.note,
    equipment: facts.equipment ?? [],
    created_at: row.created_at.toISOString(),
    updated_at: isoOrNull(row.updated_at),
  };
}

/**
 * 來源申請的種類。registry.request_kinds_of 只回業者是呼叫者組織的申請，物件列的來源本來就是呼叫者自己的申請。
 * 讀取政策保證讀得到來源列就代表申請現在有效，所以這裡不另外判定有效。
 */
async function fetchRequestKinds(tx: OrgTx, requestIds: readonly string[]): Promise<Map<string, MandateRequestKind>> {
  if (requestIds.length === 0) return new Map();
  const { rows } = await tx.query<{ request_id: string; kind: MandateRequestKind }>('SELECT request_id, kind FROM registry.request_kinds_of($1::text[])', [
    [...new Set(requestIds)],
  ]);
  return new Map(rows.map((r) => [r.request_id, r.kind]));
}

/** 一批物件列的事實：建號、單位摘要、節點狀態、是否已成立。每一項都只讀呼叫者自己的資料。 */
async function loadFacts(tx: OrgTx, rows: readonly Row[]): Promise<Map<string, PropertyFacts>> {
  const unitIds = rows.map((r) => r.rental_unit_id);
  const requestKinds = await fetchRequestKinds(
    tx,
    rows.flatMap((r) => (r.source_request_id === null ? [] : [r.source_request_id])),
  );
  const anchors = await fetchAnchors(tx, unitIds);
  const units = await fetchUnits(tx, unitIds);
  const nodes = await fetchCurrentNodeStatuses(tx, [...new Set([...anchors.values()].map((a) => a.anchorId))]);
  // 有來源的列（業者因為申請而看得到的物件）沒有自己的節點。讀得到這一列就代表申請現在有效，物件已成立而且屋主的節點還活著
  // （讀取政策與 registry.get_anchors_for_units 都用 registry.request_valid_for_unit），所以核對狀態是已核對。
  // 自己登錄的列（沒有來源）不受影響。
  const equipment = await equipmentByUnit(tx, unitIds);
  const viaRequest = new Set(rows.filter((r) => r.source_request_id !== null).map((r) => r.rental_unit_id));
  return new Map(
    rows.map((r) => {
      const found = anchors.get(r.rental_unit_id);
      const nodeStatus: OwnershipStatus | null = !found ? null : viaRequest.has(r.rental_unit_id) ? 'verified' : (nodes.get(found.anchorId) ?? null);
      return [
        r.rental_unit_id,
        {
          anchor: found?.anchor ?? null,
          unit: units.get(r.rental_unit_id) ?? null,
          nodeStatus,
          established: found?.established ?? false,
          requestKinds,
          equipment: equipment.get(r.rental_unit_id),
        },
      ];
    }),
  );
}

/** 新的在前。ULID 隨時間遞增，所以 id DESC 就是建立時間由新到舊。預設只列物件與所有權已變更，登錄申請走 listRegistrations。 */
export async function listProperties(tx: OrgTx, options: { scope?: PropertyListScope } = {}): Promise<Property[]> {
  const { rows: all } = await tx.query<Row>(`SELECT ${COLUMNS} FROM org.properties ORDER BY id DESC`);
  const facts = await loadFacts(tx, all);
  // 只有來源列需要合併。沒有來源列時不多查一次分組，查詢數不隨資料量增加
  const hasSource = all.some((r) => r.source_request_id !== null);
  const rows = hasSource ? mergeSourceDuplicates(all, await fetchUnitGroups(tx, all.map((r) => r.rental_unit_id)), facts) : all;
  const listed = rows.map((r) => toProperty(r, facts.get(r.rental_unit_id)!));
  return options.scope === 'all' ? listed : listed.filter((p) => isListedAsProperty(p.stage));
}

/**
 * 兩位共有人各送一份申請給同一家業者時，業者在同一個物件的同一種單位有兩列來源列，各依自己的申請（MIL-210 後半資料段二）。
 * 列表與選單合併成一筆：同一個物件（分組鍵相同）、同一個後綴的來源列只留最早建立的那一列，當代表。
 * 兩份申請其中一份無效時，那一份的列讀不到，留下來的是另一份的列，業者仍然讀得到物件。
 * 自己登錄的列（沒有來源）不合併，行為與以前相同。
 */
function mergeSourceDuplicates(rows: readonly Row[], groupOf: Map<string, UnitGroupRow>, facts: Map<string, PropertyFacts>): Row[] {
  const earliest = new Map<string, Row>();
  for (const r of rows) {
    if (r.source_request_id === null) continue;
    const key = `${groupOf.get(r.rental_unit_id)?.group_key ?? `self:${r.rental_unit_id}`}:${facts.get(r.rental_unit_id)?.unit?.suffix ?? r.rental_unit_id}`;
    const current = earliest.get(key);
    if (!current || comesFirst(r, current)) earliest.set(key, r);
  }
  const keep = new Set([...earliest.values()].map((r) => r.id));
  return rows.filter((r) => r.source_request_id === null || keep.has(r.id));
}

/** 沒封存的優先，再取較早建立的。業者接受新的申請時，舊的來源列會封存，不能讓它代表這個租賃單位。 */
function comesFirst(a: Row, b: Row): boolean {
  if ((a.archived_at === null) !== (b.archived_at === null)) return a.archived_at === null;
  return a.created_at < b.created_at || (a.created_at.getTime() === b.created_at.getTime() && a.id < b.id);
}

/** 呼叫者自己的登錄申請（階段是 registration），新的在前。一份申請一筆。 */
export async function listRegistrations(tx: OrgTx): Promise<Registration[]> {
  const { rows } = await tx.query<Row>(`SELECT ${COLUMNS} FROM org.properties ORDER BY id DESC`);
  const facts = await loadFacts(tx, rows);
  return rows.flatMap((r) => toRegistration(r, facts.get(r.rental_unit_id)!) ?? []);
}

/** 階段不是登錄申請時回 null。 */
function toRegistration(row: Row, facts: PropertyFacts): Registration | null {
  const property = toProperty(row, facts);
  if (property.stage !== 'registration') return null;
  const step: RegistrationStep = registrationStep(facts.nodeStatus);
  return { ...property, stage: 'registration', step };
}

/** 一筆登錄申請。找不到、別的組織的、或階段不是登錄申請，一律回 null。 */
export async function getRegistration(tx: OrgTx, id: string): Promise<Registration | null> {
  const { rows } = await tx.query<Row>(`SELECT ${COLUMNS} FROM org.properties WHERE id = $1`, [id]);
  if (!rows[0]) return null;
  const facts = await loadFacts(tx, rows);
  return toRegistration(rows[0], facts.get(rows[0].rental_unit_id)!);
}

interface UnitGroupRow {
  unit_id: string;
  survivor_key: string;
  group_key: string;
}

/**
 * 單位對存續單位與分組鍵。registry 只能經函式讀，函式只回呼叫者組織有物件指向的單位。
 * survivor_key 與 group_key 是 md5，只能比對相同或不同，拿不到登記庫的 ID，也不得進回應。
 */
async function fetchUnitGroups(tx: OrgTx, unitIds: string[]): Promise<Map<string, UnitGroupRow>> {
  if (unitIds.length === 0) return new Map();
  const { rows } = await tx.query<UnitGroupRow>('SELECT * FROM registry.get_unit_groups($1::text[])', [unitIds]);
  return new Map(rows.map((r) => [r.unit_id, r]));
}

function toGroupUnit(row: Row, facts: PropertyFacts | undefined, requestKinds: ReadonlyMap<string, MandateRequestKind>): PropertyGroupUnit {
  const property = toProperty(row, { anchor: null, unit: facts?.unit ?? null, nodeStatus: null, established: false, requestKinds, equipment: facts?.equipment });
  return Object.fromEntries(
    Object.entries(property).filter(([key]) => key !== 'anchor' && key !== 'verification_status' && key !== 'stage'),
  ) as PropertyGroupUnit;
}

/**
 * 物件列表依物件分組（MIL-202）。一個物件一筆，底下是呼叫者組織自己的租賃單位，新的在前。
 * 規則：
 * - 只從呼叫者自己的 org.properties 出發。分組鍵由 registry.get_unit_groups 算，它不回別的組織的資料。
 * - 被合併的單位解析到存續單位。同一個存續單位有多列時只留一筆，名稱取較早建立的那一列。
 * - 組的 id 是整戶（後綴 0000）單位的營運資料 ID，沒有整戶時是後綴最小的單位。
 * - 核對狀態只讀呼叫者自己組織的所有權節點（RLS），取代表單位所屬錨點的節點。沒有節點與節點失效都是待平台核對文件。
 * - 階段（MIL-221）取代表單位所屬錨點的事實。預設只列物件與所有權已變更，登錄申請不列。
 * - 建號取代表單位的建號。撞號時是呼叫者自己填的鍵。
 * - 封存的單位照樣列出，帶 archived_at。
 */
export async function listPropertyGroups(tx: OrgTx, options: { scope?: PropertyListScope } = {}): Promise<PropertyGroup[]> {
  const { rows: all } = await tx.query<Row>(`SELECT ${COLUMNS} FROM org.properties ORDER BY (archived_at IS NOT NULL), created_at, id`);
  const groupOf = await fetchUnitGroups(tx, all.map((r) => r.rental_unit_id));

  // 同一個存續單位只留最早建立的那一列
  const seenSurvivors = new Set<string>();
  const rows = all.filter((r) => {
    const survivor = groupOf.get(r.rental_unit_id)?.survivor_key ?? `self:${r.rental_unit_id}`;
    if (seenSurvivors.has(survivor)) return false;
    seenSurvivors.add(survivor);
    return true;
  });

  const facts = await loadFacts(tx, rows);
  // 兩位共有人各送一份申請給同一家業者：同一個物件的同一種單位只留最早建立的來源列
  const merged = mergeSourceDuplicates(rows, groupOf, facts);

  const buckets = new Map<string, Row[]>();
  for (const r of merged) {
    const key = groupOf.get(r.rental_unit_id)?.group_key ?? `self:${r.rental_unit_id}`;
    buckets.set(key, [...(buckets.get(key) ?? []), r]);
  }

  const suffixOf = (r: Row) => facts.get(r.rental_unit_id)?.unit?.suffix ?? '9999';
  const groups = [...buckets.values()].map((members): PropertyGroup => {
    members.sort((a, b) => suffixOf(a).localeCompare(suffixOf(b)) || a.id.localeCompare(b.id));
    const rep = members[0];
    const repFacts = facts.get(rep.rental_unit_id)!;
    return {
      id: rep.id,
      verification_status: toPropertyVerificationStatus(repFacts.nodeStatus === 'lapsed' ? null : repFacts.nodeStatus),
      stage: propertyStage(repFacts),
      source: sourceOf(rep, repFacts.requestKinds),
      anchor: repFacts.anchor,
      address: rep.address,
      units: members.map((m) => toGroupUnit(m, facts.get(m.rental_unit_id), repFacts.requestKinds)),
    };
  });
  const listed = options.scope === 'all' ? groups : groups.filter((g) => isListedAsProperty(g.stage));
  return listed.sort((a, b) => (a.id < b.id ? 1 : a.id > b.id ? -1 : 0));
}

export async function getProperty(tx: OrgTx, id: string): Promise<Property | null> {
  const { rows } = await tx.query<Row>(`SELECT ${COLUMNS} FROM org.properties WHERE id = $1`, [id]);
  if (!rows[0]) return null;
  const facts = await loadFacts(tx, rows);
  return toProperty(rows[0], facts.get(rows[0].rental_unit_id)!);
}

export type RegisterPropertyResult =
  /** 登錄申請已建立。別的組織有沒有同一個鍵，這裡看不出來（ADR-0028 決議 1）。 */
  | { kind: 'created'; id: string }
  /** 鍵已被自己組織登錄。什麼都沒建，id 是自己既有的物件。 */
  | { kind: 'existing'; id: string };

/** 建立物件的列：待驗證錨點與 0000 單位、物件。不寫稽核，也不處理鍵。 */
async function insertPropertyRows(tx: OrgTx, input: PropertyInput): Promise<{ id: string; anchorId: string; unitId: string }> {
  const anchorId = newUlid();
  const unitId = newUlid();
  await tx.query('SELECT * FROM registry.create_pending_anchor($1, $2, $3, $4, $5, $6)', [
    anchorId,
    unitId,
    input.address,
    normalizeAddress(input.address).normalized,
    input.anchor?.latitude ?? null,
    input.anchor?.longitude ?? null,
  ]);

  const id = newUlid();
  await tx.query(
    `INSERT INTO org.properties (id, org_id, rental_unit_id, name, address, type, size, default_rent, note)
     VALUES ($1, current_setting('app.org_id', true), $2, $3, $4, $5, $6, $7, $8)`,
    [
      id,
      unitId,
      input.name,
      input.address,
      input.type ?? '整層住家',
      input.size,
      input.default_rent,
      input.note,
    ],
  );
  return { id, anchorId, unitId };
}

const REGISTER_SAVEPOINT = 'register_property';

/**
 * 建立物件（P0-06 AC5，ADR-0028 決議 1、2、6）。錨點、0000 單位、物件在同一個交易，任一失敗一起回滾。
 *
 * 登錄是申請，不佔建號（ADR-0031）。有鍵時最後登錄建號，結果只有兩種（見 RegisterPropertyResult）：
 * - 鍵已被自己組織登錄：用 savepoint 把這次建立的列與稽核事件全部退掉，回自己既有的物件。這是唯一的例外。
 * - 其他情況：物件留著，回傳相同的結果。別的組織有沒有登錄過同一個鍵，函式不讀也不回。
 * 格式錯誤等例外原樣丟出，呼叫端必須讓交易回滾。
 *
 * 登錄事件寫在登錄建號之前，與修正建號的做法一致。撞到自己組織時，savepoint 連同這筆事件一起退掉。
 */
export async function registerProperty(tx: OrgTx, input: PropertyInput): Promise<RegisterPropertyResult> {
  const key = input.anchor?.key;
  if (!key) {
    const { id, unitId } = await insertPropertyRows(tx, input);
    await auditPropertyCreate(tx, id, unitId);
    return { kind: 'created', id };
  }

  await tx.query(`SAVEPOINT ${REGISTER_SAVEPOINT}`);
  const { id, anchorId, unitId } = await insertPropertyRows(tx, input);
  await auditPropertyCreate(tx, id, unitId);
  // 登錄建號要在物件列之後：函式確認呼叫者組織有物件指向這個錨點
  let claim;
  try {
    claim = await claimAnchorKey(tx, anchorId, key);
  } catch (error) {
    rethrowAnchorError(error);
  }
  if (claim.kind === 'existing') {
    await tx.query(`ROLLBACK TO SAVEPOINT ${REGISTER_SAVEPOINT}`);
    await tx.query(`RELEASE SAVEPOINT ${REGISTER_SAVEPOINT}`);
    return { kind: 'existing', id: claim.propertyId };
  }
  await tx.query(`RELEASE SAVEPOINT ${REGISTER_SAVEPOINT}`);
  return { kind: 'created', id };
}

/** 稽核與業務資料同一個交易。payload 不放名稱與地址：canonical 寫入後刪不掉（ADR-0019 決議 5）。 */
async function auditPropertyCreate(tx: OrgTx, id: string, unitId: string): Promise<void> {
  await appendAudit(tx, { action: 'property.create', object: { type: 'property', id }, payload: { rental_unit_id: unitId } });
}

/**
 * 建立物件，回傳物件 ID。簡化版：撞到自己組織時回自己既有的物件 ID，其他情況回新物件 ID。
 * 要分辨結果的呼叫端（route）用 registerProperty。
 */
export async function createProperty(tx: OrgTx, input: PropertyInput): Promise<string> {
  return (await registerProperty(tx, input)).id;
}

export type SetAnchorKeyResult =
  /** 找不到物件（含別的組織的）。 */
  | { kind: 'not_found' }
  /** 登錄成立。anchor 是使用者填的鍵。別的組織有沒有同一個鍵，這裡看不出來（ADR-0028 決議 1）。 */
  | { kind: 'accepted'; anchor: PropertyAnchor }
  /** 鍵已被自己組織登錄。propertyId 是自己既有的物件，這個物件維持原樣。 */
  | { kind: 'existing'; propertyId: string }
  /** 物件已成立，修正建號改送審核台（MIL-201）。anchor 仍是目前的鍵，物件維持已核對。 */
  | { kind: 'rekey_requested'; anchor: PropertyAnchor };

const SET_KEY_SAVEPOINT = 'set_anchor_key';

/**
 * 補建號與修正建號：物件填上鍵。找不到物件（含別的組織的）回 not_found。
 * 結果見 SetAnchorKeyResult。物件已合併或停用丟 AnchorKeyLockedError，格式錯誤丟 AnchorKeyRejectedError，
 * 這兩種呼叫端必須讓交易回滾，因為 PostgreSQL 在函式丟錯後交易已中止。
 * 登錄事件寫在登錄建號之前，原因同 registerProperty。撞到自己組織時，savepoint 連同事件一起退掉。
 */
export async function setPropertyAnchorKey(tx: OrgTx, propertyId: string, key: AnchorKey): Promise<SetAnchorKeyResult> {
  const { rows } = await tx.query<{ rental_unit_id: string; source_request_id: string | null }>(
    'SELECT rental_unit_id, source_request_id FROM org.properties WHERE id = $1 FOR UPDATE',
    [propertyId],
  );
  if (!rows[0]) return { kind: 'not_found' };
  if (rows[0].source_request_id !== null) throw new SourcePropertyReadOnlyError();
  const unitId = rows[0].rental_unit_id;
  const current = await fetchUnitAnchor(tx, unitId);
  if (!current) return { kind: 'not_found' };

  await tx.query(`SAVEPOINT ${SET_KEY_SAVEPOINT}`);
  await appendAudit(tx, {
    action: 'property.anchor_key',
    object: { type: 'property', id: propertyId },
    payload: { rental_unit_id: unitId },
  });
  let claim;
  try {
    claim = await claimAnchorKey(tx, current.anchorId, key);
  } catch (error) {
    rethrowAnchorError(error);
  }
  if (claim.kind === 'existing') {
    await tx.query(`ROLLBACK TO SAVEPOINT ${SET_KEY_SAVEPOINT}`);
    await tx.query(`RELEASE SAVEPOINT ${SET_KEY_SAVEPOINT}`);
    return { kind: 'existing', propertyId: claim.propertyId };
  }
  await tx.query(`RELEASE SAVEPOINT ${SET_KEY_SAVEPOINT}`);
  const anchor = (await fetchUnitAnchor(tx, unitId))?.anchor;
  if (!anchor) return { kind: 'not_found' };
  return claim.kind === 'rekey_requested' ? { kind: 'rekey_requested', anchor } : { kind: 'accepted', anchor };
}

/**
 * 修改物件。找不到（含別的組織的物件）回 null。不改租賃單位。
 * 物件還沒成立（申請階段）或所有權已變更時，分租單位的物件列不得修改，丟 PropertyNotEstablishedError（MIL-222）。
 * 設備不在這裡改：設備是放在租賃單位裡的動產，從動產登記與修改（#527）。
 * 所有權已變更時，整戶單位的名稱、地址等欄位也不得改。申請階段的整戶單位維持能改，那是修改申請的內容。資料庫的觸發器是第二道。
 */
export async function updateProperty(tx: OrgTx, id: string, input: PropertyInput): Promise<Property | null> {
  // 鎖住這一列再讀：兩個修改重疊時，後到的看到的是前一個提交後的值，稽核的 changed 才不會漏
  const { rows: current } = await tx.query<Row>(`SELECT ${COLUMNS} FROM org.properties WHERE id = $1 FOR UPDATE`, [id]);
  if (!current[0]) return null;
  if (current[0].source_request_id !== null) throw new SourcePropertyReadOnlyError();
  const facts = (await loadFacts(tx, current)).get(current[0].rental_unit_id)!;
  const before = toProperty(current[0], { anchor: null, unit: null, nodeStatus: null, established: false, requestKinds: new Map() });
  const isSubletUnit = facts.unit !== null && facts.unit.suffix !== WHOLE_UNIT_SUFFIX;
  const stage = propertyStage(facts);
  if (isSubletUnit && !canBuildOnProperty({ stage })) throw new PropertyNotEstablishedError();
  // 所有權已變更的一方對物件唯讀：整戶單位的名稱、地址等欄位也不能改。登錄申請的內容維持能改。封存走 removeProperty，不受影響
  if (stage === 'ownership_changed' && contentChanged(before, input)) throw new PropertyNotEstablishedError();
  let rows: Row[];
  try {
    ({ rows } = await tx.query<Row>(
      `UPDATE org.properties
          SET name = $2, address = $3, type = COALESCE($4, type), size = $5, default_rent = $6,
              note = $7, updated_at = now()
        WHERE id = $1
        RETURNING ${COLUMNS}`,
      [id, input.name, input.address, input.type ?? null, input.size, input.default_rent, input.note],
    ));
  } catch (error) {
    rethrowNotEstablished(error);
  }
  if (!rows[0]) return null;
  const after = toProperty(rows[0], (await loadFacts(tx, rows)).get(rows[0].rental_unit_id)!);
  // 沒有任何欄位改變時不寫事件：只會增加鏈頭的鎖競爭與雜訊
  const changed = changedFields(before, after);
  if (changed.length > 0) {
    await appendAudit(tx, { action: 'property.update', object: { type: 'property', id }, payload: { changed } });
    // 刊登的公開欄位跟著物件更新，同一個交易（條例第 13 條第 1 項：廣告內容必須與事實相符）
    await syncListingsWithProperty(tx, after);
  }
  return after;
}

/** 輸入與目前的內容不同：名稱、地址、型態、坪數、預設租金、備註任一項（與資料庫觸發器的欄位相同，型態沒給代表不改）。 */
function contentChanged(before: Property, input: PropertyInput): boolean {
  return (
    before.name !== input.name ||
    before.address !== input.address ||
    (input.type !== undefined && input.type !== before.type) ||
    before.size !== input.size ||
    before.default_rent !== input.default_rent ||
    before.note !== input.note
  );
}

/** 整戶單位的後綴。分租單位從 0001 起。 */
const WHOLE_UNIT_SUFFIX = '0000';

const AUDITED_FIELDS = ['name', 'address', 'type', 'size', 'default_rent', 'note'] as const;

/** 被改動的欄位名稱，不含值。 */
function changedFields(before: Property, after: Property): string[] {
  return AUDITED_FIELDS.filter((f) => JSON.stringify(before[f]) !== JSON.stringify(after[f]));
}

export type RemovePropertyResult = 'deleted' | 'archived' | 'not_found';

const REMOVE_SAVEPOINT = 'remove_property';

/**
 * 刪除物件（P0-06 AC8，ADR-0025 決議 14，ADR-0031）。
 * - 物件有任何案件：改為封存，回 'archived'。重複封存不再寫稽核。
 * - 物件已成立：只能封存，不能刪除（資料庫的觸發器也擋）。沒有案件時同樣封存，回 'archived'。
 * - 登錄申請（未成立）而且沒有案件：同一份申請還有別的物件列時只刪這一列。這是最後一列時收回申請，回 'deleted'。節點失效、審核項目與個案結案、物件列刪除、
 *   錨點與租賃單位停用都由資料庫函式 registry.withdraw_registration 做。申請已被委託管理申請引用等情況不能收回，改為封存。
 * - 找不到（含別的組織的物件）：回 'not_found'。
 * 「有沒有案件」問 contract-links.ts 的接縫，它在同一個交易內查 org.cases 與 org.contracts，交出去的也算。
 */
export async function removeProperty(tx: OrgTx, id: string): Promise<RemovePropertyResult> {
  const { rows } = await tx.query<{ rental_unit_id: string; archived_at: Date | null; source_request_id: string | null }>(
    'SELECT rental_unit_id, archived_at, source_request_id FROM org.properties WHERE id = $1 FOR UPDATE',
    [id],
  );
  if (!rows[0]) return 'not_found';
  if (rows[0].source_request_id !== null) throw new SourcePropertyReadOnlyError();
  const { rental_unit_id: unitId, archived_at: archivedAt } = rows[0];

  const archive = async (): Promise<RemovePropertyResult> => {
    if (!archivedAt) {
      await tx.query('UPDATE org.properties SET archived_at = now(), updated_at = now() WHERE id = $1', [id]);
      await appendAudit(tx, { action: 'property.archive', object: { type: 'property', id }, payload: { rental_unit_id: unitId } });
    }
    return 'archived';
  };

  if (await hasCasesForProperty(id, tx)) return archive();
  if ((await fetchUnitAnchor(tx, unitId))?.established) return archive();

  // 同一份申請還有別的物件列（例如整戶與分租單位）：只刪這一列，申請的節點與錨點留給最後一列。
  const { rows: siblings } = await tx.query('SELECT 1 FROM registry.get_sibling_units($1) WHERE property_id <> $2 LIMIT 1', [unitId, id]);
  if (siblings.length > 0) {
    await tx.query('DELETE FROM org.properties WHERE id = $1', [id]);
    await appendAudit(tx, { action: 'property.delete', object: { type: 'property', id }, payload: { rental_unit_id: unitId } });
    return 'deleted';
  }

  // 稽核事件先寫（鎖的順序是組織鏈、平台鏈）。函式沒有收回時，savepoint 連同事件一起退掉
  await tx.query(`SAVEPOINT ${REMOVE_SAVEPOINT}`);
  await appendAudit(tx, { action: 'property.delete', object: { type: 'property', id }, payload: { rental_unit_id: unitId } });
  const outcome = await callWithdraw(tx, id);
  if (outcome === 'withdrawn') {
    await tx.query(`RELEASE SAVEPOINT ${REMOVE_SAVEPOINT}`);
    return 'deleted';
  }
  await tx.query(`ROLLBACK TO SAVEPOINT ${REMOVE_SAVEPOINT}`);
  await tx.query(`RELEASE SAVEPOINT ${REMOVE_SAVEPOINT}`);
  return archive();
}

export type WithdrawRegistrationResult =
  /** 申請已收回：節點失效、項目與個案結案、物件列刪除。 */
  | 'withdrawn'
  /** 找不到申請（含別的組織的）。 */
  | 'not_found'
  /** 物件已成立，不能收回，只能封存。這是呼叫者自己的資料。 */
  | 'established'
  /** 申請已被案件、合約、委託管理申請或住宅包租申請引用，不能收回。 */
  | 'in_use';

/**
 * 這份申請的錨點上，呼叫者組織所有送件的 ID 與檔案類型。收回成功之後，route 用它算出 FileStore 的謄本檔 key 並刪除。
 * 必須在收回之前呼叫：收回後物件列已刪，找不到錨點。找不到物件（含別的組織的）回空陣列。
 */
export async function listRegistrationTranscriptFiles(tx: OrgTx, propertyId: string): Promise<Array<{ submissionId: string; contentType: string }>> {
  const { rows } = await tx.query<{ rental_unit_id: string }>('SELECT rental_unit_id FROM org.properties WHERE id = $1', [propertyId]);
  if (!rows[0]) return [];
  const anchor = await fetchUnitAnchor(tx, rows[0].rental_unit_id);
  return anchor ? listTranscriptFilesOfAnchor(tx, anchor.anchorId) : [];
}

const WITHDRAW_SAVEPOINT = 'withdraw_registration';

async function callWithdraw(tx: OrgTx, propertyId: string): Promise<WithdrawRegistrationResult> {
  const { rows } = await tx.query<{ outcome: WithdrawRegistrationResult }>('SELECT outcome FROM registry.withdraw_registration($1)', [propertyId]);
  return rows[0].outcome;
}

/**
 * 收回登錄申請（MIL-221，ADR-0031）。只有未成立的申請能收回，只有申請所屬的組織能呼叫。
 * 回應只取決於呼叫者自己的資料：別人的申請、別人的物件、有沒有衝突個案，都不改變結果與稽核事件。
 * 稽核事件寫在收回之前（鎖的順序是組織鏈、平台鏈）。沒有收回時，savepoint 連同事件一起退掉，不留痕跡。
 * route 是 POST /api/registrations/[id]/withdraw，收回之後刪除謄本檔由 route 做（見 listRegistrationTranscriptFiles）。
 */
export async function withdrawRegistration(tx: OrgTx, propertyId: string): Promise<WithdrawRegistrationResult> {
  const { rows } = await tx.query<{ rental_unit_id: string }>('SELECT rental_unit_id FROM org.properties WHERE id = $1 FOR UPDATE', [propertyId]);
  if (!rows[0]) return 'not_found';
  await tx.query(`SAVEPOINT ${WITHDRAW_SAVEPOINT}`);
  await appendAudit(tx, {
    action: 'property.registration_withdraw',
    object: { type: 'property', id: propertyId },
    payload: { rental_unit_id: rows[0].rental_unit_id },
  });
  const outcome = await callWithdraw(tx, propertyId);
  if (outcome !== 'withdrawn') await tx.query(`ROLLBACK TO SAVEPOINT ${WITHDRAW_SAVEPOINT}`);
  await tx.query(`RELEASE SAVEPOINT ${WITHDRAW_SAVEPOINT}`);
  return outcome;
}

export type CreateSubletResult =
  | { kind: 'created'; id: string; unitId: string; suffix: string }
  | { kind: 'not_found' }
  | { kind: 'archived' }
  /** 物件還沒成立，或呼叫者自己的所有權節點不是已核對（MIL-222）。什麼都沒寫。 */
  | { kind: 'not_established' }
  /** 整戶有已完成且租期未屆滿的租賃合約，使用者還沒確認（P0-06 AC4）。 */
  | { kind: 'needs_confirmation' }
  /** 整戶有交給別的組織接手的案件占用，使用者還沒確認。不說租期與進度（#1594）。 */
  | { kind: 'occupied' };

// registry 函式丟出的 SQLSTATE（見 create_sublet_unit）
const PG_NO_DATA_FOUND = 'P0002'; // 來源單位不存在，或不是呼叫者組織的
const PG_OBJECT_NOT_IN_STATE = '55000'; // 錨點已合併或停用
const PG_INVALID_PARAMETER = '22023'; // 房號或樓層格式
const PG_PROGRAM_LIMIT = '54000'; // 單位後綴用完

/** 錨點已合併或停用時，使用者看到的文字。不提原因，與其他不能新增的情況一樣。 */
export const SUBLET_NOT_AVAILABLE_MESSAGE = '目前不能新增分租單位';

/** registry 拒絕新增分租單位（房號格式、錨點已合併、後綴用完）。呼叫端必須讓交易回滾。 */
export class SubletUnitRejectedError extends Error {}

/**
 * 在來源物件的錨點下新增分租單位與新物件，同一個交易（ADR-0025 決議 13）。
 * 單位後綴由 registry 函式在鎖住錨點後取下一號，從 0001 起。房號只存標籤。
 * 來源物件不是呼叫者組織的，等同找不到，所以不可能掛到別的組織的錨點。
 * 整戶有生效中的租賃合約而且 input.confirmed 不是 true 時，不建立，回 needs_confirmation。有交給別的組織接手的案件占用時回 occupied。
 */
export async function createSubletUnit(tx: OrgTx, sourcePropertyId: string, input: SubletInput): Promise<CreateSubletResult> {
  const { rows } = await tx.query<Row>(`SELECT ${COLUMNS} FROM org.properties WHERE id = $1 FOR UPDATE`, [sourcePropertyId]);
  const source = rows[0];
  if (!source) return { kind: 'not_found' };
  if (source.archived_at) return { kind: 'archived' };
  // 物件成立之前、所有權已變更之後，都不能新增分租單位（MIL-222）。判定與建立案件相同。資料庫的函式是第二道
  const sourceFacts = (await loadFacts(tx, [source])).get(source.rental_unit_id)!;
  if (!canBuildOnProperty({ stage: propertyStage(sourceFacts) })) return { kind: 'not_established' };

  if (!input.confirmed) {
    const wholePropertyId = await findWholePropertyId(tx, source.rental_unit_id);
    if (wholePropertyId && (await hasActiveLeaseForProperty(wholePropertyId, tx))) return { kind: 'needs_confirmation' };
    if (wholePropertyId && (await isOccupiedAfterHandover(wholePropertyId, tx))) return { kind: 'occupied' };
  }

  const unitId = newUlid();
  let suffix: string;
  try {
    const { rows: created } = await tx.query<{ suffix: string }>('SELECT * FROM registry.create_sublet_unit($1, $2, $3, $4)', [
      source.rental_unit_id,
      unitId,
      input.label,
      input.floor,
    ]);
    suffix = created[0].suffix;
  } catch (error) {
    const { code, message } = error as { code?: string; message?: string };
    if (code === PG_NO_DATA_FOUND) return { kind: 'not_found' };
    // 兩次讀取之間節點失效：資料庫的閘擋下。函式在新增單位之前丟出，什麼都沒寫
    if (code === PG_PROPERTY_NOT_ESTABLISHED) return { kind: 'not_established' };
    // 錨點已合併或停用時，資料庫的訊息提到合併。給使用者的文字用固定的一句，不提這件事。加入的共有人自己的節點已核對時不會走到這裡（MIL-225 資料段四）
    if (code === PG_OBJECT_NOT_IN_STATE) throw new SubletUnitRejectedError(SUBLET_NOT_AVAILABLE_MESSAGE);
    if (code === PG_INVALID_PARAMETER || code === PG_PROGRAM_LIMIT) {
      throw new SubletUnitRejectedError(message);
    }
    throw error;
  }

  const id = newUlid();
  try {
    await tx.query(
      `INSERT INTO org.properties (id, org_id, rental_unit_id, name, address, type, size, default_rent, note)
       VALUES ($1, current_setting('app.org_id', true), $2, $3, $4, $5, NULL, NULL, '')`,
      [id, unitId, input.name ?? `${source.name} ${input.label}`, source.address, input.type ?? '套房'],
    );
  } catch (error) {
    rethrowNotEstablished(error);
  }
  await appendAudit(tx, {
    action: 'property.sublet_create',
    object: { type: 'property', id },
    payload: { rental_unit_id: unitId, suffix },
  });
  return { kind: 'created', id, unitId, suffix };
}

/** 同一錨點下，呼叫者組織的整戶（後綴 0000）物件 ID。沒有（例如已刪除）回 null。 */
async function findWholePropertyId(tx: OrgTx, unitId: string): Promise<string | null> {
  const { rows } = await tx.query<{ property_id: string | null; unit_id: string; suffix: string }>(
    'SELECT property_id, unit_id, suffix FROM registry.get_sibling_units($1)',
    [unitId],
  );
  const whole = rows.find((r) => r.suffix === '0000');
  if (!whole) return null;
  if (whole.property_id !== null) return whole.property_id;
  // 業者因為申請持有的整戶：物件列有來源，定義者函式看不到，用 RLS 看得到的列找
  const { rows: own } = await tx.query<{ id: string }>('SELECT id FROM org.properties WHERE rental_unit_id = $1 ORDER BY created_at, id LIMIT 1', [whole.unit_id]);
  return own[0]?.id ?? null;
}

/** 與這個營運資料同屬一個物件的、呼叫者組織自己的營運資料與租賃單位，依後綴排序。找不到回 null。 */
export async function listSiblingUnits(tx: OrgTx, propertyId: string): Promise<SiblingUnit[] | null> {
  const { rows: own } = await tx.query<{ rental_unit_id: string }>('SELECT rental_unit_id FROM org.properties WHERE id = $1', [propertyId]);
  if (!own[0]) return null;
  const { rows: found } = await tx.query<{ property_id: string | null; unit_id: string }>(
    'SELECT property_id, unit_id FROM registry.get_sibling_units($1)',
    [own[0].rental_unit_id],
  );
  const units = await fetchUnits(
    tx,
    found.map((r) => r.unit_id),
  );
  // 業者因為有效的申請持有的單位，定義者函式看不到它的物件列（property_id 是空值）。由這裡用 RLS 看得到的列補，同一個單位有多列時，未封存的優先（續約後舊來源列已封存、新的沒封存），其次取最早建立的，和 listPropertyGroups 同一個順序（#1216）
  const { rows: props } = await tx.query<{ id: string; rental_unit_id: string; name: string; archived_at: Date | null }>(
    `SELECT id, rental_unit_id, name, archived_at FROM org.properties
      WHERE id = ANY($1::text[]) OR rental_unit_id = ANY($2::text[])
      ORDER BY (archived_at IS NOT NULL), created_at, id`,
    [found.flatMap((r) => (r.property_id === null ? [] : [r.property_id])), found.filter((r) => r.property_id === null).map((r) => r.unit_id)],
  );
  const propById = new Map(props.map((p) => [p.id, p]));
  const firstOfUnit = new Map<string, (typeof props)[number]>();
  for (const p of props) if (!firstOfUnit.has(p.rental_unit_id)) firstOfUnit.set(p.rental_unit_id, p);
  return found.flatMap((r) => {
    const unit = units.get(r.unit_id);
    const prop = r.property_id === null ? firstOfUnit.get(r.unit_id) : propById.get(r.property_id);
    if (!unit || !prop) return [];
    return [{ ...unit, property_id: prop.id, name: prop.name, archived_at: isoOrNull(prop.archived_at) }];
  });
}
