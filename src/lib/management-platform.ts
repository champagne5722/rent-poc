import { getCaseSourceRequestId } from './case-store/repository';
import { getContractCaseId } from './contracts';
import { applyPlatformManagementData, type ManagementPlatformData } from './management-notice-fields';
import { getMandateItems } from './mandate-schedule/repository';
import type { MandateItem } from './mandate-schedule';
import type { OrgTx } from './pg/with-tx';
import { getMyRegistration } from './practice-entities/applicant';
import { loadPlatformPractitioner } from './practitioner-assignment/seat-person';
import type { ManagementContractFields, RightsScope } from './types';

// 委託管理合約擬約時，平台帶入的資料（MIL-212 資料段一，範本 v3 的平台帶入欄位，MIL-238）。
// 全部由伺服器端依「案件的來源申請」與業者自己的登錄資料讀取，呼叫端不能傳入，使用者在草稿裡填的值也一律丟掉（`applyManagementNoticeInput`）。
//
// 來源：
// - 受託人：業者的執業主體（公司名稱、統一編號）與委託管理業別的登記證字號（registry.my_registration）。
// - 管理人員：席位已指派時用指派的人（#1665），還沒指派時用申請接受時指派的人員（registry.request_manager）。姓名、證書字號與 email 取自登錄與帳號。
//   改派只換席位，不動申請。契約印的人必須和簽章的人相同，所以席位優先。委託租賃的經紀人也是這個順序（letting-mandate/platform.ts）。
// - 每個單位的建號與委託人的權利範圍：registry.request_unit_marks。只有委託人自己的應有部分，沒有其他共有人的資料。
//   沒有所有權部的舊物件，權利範圍不帶，契約印「未填」，送簽前檢核擋下（不放行沒核對過的內容）。
// - 委託人的戶籍地址、通訊地址與聯絡電話：只有代辦申請有（registry.request_mandator_contact，MIL-265）。屋主在代辦確認頁自己填，
//   存在申請上。一般申請的委託人自己登入填，函式回零列，不會蓋掉委託人填的值。
// 申請無效（結束、失效、屋主賣掉房子）時，這些函式都回零列，對應的欄位不帶，送簽前也會被出租權源的檢查擋下。

export interface UnitMarkRow {
  rental_unit_id: string;
  building_no: string | null;
  rights_kind: 'whole' | 'share' | 'unknown';
  share_num: string | number | null;
  share_den: string | number | null;
}

function gcd(a: number, b: number): number {
  return b === 0 ? a : gcd(b, a % b);
}

export function rightsScopeOf(row: UnitMarkRow): RightsScope | undefined {
  if (row.rights_kind === 'whole') return { kind: 'whole' };
  if (row.rights_kind !== 'share' || row.share_num === null || row.share_den === null) return undefined;
  const num = Number(row.share_num);
  const den = Number(row.share_den);
  if (!Number.isSafeInteger(num) || !Number.isSafeInteger(den) || num <= 0 || den <= 0) return undefined;
  const divisor = gcd(num, den);
  const reduced = { num: num / divisor, den: den / divisor };
  return reduced.num === reduced.den ? { kind: 'whole' } : { kind: 'share', ...reduced };
}

/**
 * 代辦申請的屋主填的三項。沒有（一般申請、屋主還沒填、申請無效、別的組織的申請）時回 undefined。
 * 包租契約書 v6 的草稿也用它帶入出租人的地址與電話（contracts/create-draft.ts，#1317）。代辦確認目前只替委託管理的申請記這三項，
 * 所以包租通常讀不到，由業者手填。
 */
export async function loadProxyMandatorContact(tx: OrgTx, requestId: string): Promise<ManagementPlatformData['mandatorContact']> {
  const { rows } = await tx.query<{ registered_address: string; mailing_address: string; phone: string }>(
    'SELECT registered_address, mailing_address, phone FROM registry.request_mandator_contact($1)',
    [requestId],
  );
  const row = rows[0];
  return row ? { registeredAddress: row.registered_address, mailingAddress: row.mailing_address, phone: row.phone } : undefined;
}

/**
 * 依申請與清單，讀平台要帶入的資料。清單的列要有租賃單位（`rentalUnitId`），沒有的列不帶資料。
 * 資料以清單的 `propertyId` 為鍵，與 `fields.units` 一致。
 */
export async function loadManagementPlatformData(
  tx: OrgTx,
  requestId: string,
  items: readonly Pick<MandateItem, 'propertyId' | 'rentalUnitId'>[],
  contractId: string | null,
): Promise<ManagementPlatformData> {
  const data: ManagementPlatformData = {};

  const registration = await getMyRegistration(tx);
  const management = registration?.licenses.find((l) => l.kind === 'management');
  if (registration) data.entity = { name: registration.name, taxId: registration.taxId, ...(management?.permitNo ? { licenseNo: management.permitNo } : {}) };

  const manager = await loadPlatformPractitioner(tx, requestId, contractId, 'rental_housing_manager');
  if (manager) data.manager = manager;

  const marks = (await tx.query<UnitMarkRow>('SELECT rental_unit_id, building_no, rights_kind, share_num::text AS share_num, share_den::text AS share_den FROM registry.request_unit_marks($1)', [requestId])).rows;
  const byUnit = new Map(marks.map((m) => [m.rental_unit_id, m]));
  const units: NonNullable<ManagementPlatformData['units']> = {};
  for (const item of items) {
    const mark = item.rentalUnitId ? byUnit.get(item.rentalUnitId) : undefined;
    if (!mark) continue;
    const rightsScope = rightsScopeOf(mark);
    units[item.propertyId] = {
      ...(mark.building_no ? { buildingNo: mark.building_no } : {}),
      ...(rightsScope ? { rightsScope } : {}),
      // 申請有效，物件已成立而且屋主持有，才有這一列，所以核對結果是已核對
      platformVerified: true,
    };
  }
  data.units = units;

  const mandatorContact = await loadProxyMandatorContact(tx, requestId);
  if (mandatorContact) data.mandatorContact = mandatorContact;
  return data;
}

/**
 * 草稿合約讀取時帶入代辦申請的屋主填的三項（MIL-265），只在記憶體，不寫回。
 * 業者請屋主補填之後，不必先存檔，擬約畫面就看得到。沒有來源申請或沒有三項時原樣回傳。
 */
export async function withProxyMandatorContact(tx: OrgTx, contractId: string, fields: ManagementContractFields): Promise<ManagementContractFields> {
  const caseId = await getContractCaseId(tx, contractId);
  const requestId = caseId ? await getCaseSourceRequestId(tx, caseId) : null;
  const mandatorContact = requestId ? await loadProxyMandatorContact(tx, requestId) : undefined;
  return mandatorContact ? applyPlatformManagementData(fields, { mandatorContact }) : fields;
}

/** 讀合約目前的清單與來源申請，把平台資料寫進欄位快照，回傳新物件。合約沒有來源申請（舊資料）時原樣回傳。 */
export async function refreshManagementPlatformFields(
  tx: OrgTx,
  contractId: string,
  fields: ManagementContractFields,
  items?: readonly MandateItem[],
): Promise<ManagementContractFields> {
  const caseId = await getContractCaseId(tx, contractId);
  const requestId = caseId ? await getCaseSourceRequestId(tx, caseId) : null;
  if (!requestId) return fields;
  return applyPlatformManagementData(fields, await loadManagementPlatformData(tx, requestId, items ?? (await getMandateItems(tx, contractId)), contractId));
}
