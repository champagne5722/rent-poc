import { expect } from 'vitest';
import { useTxDriver as installTxDriver } from '../pg/database';
import { tapQueries } from '../pg/driver-test-kit';
import { pgliteDriver } from '../pg/drivers';
import type { TxDriver } from '../pg/executor';
import type { RouteDb } from '../pg/route-test-kit';

// 守門：經手方切到資料所在的組織之後，交易裡呼叫了哪些 registry 的函式（#1594 預審「之後再說」1）。只給測試引用。
//
// 為什麼要守：registry 的定義者函式多數只看 app.org_id。屋主處理接手的案件時，app.org_id 是前一手業者的組織，
// 函式會把屋主當成業者回答。參數由這件案件的資料推得時沒有問題；參數是請求帶進來的第二個編號時，
// 屋主就能問到業者其他案件、其他屋主的資料，而每張表的 handled_only 政策管不到定義者函式。
//
// 做法：包住資料庫驅動，記下每個交易在切過去之後（org.enter_handled_record 回了一列）到切回來之前，
// SQL 文字裡直接呼叫的 registry 函式。用到這個驅動的測試在最後呼叫 expectSwitchedCallsReviewed：
// 出現沒有登記在下面的函式，測試失敗。新增一支在接手的案件上呼叫 registry 函式的 API 時，先確認下面三件事之一成立，再登記：
//   own      函式自己認得切過來的交易（看 org.acting_org()、org.handling_elsewhere() 或 org.is_handed_over），不把屋主當成業者。
//   derived  參數全部由這件案件的資料推得（案件、合約或它們的租賃單位、來源申請），沒有任何一個來自請求。
//   plain    不看呼叫者是哪個組織，切不切過去答案都相同（產生編號、純計算、依編號查登記的資料）。
// 看不到的範圍：資料庫函式與政策內部再呼叫的 registry 函式不在 SQL 文字裡，記不到。

export type SwitchedCallKind = 'own' | 'derived' | 'plain';

export interface SwitchedRegistryCalls {
  driver: TxDriver;
  /** 切過去之後呼叫到的函式，例如 `registry.on_behalf_movables`。 */
  seen: Set<string>;
}

export function recordSwitchedRegistryCalls(base: TxDriver): SwitchedRegistryCalls {
  const seen = new Set<string>();
  const driver = tapQueries(base, () => {
    let switched = false;
    return (sql, rowCount) => {
      // 切過去時回一列（案件與資料所在的組織），還原或不是經手方時回零列
      if (/\borg\.enter_handled_record\s*\(/.test(sql)) {
        switched = rowCount > 0;
        return;
      }
      if (!switched) return;
      for (const match of sql.matchAll(/\bregistry\.([a-z0-9_]+)\s*\(/g)) seen.add(`registry.${match[1]}`);
    };
  });
  return { driver, seen };
}

/** 把 route 測試資料庫的驅動換成會記錄的那一個。在 kit.reset() 之後呼叫：reset 會裝回沒有記錄的驅動。 */
export async function installSwitchedCallRecorder(kit: Pick<RouteDb, 'asOwner'>): Promise<SwitchedRegistryCalls> {
  const recorded = recordSwitchedRegistryCalls(pgliteDriver(await kit.asOwner(async (db) => db)));
  installTxDriver(recorded.driver);
  return recorded;
}

/** 審過的函式與理由。 */
export const REVIEWED_SWITCHED_CALLS: Readonly<Record<string, { kind: SwitchedCallKind; why: string }>> = {
  // 參數是案件或合約的編號，函式先問 org.is_handed_over 或 org.is_closed_to_caller。
  // 0573 之後，切過來的交易問到自己沒有經手的編號時，這兩個判斷回「不是你的」，所以業者其他的案件與合約問不到
  'registry.case_brokered': { kind: 'own', why: '案件編號；org.is_closed_to_caller(case)' },
  'registry.case_co_owned': { kind: 'own', why: '案件編號；org.is_closed_to_caller(case)' },
  'registry.case_co_owner_consent_met': { kind: 'own', why: '案件編號；org.is_closed_to_caller(case)' },
  'registry.case_prerequisites': { kind: 'own', why: '案件編號；org.is_closed_to_caller(case)。只回前提的種類與有效與否' },
  'registry.case_receipt_cash': { kind: 'own', why: '案件編號；org.is_closed_to_caller(case)' },
  'registry.case_term_overlap': { kind: 'own', why: '案件編號；org.is_handed_over(case)。回應不含別的案件的編號與當事人' },
  'registry.check_co_owner_consent_for_contract': { kind: 'own', why: '合約編號；org.is_closed_to_caller(contract)' },
  'registry.co_owner_consent_summary': { kind: 'own', why: '合約編號；org.is_handed_over(contract)。成員資格看 org.acting_org()（0570）' },
  'registry.complete_request_for_case': { kind: 'own', why: '案件與它的來源申請；案件必須是 org.is_handed_over 放行的那一件' },
  'registry.mark_request_contract_sent': { kind: 'own', why: '同上' },
  'registry.on_behalf_movables': { kind: 'own', why: '案件編號；切過來時回動作的組織（屋主）自己的動產（0573）' },
  // 依租賃單位查。函式只看 app.org_id，切過來時會以業者的身分回答，所以呼叫端的單位必須由這件案件推得
  'registry.caller_unit_grants': {
    kind: 'derived',
    why: '只回申請的編號與種類。呼叫端 src/lib/ownership/consent-facts.ts 的單位取自合約綁的物件列，不來自請求',
  },
  'registry.rental_unit_history_for': {
    kind: 'derived',
    why: '呼叫端 listOwnCaseHistoryOfCase 的單位取自這件案件的標的，而且只留 own 的列；業者沒有交給呼叫者的案件由 org.formerly_handled 濾掉',
  },
  'registry.request_kinds_of': {
    kind: 'derived',
    why: '只回申請的種類。呼叫端 src/lib/properties/repository.ts 的申請編號取自讀得到的物件列；切過來時 handled_only 只開放接手案件的租賃單位那一列',
  },
  'registry.unit_owner_names': {
    kind: 'derived',
    why: '呼叫端 src/lib/contracts/owner-name.ts 的單位取自合約綁的物件列。函式給任意單位會回那個單位的屋主姓名，所以單位不得來自請求',
  },
  // 不看 app.org_id：給哪個組織呼叫、切不切過去，答案都相同
  'registry.get_anchors_for_units': { kind: 'plain', why: '依租賃單位編號回建物的登記錨點，不比對呼叫者的組織' },
  'registry.get_unit_details': { kind: 'plain', why: '依租賃單位編號回單位的層次與標示，不比對呼叫者的組織' },
};

/** 這個測試檔裡，切過去之後呼叫到的函式都審過。 */
export function expectSwitchedCallsReviewed(seen: ReadonlySet<string>): void {
  expect([...seen].filter((name) => !(name in REVIEWED_SWITCHED_CALLS)).sort()).toEqual([]);
}
