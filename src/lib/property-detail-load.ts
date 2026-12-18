import { loadListingAccess, type ListingAccess } from './listings/eligibility';
import { authorize, bindAccessContext, checkAccess, Forbidden } from './authorize';
import { hostRoleOn, listAvailableCaseKinds, listCaseSummaries, type CaseSummary } from './case-store';
import { requestContext } from './current-request-context';
import { getLatestListingForProperty, type Listing } from './listings';
import { getPropertyOwnership, getRekeyState } from './ownership';
import { getPropertyRoster } from './ownership/roster-repository';
import { withTx } from './pg/database';
import { isUlid } from './pg/ulid';
import { getProperty, listSiblingUnits } from './properties';
import type { HostRole } from './cases';
import { toDbContext } from './request-context';
import type { Property, PropertyAnchorRekey, PropertyCaseKind, PropertyOwnership, PropertyOwnershipRoster, SiblingUnit } from './types';

// 物件詳情的資料載入（MIL-177、MIL-209）。詳情頁在 server component 呼叫它，client component 只管畫面與操作。
// 讀的資料與原本詳情頁打的三支 GET API 相同：物件、同一個物件下的租賃單位、出租權源文件的核對狀態。
// 另外帶出這個物件的案件，內容與 GET /api/cases?property_id= 相同。

export interface PropertyDetailData {
  property: Property;
  /** 同一個物件下自己組織的租賃單位，含目前這一個。 */
  units: SiblingUnit[];
  /** 出租權源文件的核對狀態與送件紀錄。 */
  ownership: PropertyOwnership;
  /**
   * 所有權部（MIL-223）：共有的類型、共有人數、每一列的遮罩姓名與應有部分、自己是哪一列。
   * 呼叫者在這個物件上沒有已核對的節點（還沒通過核對、只有營運資料列）時是 null。
   */
  roster: PropertyOwnershipRoster | null;
  /** 這個物件的案件（MIL-209，GET /api/cases?property_id=）。沒有列出案件的權限時是空陣列。 */
  cases: CaseSummary[];
  /**
   * 目前組織能對這個物件建立的案件種類（MIL-209、MIL-205，與 GET /api/properties/[id] 的 available_case_kinds 相同）。
   * 物件沒通過核對或已封存時是空陣列，畫面據此決定入口出不出現。
   */
  availableCaseKinds: PropertyCaseKind[];
  /** 目前組織在這個物件上的角色（#855 丙段，由關係推導）。建約精靈用它算分流條件的預覽。 */
  hostRole: HostRole;
  /**
   * 最新一筆修正建號的狀態（MIL-219 畫面段，與 GET /api/properties/[id]/anchor-key 的 rekey 相同）。
   * 只給已成立的物件：登錄申請不載入，所有權已變更的物件不顯示。沒送過修正是 status 為 none，讀不到是 null。
   */
  rekey?: PropertyAnchorRekey | null;
  /** 這個物件最近的一筆刊登（#763，GET /api/properties/[id]/listing 的 data）。沒有刊登時是 null。 */
  listing: Listing | null;
  /** 目前身分能不能建立、修改、發布與下架刊登（property.manage）。被規則擋下的原因由 API 回傳，畫面不預判。 */
  canManageListing: boolean;
  /** 有沒有刊登權，與發布時能指定的經紀人（#855）。 */
  listingAccess: ListingAccess;
}

export type PropertyDetailLoad =
  | ({ kind: 'ok' } & PropertyDetailData)
  // 這一筆是登錄申請（MIL-221）：頁面導向 /registrations/[id]。只有自己組織的資料會走到這裡
  | { kind: 'registration' }
  // 格式錯誤的 ID、別的組織的 ID、不存在的 ID、沒有查看權限，對外同一個畫面（P0-02 AC1，ADR-0023 決議 6）
  | { kind: 'not_found' }
  // 不是組織身分
  | { kind: 'forbidden' };

/**
 * 載入一個物件的詳情。沒登入時丟 Unauthenticated，由頁面導向登入。
 * 只給 server component 用；route handler 走 inOrgTx，才能把拒絕轉成 401、403 的回應。
 */
export async function loadPropertyDetail(id: string): Promise<PropertyDetailLoad> {
  const rc = await requestContext();
  if (rc.kind !== 'org') return { kind: 'forbidden' };
  if (!isUlid(id)) return { kind: 'not_found' };
  try {
    const read = await withTx(toDbContext(rc), async (tx) => {
      bindAccessContext(tx, rc);
      await authorize(tx, 'property.read', { type: 'property', id });
      const property = await getProperty(tx, id);
      if (!property) return null;
      // 階段只由呼叫者自己的資料決定。申請沒有分租單位、案件與建案入口，不載入它們
      if (property.stage === 'registration') return 'registration' as const;
      const units = (await listSiblingUnits(tx, id)) ?? [];
      const ownership = await getPropertyOwnership(tx, id, rc.partyId);
      if (!ownership) return null;
      const roster = await getPropertyRoster(tx, id);
      // 案件是輔助資訊：沒有 case.list 權限時，詳情照常顯示，案件區顯示空狀態
      const cases = (await checkAccess(tx, 'case.list', { type: 'org' })).allowed ? await listCaseSummaries(tx, { propertyId: id }) : [];
      // 封存的物件不能建。主辦的角色由關係決定（#855 丙段）
      const hostRole = await hostRoleOn(tx, property.rental_unit_id);
      const availableCaseKinds = property.archived_at ? [] : await listAvailableCaseKinds(tx, { orgId: rc.orgId, hostRole }, property);
      const rekey = property.stage === 'property' ? await getRekeyState(tx, id) : null;
      const listing = await getLatestListingForProperty(tx, id);
      const canManageListing = (await checkAccess(tx, 'property.manage', { type: 'org' })).allowed;
      return { property, units, ownership, roster, cases, availableCaseKinds, hostRole, rekey, listing, canManageListing, listingAccess: await loadListingAccess(tx, property) };
    });
    if (read === 'registration') return { kind: 'registration' };
    return read ? { kind: 'ok', ...read } : { kind: 'not_found' };
  } catch (error) {
    if (error instanceof Forbidden) return { kind: 'not_found' };
    throw error;
  }
}
