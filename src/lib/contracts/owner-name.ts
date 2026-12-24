import { getMandateItems } from '../mandate-schedule/repository';
import type { OrgTx } from '../pg/with-tx';
import { loadContractRoutingFacts } from '../signature-routing/repository';
import type { RoutingFacts } from '../signature-routing/types';
import type { Contract, ContractFields } from '../types';
import { getContractCaseId } from './repository';

// 契約上屋主那一方的姓名（#1286，ADR-0093 決議 16）。
//
// 委託管理、委託租賃、包租、租賃（自營、代管與仲介成交）的契約，屋主那一方（委託人或出租人）印平台核對過的姓名或名稱：
// 屋主組織已核對的節點，目前那一份送件裡屋主主張的姓名。不印帳號的顯示名稱，也不印組織名稱。法人屋主是公司名稱。
// 取用條件（哪一份送件、誰讀得到）只寫在資料庫函式 registry.unit_owner_names（migration 0460），這裡不另外判斷。
//
// 什麼時候帶入：
// - 建立草稿時帶入（create-draft.ts）。
// - 每次存檔時重新帶入（PUT /api/contracts/[id]）。請求裡的姓名一律丟掉，畫面上不能改。
// - 複製為新草稿時帶入（repository.ts 的 copyContractAsDraft），之後記錄的交付日不會在送簽前被清空。
// - 送簽前重新帶入（send-check.ts 的 refreshFieldsForSend），所以既有草稿也會更正。內容改變時，資料庫照既有規則清空審閱期的交付日。
// - 讀草稿、預覽 PDF 時在記憶體帶入（withPlatformParties），畫面與送簽的相同。
// 已送簽與已完成的契約不變（ADR-0006）。
//
// 擋下送簽（send-check.ts）：沒有可用的姓名、姓名含遮罩字元、委託標的的姓名不同。線上與紙本相同，不用其他名稱代替。
// 訊息寫明誰能處理（送簽前檢查的畫面因此不另加「請洽平台營運人員處理」，send-plan.ts 的 OWNERS）：
// - 物件還沒有通過核對的送件（或業者的申請已結束，兩者不分辨）：屋主送件、平台核對；業者確認申請仍然有效。
// - 已核對但姓名含遮罩字元或沒有可用的姓名：已核對的物件不收新的送件（#1367），目前洽平台營運人員處理。
// - 姓名不同：業者分開建立案件。

/** 擋下送簽的原因碼。 */
export type OwnerNameCode = 'owner_name_missing' | 'owner_name_masked' | 'owner_name_mismatch';

export type OwnerNameResolution = { ok: true; name: string } | { ok: false; code: OwnerNameCode; message: string };

/** 擋下訊息裡屋主那一方的稱呼。 */
export type OwnerRole = '委託人' | '出租人';

/** 委託管理與委託租賃的屋主是委託人，包租與租賃是出租人。 */
export function ownerRoleOf(contractType: Contract['contract_type']): OwnerRole {
  return contractType === 'management' || contractType === 'letting_mandate' ? '委託人' : '出租人';
}

/** 一個租賃單位與資料庫函式回的姓名（每個屋主組織一個）。label 是使用者認得的名稱（物件名稱）。 */
export interface UnitOwnerNames {
  label: string;
  names: readonly string[];
}

/**
 * 遮罩字元：謄本與平台的遮罩用「○」，常見的還有「◯」「〇」「●」與星號。姓名含其中任何一個就不是完整的姓名。
 * 「〇」（U+3007）是國字的零，人名幾乎不用；公司名稱真的用到時，請屋主改用「零」送件。
 */
const MASK_CHARS = /[○◯〇●*＊]/;

const missing = (label: string): OwnerNameResolution => ({
  ok: false,
  code: 'owner_name_missing',
  // 資料庫函式的各種零列情況（還沒核對、業者的申請已結束等）回應相同（0460），所以訊息同時寫兩種處理方式，不分辨是哪一種
  message: `「${label}」沒有平台核對過的屋主姓名。請屋主送出出租權源文件，等平台核對通過後再送簽；業者經由申請取得這個物件時，請先確認申請仍然有效`,
});

/** 已核對的物件不收新的送件（#1367），所以不寫「請屋主重新送件」，寫目前能處理的人。 */
const VERIFIED_FIX = '已核對的物件目前不收新的送件，請洽平台營運人員處理';

/** 每個單位的姓名合成契約上的一個姓名。缺、遮罩、不同時回擋下的原因。 */
export function resolveOwnerName(units: readonly UnitOwnerNames[], role: OwnerRole = '委託人'): OwnerNameResolution {
  if (units.length === 0) return missing('租賃單位');
  const picked: { label: string; name: string }[] = [];
  for (const unit of units) {
    const names = [...new Set(unit.names.map((n) => n.trim()).filter((n) => n !== ''))];
    // 資料庫函式沒有回列：物件還沒有通過核對的送件。回了列但都是空白：已核對，卻沒有可用的姓名
    if (unit.names.length === 0) return missing(unit.label);
    if (names.length === 0) {
      return { ok: false, code: 'owner_name_missing', message: `「${unit.label}」核對過的送件沒有可用的屋主姓名。${VERIFIED_FIX}` };
    }
    for (const name of names) {
      if (MASK_CHARS.test(name)) {
        return {
          ok: false,
          code: 'owner_name_masked',
          message: `「${unit.label}」核對過的屋主姓名「${name}」含遮罩字元，不能印在契約上。${VERIFIED_FIX}`,
        };
      }
      picked.push({ label: unit.label, name });
    }
  }
  const distinct = new Set(picked.map((p) => p.name));
  if (distinct.size > 1) {
    return {
      ok: false,
      code: 'owner_name_mismatch',
      message: `${role === '委託人' ? '委託標的' : '租賃標的'}的屋主姓名不同：${picked.map((p) => `「${p.label}」是${p.name}`).join('，')}。一份契約只能有一位${role}，請分開建立案件`,
    };
  }
  return { ok: true, name: picked[0].name };
}

/** 草稿上的姓名：可用時是它，不可用時空著（送簽前檢查擋下並說明原因）。 */
export const draftOwnerName = (resolved: OwnerNameResolution): string => (resolved.ok ? resolved.name : '');

/** 一個租賃單位：ID 與使用者認得的名稱。 */
export interface OwnerUnit {
  rentalUnitId: string;
  label: string;
}

/** 讀每個單位的姓名再合成。 */
export async function resolveOwnerNameOfUnits(tx: OrgTx, units: readonly OwnerUnit[], role: OwnerRole = '委託人'): Promise<OwnerNameResolution> {
  const named: UnitOwnerNames[] = [];
  for (const unit of units) {
    const { rows } = await tx.query<{ owner_name: string }>('SELECT owner_name FROM registry.unit_owner_names($1)', [unit.rentalUnitId]);
    named.push({ label: unit.label, names: rows.map((r) => r.owner_name) });
  }
  return resolveOwnerName(named, role);
}

/** 契約的甲方是不是屋主。轉租的甲方是包租業者；租賃只有自營、代管與仲介成交的出租人是屋主。 */
export function ownerIsPartyA(contractType: Contract['contract_type'], routing: RoutingFacts | null): boolean {
  switch (contractType) {
    case 'management':
    case 'letting_mandate':
    case 'master_lease':
      return true;
    case 'lease':
      return routing !== null && routing.documentType === 'lease' && routing.caseKind === 'lease';
    case 'sublease':
      return false;
  }
}

/**
 * 契約涵蓋的租賃單位：委託管理是委託標的清單，其他是案件的標的。案件沒有標的時（舊資料）用契約的物件。
 * label 是呼叫者組織自己那一列的物件名稱。
 */
async function unitsOf(tx: OrgTx, contract: Pick<Contract, 'id' | 'contract_type' | 'property_id'>, caseId: string): Promise<OwnerUnit[]> {
  if (contract.contract_type === 'management') {
    return (await getMandateItems(tx, contract.id)).filter((i) => i.rentalUnitId).map((i) => ({ rentalUnitId: i.rentalUnitId!, label: i.propertyName }));
  }
  const label = `(SELECT p.name FROM org.properties p WHERE p.rental_unit_id = u.rental_unit_id ORDER BY p.id = $2 DESC, p.created_at LIMIT 1)`;
  const { rows } = await tx.query<{ rental_unit_id: string; label: string | null }>(
    `SELECT u.rental_unit_id, ${label} AS label FROM (
       SELECT t.rental_unit_id, 0 AS ord, t.created_at FROM org.case_targets t WHERE t.case_id = $1 AND t.rental_unit_id IS NOT NULL
       UNION ALL
       SELECT p.rental_unit_id, 1, p.created_at FROM org.properties p
        WHERE p.id = $2 AND p.rental_unit_id IS NOT NULL
          AND NOT EXISTS (SELECT 1 FROM org.case_targets t WHERE t.case_id = $1 AND t.rental_unit_id IS NOT NULL)
     ) u ORDER BY u.ord, u.created_at`,
    [caseId, contract.property_id],
  );
  return rows.map((r) => ({ rentalUnitId: r.rental_unit_id, label: r.label ?? '租賃單位' }));
}

/**
 * 這份契約的屋主姓名。甲方不是屋主時回 null（不適用）。
 * 只看掛在案件下的契約：契約都由案件建立（ADR-0030），沒有案件的是舊資料，照原樣，不帶入也不擋下。
 */
export async function resolveContractOwnerName(tx: OrgTx, contract: Pick<Contract, 'id' | 'contract_type' | 'property_id'>): Promise<OwnerNameResolution | null> {
  const caseId = await getContractCaseId(tx, contract.id);
  if (caseId === null) return null;
  let routing: RoutingFacts | null = null;
  if (contract.contract_type === 'lease') {
    const loaded = await loadContractRoutingFacts(tx, contract.id);
    routing = loaded.ok ? loaded.facts : null;
  }
  if (!ownerIsPartyA(contract.contract_type, routing)) return null;
  return resolveOwnerNameOfUnits(tx, await unitsOf(tx, contract, caseId), ownerRoleOf(contract.contract_type));
}

/** 契約上屋主那一方的姓名欄位。 */
export function ownerNameOf(contract: Pick<Contract, 'contract_type' | 'fields'> & { fields: ContractFields }): string {
  const fields = contract.fields as unknown as Record<string, unknown>;
  const value = contract.contract_type === 'management' || contract.contract_type === 'letting_mandate' ? fields.mandatorName : fields.landlordName;
  return typeof value === 'string' ? value : '';
}

/**
 * 把姓名寫進屋主那一方的欄位：租賃與包租是出租人，委託管理與委託租賃是委託人（委託租賃另有標的的所有權人）。
 * 契約本文、簽署欄、附件、點點簽的簽署人與不動產說明書都讀這些欄位。
 */
export function withOwnerName(contractType: Contract['contract_type'], fields: ContractFields, name: string): ContractFields {
  switch (contractType) {
    case 'lease':
    case 'master_lease':
      return { ...fields, landlordName: name } as ContractFields;
    case 'management':
      return { ...fields, mandatorName: name } as ContractFields;
    case 'letting_mandate': {
      const f = fields as Extract<Contract, { contract_type: 'letting_mandate' }>['fields'];
      return { ...f, mandatorName: name, property: { ...f.property, owners: name } };
    }
    case 'sublease':
      return fields;
  }
}

/**
 * 草稿重新帶入屋主姓名。姓名可用時寫入；不可用時保留 `fallback`（存檔時是原本存的姓名，請求裡的值不收），送簽前檢查會擋下。
 * 不適用（甲方不是屋主）時原樣回傳。
 */
export async function refreshOwnerName(tx: OrgTx, contract: Contract, fields: ContractFields, fallback?: string): Promise<ContractFields> {
  const resolved = await resolveContractOwnerName(tx, contract);
  if (resolved === null) return fields;
  if (resolved.ok) return withOwnerName(contract.contract_type, fields, resolved.name);
  return fallback === undefined ? fields : withOwnerName(contract.contract_type, fields, fallback);
}
