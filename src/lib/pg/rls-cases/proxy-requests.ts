// 代辦申請（MIL-258，migration 0090_proxy_requests，ADR-0033）。一張新的 registry 表，九個 app_rw 能執行的定義者函式。
// MIL-265（migration 0090_proxy_requests）再加六個：屋主的戶籍地址、通訊地址與聯絡電話（個資）的寫入、業者讀取與補填連結。
// 申請本體沿用 registry.mandate_requests（已在 mandate-requests.ts 登記）。
// 這些函式的參數是申請 ID 或碼的雜湊，不是物件、錨點或租賃單位 ID，所以沒有「A 組織的物件」可探測，probe 填 null。
// 跨組織與無效碼的逐位元比對寫在 src/lib/proxy-requests/*.test.ts 與 src/app/api/proxy-confirm、proxy-requests 的 route 測試。
import type { DefinerOnlyTable, RegistryFunctionCase, RegistryTableCase, RlsRegistration } from './types';

const registryTables: Record<string, RegistryTableCase> = {
  'registry.proxy_owners': {
    purpose:
      '代辦帳號的對照：屋主確認代辦申請時，平台替屋主建立的組織、使用者、party 與來源申請。只有 registry.proxy_confirm_begin 寫入。判斷一個組織或 party 是不是代辦帳號，查這張表（MIL-258）',
  },
};

const definerOnlyTables: Record<string, DefinerOnlyTable> = {
  'registry.proxy_owners': {
    reason:
      '代辦帳號的對照（MIL-258）。只由 registry.proxy_confirm_begin 寫入，app_rw 沒有任何權限。列的內容只有編號，沒有個資。' +
      '業者端的函式不回傳其中任何一欄，所以業者分不出屋主的組織與帳號編號。registry.case_lessor_sign_in 只回三種狀態之一（#1784）',
  },
};

const NO_OBJECT_ID =
  '參數是申請 ID 或碼的雜湊，不是物件或租賃單位的 ID，沒有「A 組織的物件」可探測。跨組織與無效碼的逐位元比對在 proxy-requests 的測試（MIL-258）';

const registryFunctions: Record<string, RegistryFunctionCase> = {
  'registry.case_lessor_sign_in': {
    probe: null,
    reason:
      '在案件所在組織的交易裡判斷應收期別由誰取消時呼叫（#1784，migration 0630）。參數是案件編號，不是物件或租賃單位的編號，沒有「A 組織的物件」可探測。別的組織的案件、不存在的案件、已交出去的案件與營運者脈絡都回 not_ready，絕不回 proxy_only',
    disclosure: {
      kind: 'none',
      reason:
        '只回三種狀態之一：自己組織的這件案件，現在的出租人有人能自己登入操作、全部使用代辦帳號，或兩者都不是。代辦申請是業者自己建立的，業者本來就知道這位屋主沒有自己的帳號；有沒有人能登入操作，是業者要告訴使用者「請誰去按」時必須知道的事。不回是哪一位、帳號編號與屋主的組織',
    },
  },
  'registry.create_proxy_request': {
    probe: null,
    reason: `業者組織的 admin 或 staff 專用，呼叫者組織必須有通過驗證的對應業別，否則回零列。viewer 與營運者脈絡 42501。${NO_OBJECT_ID}`,
    disclosure: {
      kind: 'none',
      reason:
        '寫入函式。只回剛建立的申請本身（ID、種類、狀態、建立與失效時間），不含碼、屋主姓名與代填內容。代填資料原樣存起來，不查建號有沒有被登錄，所以回應不因別人是否登錄過同一個建號而不同。不建立任何屋主的組織、使用者或 party',
    },
  },
  'registry.revoke_proxy_link': {
    probe: null,
    reason: `業者組織的 admin 或 staff 專用。別的組織的申請、一般申請與不存在的申請都回 not_found。${NO_OBJECT_ID}`,
    disclosure: {
      kind: 'none',
      reason: '寫入函式。只回結果代碼（revoked、already_revoked、not_found、not_open、no_transcript），不含任何個資與別的組織的資料',
    },
  },
  'registry.reissue_proxy_link': {
    probe: null,
    reason: `業者組織的 admin 或 staff 專用。別的組織的申請、一般申請與不存在的申請都回 not_found。${NO_OBJECT_ID}`,
    disclosure: {
      kind: 'none',
      reason: '寫入函式。只回結果代碼與新的連結失效時間，不含碼（碼由呼叫端產生，函式只收到雜湊）與任何個資',
    },
  },
  'registry.proxy_requests_for_practice': {
    probe: null,
    reason: `業者組織的成員專用，只回呼叫者組織自己的代辦申請。別的組織的申請、一般申請與不存在的申請都回零列。${NO_OBJECT_ID}`,
    disclosure: {
      kind: 'none',
      reason:
        '只回業者自己建立的申請、業者自己填的屋主姓名，與四個階段之一（待屋主確認、屋主已確認且平台核對中、核對未通過、已送出）。' +
        '不回屋主有沒有開過連結、有沒有否認、核對未通過的原因、個案、屋主組織與代辦帳號的編號、核對紀錄 ID。讀節點時暫時切到屋主組織，讀完還原，只取節點的狀態是否為 failed',
    },
  },
  'registry.proxy_link_view': {
    probe: null,
    reason: `公開入口專用，必須是 control 脈絡，否則 42501。碼 256 位元，查不出別的碼。一般申請的碼與各種無效的碼一律回零列。${NO_OBJECT_ID}`,
    disclosure: {
      kind: 'none',
      reason:
        '設計上回給持有連結的屋主：業者名稱與統編（業者自己的公開資訊）、業者代填的屋主姓名、物件地址與建號的鍵。' +
        '不回物件是否在平台、核對狀態、別人的申請、組織與代辦帳號的編號、謄本與連結的期限。沒有任何寫入',
    },
  },
  'registry.proxy_confirm_begin': {
    probe: null,
    reason: `公開入口專用，必須在新屋主組織的脈絡呼叫（app.org_id 與 app.party_id 等於傳入的新 ID），否則 42501。無效的碼回零列，什麼都不寫。${NO_OBJECT_ID}`,
    disclosure: {
      kind: 'none',
      reason:
        '寫入函式。只回申請 ID（呼叫者剛用碼確認的那一份）。建立代辦帳號的 party 只有業者填的姓名與平台產生的保留網域 email，沒有真實的聯絡方式。' +
        '在業者的稽核鏈寫一筆行為者是系統的事件，payload 是空的',
    },
  },
  'registry.proxy_decline': {
    probe: null,
    reason: `公開入口專用，必須是 control 脈絡，否則 42501。無效的碼回零列。${NO_OBJECT_ID}`,
    disclosure: {
      kind: 'none',
      reason: '寫入函式。只回申請 ID（呼叫者剛用碼否認的那一份）。不建立任何屋主的資料。業者端讀不到否認',
    },
  },
  'registry.proxy_confirm_peek': {
    probe: null,
    reason: `公開入口專用，必須是 control 脈絡，否則 42501。無效的碼回零列。${NO_OBJECT_ID}`,
    disclosure: {
      kind: 'none',
      reason: '只回代傳謄本的 FileStore key 與 SHA-256，給伺服器端程式在開交易之前讀檔。route 不回給前端。不含任何個資，沒有寫入',
    },
  },
  'registry.proxy_requests_ready_to_submit': {
    probe: null,
    reason:
      `補送排程專用（MIL-258 資料段二，migration 0090_proxy_requests）。必須在沒有成員身分的組織脈絡呼叫（有 app.party_id 或營運者脈絡丟 42501）。` +
      `只回呼叫者組織自己的代辦申請，不是代辦帳號的組織回零列。${NO_OBJECT_ID}`,
    disclosure: {
      kind: 'none',
      reason:
        '唯讀函式。只回呼叫者組織自己的代辦申請 ID、代辦帳號的 party 與租賃單位 ID，給排程設定脈絡用，route 不回給前端。' +
        '沒確認、已否認、已失效、謄本轉不成與物件還沒成立的申請一律零列。物件已成立的判斷呼叫既有的 registry.submittable_unit_ids',
    },
  },
  'registry.proxy_record_forward_failure': {
    probe: null,
    reason: `必須在該代辦帳號的組織脈絡呼叫（app.org_id 與 app.party_id 等於 proxy_owners 裡這份申請的組織與 party），否則 42501。${NO_OBJECT_ID}`,
    disclosure: {
      kind: 'none',
      reason: '寫入函式。只回申請 ID，寫入 proxy_forward_failed_at。業者端只經 proxy_requests_for_practice 讀到「核對未通過」，讀不到原因',
    },
  },
  'registry.proxy_record_owner_contact': {
    probe: null,
    reason: `必須在該代辦帳號的組織脈絡呼叫（app.org_id 與 app.party_id 等於 proxy_owners 裡這份申請的組織與 party），否則 42501。${NO_OBJECT_ID}`,
    disclosure: {
      kind: 'none',
      reason:
        '寫入函式。只回申請 ID 與結果代碼（recorded、required、not_needed），不回三項的內容。屋主確認的同一個交易寫入 proxy_owner_contact。' +
        '只有委託管理申請蒐集，其他種類丟掉（MIL-265）',
    },
  },
  'registry.request_mandator_contact': {
    probe: null,
    reason: `業者組織專用，條件同 request_manager：申請是呼叫者組織的，而且現在對至少一個單位有效。別人拿申請 ID 問，一律零列，逐位元相同。營運者脈絡 42501。${NO_OBJECT_ID}`,
    disclosure: {
      kind: 'none',
      reason:
        '回代辦申請的屋主自己填的戶籍地址、通訊地址與聯絡電話，只回給受託的業者，用途只有一個：平台帶入委託管理合約草稿，契約第十五點要印這三項（公告第 15 點）。' +
        '一般申請與屋主還沒填時零列，不會蓋掉委託人本人登入填的值。屋主確認時已同意業者看到申請資料（request_principal_sharing），三項的告知見回報（MIL-265）',
    },
  },
  'registry.proxy_contact_status': {
    probe: null,
    reason: `業者組織的成員專用，只回呼叫者組織自己的代辦申請。別的組織的申請、一般申請與不存在的申請都回零列。${NO_OBJECT_ID}`,
    disclosure: {
      kind: 'none',
      reason: '只回屋主填三項的狀態（not_needed、awaiting、filled、missing、closed），不回三項的內容與屋主有沒有開過連結',
    },
  },
  'registry.issue_proxy_contact_link': {
    probe: null,
    reason: `業者組織的 admin 或 staff 專用。別的組織的申請、一般申請與不存在的申請都回 not_found。${NO_OBJECT_ID}`,
    disclosure: {
      kind: 'none',
      reason: '寫入函式。只回結果代碼與新的補填期限，不含碼（碼由呼叫端產生，函式只收到雜湊）與任何個資',
    },
  },
  'registry.proxy_contact_link_view': {
    probe: null,
    reason: `公開入口專用，必須是 control 脈絡，否則 42501。碼 256 位元，查不出別的碼。確認連結的碼、一般申請的碼與各種無效的碼一律回零列。${NO_OBJECT_ID}`,
    disclosure: {
      kind: 'none',
      reason:
        '設計上回給持有補填連結的屋主：業者名稱與統編（業者自己的公開資訊）、業者代填的屋主姓名、物件地址（送出之後代填資料已清掉，是空值）。' +
        '不回已填的三項，不回物件是否在平台與核對狀態。沒有任何寫入',
    },
  },
  'registry.proxy_contact_fill': {
    probe: null,
    reason: `公開入口專用，必須是 control 脈絡，否則 42501。無效的碼回零列，什麼都不寫。${NO_OBJECT_ID}`,
    disclosure: {
      kind: 'none',
      reason:
        '寫入函式。只回申請 ID（呼叫者剛用碼補填的那一份）。補填後碼立刻換成隨機的雜湊，連結只能用一次。' +
        '同時記錄屋主讀過並同意的告知版本與時間。在業者的稽核鏈寫一筆行為者是系統的事件，payload 只有告知版本，不放三項',
    },
  },
};

export const proxyRequestsRls: RlsRegistration = { registryTables, registryFunctions, definerOnlyTables };
