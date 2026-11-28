// registry 的物件（anchors 表）、租賃單位、編碼參照表與相關函式（MIL-81、143、145、196、221）。
// 這些函式處理產權資料，不回傳執業人員個資，disclosure 一律登記為「不揭露」（MIL-165）。
import { newUlid } from '../ulid';
import type { DefinerOnlyTable, RegistryFunctionCase, RegistryTableCase, RlsRegistration } from './types';

const registryTables: Record<string, RegistryTableCase> = {
  'registry.anchors': { purpose: '物件。established_at 空值是登錄申請，有值是已成立的物件（MIL-221）' },
  'registry.rental_units': { purpose: '租賃單位' },
  'registry.areas': { purpose: '縣市與鄉鎮市區編碼表（參照）' },
  'registry.sections': { purpose: '段碼表（參照）' },
};

const registryFunctions: Record<string, RegistryFunctionCase> = {
  'registry.create_pending_anchor': {
    probe: null,
    reason: '呼叫端自己給新 ID，只建不讀，沒有可探測的目標',
    disclosure: { kind: 'none', reason: '寫入函式，只回呼叫端自己給的錨點 ID 與單位 ID' },
  },
  'registry.assign_anchor_key': {
    probe: (tx, { anchorId }) =>
      tx.query('SELECT * FROM registry.assign_anchor_key($1, $2, $3, $4, $5, NULL, $6)', [anchorId, 'A', '01', '0001', '1', newUlid()]),
    reason: '以物件 ID 補建號與修正建號，呼叫者組織沒有營運資料指向該物件就失敗，與物件不存在的錯誤相同',
    disclosure: {
      kind: 'none',
      reason:
        '寫入函式（MIL-144、MIL-196、MIL-221）。登錄是申請，函式只把建號存進呼叫者自己的錨點，不讀別的組織的任何東西，所以回傳值不可能因別人而不同。回傳結果代碼、呼叫者自己提出的審核單號、呼叫者自己組織的物件 ID。不含執業人員資料',
    },
  },
  'registry.withdraw_registration': {
    probe: null,
    reason:
      '以物件 ID（org.properties.id）收回登錄申請，探測目標只有錨點與單位 ID，沒有物件 ID。別的組織的物件與不存在的物件得到相同的 not_found，不刪任何列，由 registration-application.test.ts 以完整的組織成員脈絡逐位元比對，route 層由 src/app/api/registrations/registrations.route.test.ts 比對列表、詳情與收回的回應（MIL-221）',
    disclosure: {
      kind: 'none',
      reason:
        '寫入函式（MIL-221）。回傳結果代碼：withdrawn、not_found、established、in_use。結果只取決於呼叫者自己的申請與自己的物件、案件、合約，不因別的組織的申請或個案而不同。平台鏈的事件只放後來一方自己的組織 ID。不含執業人員資料',
    },
  },
  'registry.get_anchors_for_units': {
    probe: async (tx, { unitId }) =>
      (await tx.query('SELECT * FROM registry.get_anchors_for_units($1::text[])', [[unitId]])).rows,
    reason: '以單位 ID 讀物件的建號與是否已成立',
    disclosure: { kind: 'none', reason: '回傳呼叫者組織自己的物件建號（地段、建號、座標）與是否已成立。建號與成立都只描述呼叫者自己的物件，隔離由上面的 probe 驗證。不含執業人員資料' },
  },
  // MIL-145
  'registry.create_sublet_unit': {
    probe: (tx, { unitId }) => tx.query('SELECT * FROM registry.create_sublet_unit($1, $2, $3, NULL)', [unitId, newUlid(), '301']),
    reason:
      '以來源單位 ID 在同一錨點下新增分租單位，來源不是呼叫者組織的就失敗（P0002）。物件還沒成立或呼叫者自己的節點不是已核對時失敗（PE001，MIL-222）。閘在 P0002 之後，別人的單位與不存在的單位得到相同的 P0002',
    disclosure: {
      kind: 'none',
      reason: '寫入函式，回傳錨點 ID、單位 ID 與後綴。PE001 只出現在呼叫者自己的單位上，不因別的組織的申請或物件而不同（MIL-222）',
    },
  },
  'registry.get_unit_details': {
    probe: async (tx, { unitId }) => (await tx.query('SELECT * FROM registry.get_unit_details($1::text[])', [[unitId]])).rows,
    reason: '以單位 ID 讀單位資料與顯示編碼要用的編碼',
    disclosure: { kind: 'none', reason: '回傳呼叫者組織自己的租賃單位資料，隔離由上面的 probe 驗證。不含執業人員資料' },
  },
  // MIL-202
  'registry.get_unit_groups': {
    probe: async (tx, { unitId }) => (await tx.query('SELECT * FROM registry.get_unit_groups($1::text[])', [[unitId]])).rows,
    reason: '以單位 ID 讀單位對存續單位與分組鍵，物件列表依物件分組用。呼叫者組織沒有物件指向的單位得到空結果',
    disclosure: {
      kind: 'none',
      reason:
        '只回呼叫者組織自己的單位 ID，加上存續單位與存續錨點 ID 的 md5。存續單位可能屬於別的組織，所以不回原始 ID，只能比對相同或不同。隔離由上面的 probe 驗證。不含執業人員資料',
    },
  },
  'registry.get_sibling_units': {
    probe: async (tx, { unitId }) => (await tx.query('SELECT * FROM registry.get_sibling_units($1)', [unitId])).rows,
    reason:
      '以單位 ID 讀同一錨點下呼叫者組織的單位：自己的物件列指向的單位，加上因為有效的申請持有的單位（業者，property_id 是空值，由呼叫端用 RLS 看得到的列補）。別的組織的單位與申請無效時回空結果',
    disclosure: {
      kind: 'none',
      reason: '回傳呼叫者組織自己的同錨點單位，隔離由上面的 probe 驗證。屋主的回應不因為業者建了分租單位而改變。不含執業人員資料與屋主的任何資料',
    },
  },
};

const definerOnlyTables: Record<string, DefinerOnlyTable> = {
  'registry.anchors': { reason: '物件，全域一份。經 registry.create_pending_anchor 等函式存取（MIL-81）' },
  'registry.rental_units': { reason: '租賃單位，全域一份。經 registry.create_pending_anchor 等函式存取（MIL-81）' },
  'registry.areas': { reason: '縣市與鄉鎮市區編碼表（參照）。執行期不讀，seed 檔由 migration 載入（MIL-143）' },
  'registry.sections': { reason: '段碼表（參照）。執行期不讀，seed 檔由 migration 載入（MIL-143）' },
};

export const registryCoreRls: RlsRegistration = { registryTables, registryFunctions, definerOnlyTables };
