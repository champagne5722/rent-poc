// 申請：委託管理申請與住宅包租申請（MIL-206，spec MIL-193，ADR-0029、ADR-0030）。
// 兩張表都放 registry，app_rw 沒有任何權限，讀寫都經定義者函式。每個函式的政策（誰能呼叫、回什麼、為什麼）
// 寫在 migration 0080_mandate_requests 的函式註解，與 Linear MIL-206 的留言。
// 這些函式的參數是申請 ID 或碼的雜湊，不是物件、錨點或租賃單位 ID，所以沒有「A 組織的物件」可探測，probe 填 null。
// 跨組織與無效碼的逐位元比對寫在 src/lib/pg/mandate-requests-schema.test.ts 與 src/app/api/mandate-requests 的 route 測試。
import { newUlid } from '../ulid';
import type { DefinerOnlyTable, RegistryFunctionCase, RegistryTableCase, RlsRegistration } from './types';

const registryTables: Record<string, RegistryTableCase> = {
  'registry.mandate_requests': {
    purpose:
      '申請本體：業者產生的委託管理申請與住宅包租申請。含碼的雜湊、業者代填的資料與謄本、屋主組織的綁定、送出與收回時間。跨業者與屋主兩個組織，所以不放 org 表（MIL-206）',
  },
  'registry.mandate_request_units': {
    purpose: '申請含的租賃單位。屋主送出時寫入。屋主送出時查「租賃單位已被佔用」只讀屋主自己組織的申請（MIL-206）',
  },
  'registry.request_case_units': {
    purpose:
      '委託管理案件涵蓋的租賃單位的鏡像（案件 ID、租賃單位、申請 ID、組織）。只有定義者觸發器寫入，內容是案件目前合約的清單與申請涵蓋的單位的交集。已完成的申請的有效判定讀它（MIL-212）',
  },
  'registry.request_mandate_scopes': {
    purpose:
      '委託管理申請完成的那一刻，抄下已完成的合約清單上每個單位的委託範圍（申請 ID、租賃單位、案件 ID、組織、範圍）。只有定義者觸發器 snapshot_mandate_scopes 寫入。代操作的事實載入器讀它，不讀業者自己能寫的清單（MIL-212 資料段二）',
  },
  'registry.request_cases': {
    purpose:
      '案件與申請的連結的鏡像（案件 ID、申請 ID、組織、租賃單位、案件種類、狀態）。只有 org.cases 的觸發器 cases_source_sync 寫入。已完成的申請的有效判定（registry.request_valid_for_unit）讀它，不讀業者自己能寫的 org.cases（MIL-239）',
  },
};

const definerOnlyTables: Record<string, DefinerOnlyTable> = {
  'registry.mandate_requests': {
    reason:
      '申請本體（MIL-206）。只經 registry.create_mandate_request 等定義者函式讀寫，app_rw 沒有任何權限。業者端的函式不回傳屋主組織、綁定與確認時間，所以屋主有沒有打開連結，業者看不出來',
  },
  'registry.mandate_request_units': {
    reason: '申請含的租賃單位（MIL-206）。只經 registry.submit_mandate_request 寫入，app_rw 沒有任何權限',
  },
  'registry.request_case_units': {
    reason:
      '委託管理案件涵蓋的租賃單位的鏡像（MIL-212）。只由定義者觸發器寫入，app_rw 沒有任何權限。清單的列是業者自己能寫的，但必須是來源申請涵蓋的單位（contract_mandate_items_guard），所以業者最多讓申請對「申請原本就含的單位」有效，不能擴張到申請之外。合約送出之後清單不能再改',
  },
  'registry.request_mandate_scopes': {
    reason:
      '委託範圍的快照（MIL-212 資料段二）。只由定義者觸發器 snapshot_mandate_scopes 寫入，app_rw 沒有任何權限，只經 registry.on_behalf_mandate 讀。清單（org.contract_mandate_items）是業者自己能寫的表，所以完成之後的代操作判定不讀它',
  },
  'registry.request_cases': {
    reason:
      '案件與申請的連結的鏡像（MIL-239）。只由 org.cases 上的定義者觸發器寫入，app_rw 沒有任何權限。業者改自己案件的狀態時，鏡像跟著改，但結束的案件（closed、aborted、terminated、expired）不能改回進行中，所以業者不能靠改案件狀態讓已完成的申請繼續有效',
  },
};

const NO_OBJECT_ID = '參數是申請 ID 或碼的雜湊，不是物件或租賃單位的 ID，沒有「A 組織的物件」可探測。跨組織與無效碼的逐位元比對在 mandate-requests-schema.test.ts 與 route 測試（MIL-206）';

const registryFunctions: Record<string, RegistryFunctionCase> = {
  'registry.create_mandate_request': {
    probe: null,
    reason: `業者專用，呼叫者組織必須有通過驗證的對應業別，否則 42501。${NO_OBJECT_ID}`,
    disclosure: {
      kind: 'none',
      reason:
        '寫入函式。只回傳剛建立的申請本身（ID、種類、狀態、建立與失效時間），不含碼、不含屋主或別的組織的任何資料。代填資料原樣存起來，不查建號有沒有被登錄，所以回應不因別人是否登錄過同一個建號而不同',
    },
  },
  'registry.reissue_mandate_request_link': {
    probe: null,
    reason: `業者組織的 admin 或 staff 專用。別的組織的申請、代辦申請與不存在的申請都回 not_found。${NO_OBJECT_ID}`,
    disclosure: {
      kind: 'none',
      reason:
        '寫入函式。只回結果代碼（reissued、not_found、not_open）與新的連結失效時間，不含碼（碼由呼叫端產生，函式只收到雜湊）與任何個資。' +
        '屋主有沒有綁定連結不影響結果代碼，所以業者探不出屋主有沒有開過連結（MIL-206 驗收 13）',
    },
  },
  'registry.mandate_request_link_view': {
    probe: null,
    reason: `登入前可呼叫，任何脈絡。碼 256 位元，查不出別的碼。${NO_OBJECT_ID}`,
    disclosure: {
      kind: 'none',
      reason:
        '設計上回業者自己的公開資訊：業者名稱、統編與已驗證的業別（ADR-0029），給持有連結的人看，這是矩陣裡「統編」欄位的唯一例外，且沒有自然人的資料。無效的碼一律回零列，不區分原因。不含代填資料、屋主、綁定與否、物件資料',
    },
  },
  'registry.mandate_requests_for_practice': {
    probe: null,
    reason: `業者專用，只回呼叫者組織自己的申請，別的組織的申請與不存在的申請都回零列。${NO_OBJECT_ID}`,
    disclosure: {
      kind: 'none',
      reason:
        '只回業者自己建立的申請與代填資料，加上業者自己指派的管理人員的任職 ID（MIL-210，不含管理人員的名稱與證號）與未接受、已結束的時間與一方。不回屋主組織、綁定與確認的時間，所以屋主打開連結、登入、綁定但沒送出，業者讀到的內容逐位元相同。不含屋主的 email 與名稱、證號、統編以外的個資',
    },
  },
  'registry.claim_mandate_request': {
    probe: null,
    reason: `屋主組織專用，業者與平台組織一律回 not_owner，不論碼有沒有效。已被別的組織綁定、過期、已送出、已收回、查無此碼，一律回 unavailable。${NO_OBJECT_ID}`,
    disclosure: {
      kind: 'none',
      reason: '寫入函式。只回結果代碼與呼叫者自己綁定的申請 ID，不含業者以外的任何資料，也不區分碼無效的原因',
    },
  },
  'registry.mandate_requests_for_owner': {
    probe: null,
    reason: `屋主組織專用，只回 owner_org_id 等於呼叫者組織的申請。沒綁定的連結、別的屋主組織的申請與不存在的申請都回零列。${NO_OBJECT_ID}`,
    disclosure: {
      kind: 'none',
      reason:
        '回綁定的屋主組織自己的申請，含已接受、未接受、已結束的狀態與時間，以及結束的是哪一方（MIL-210）。不回管理人員的任職 ID 與任何個資，管理人員的姓名在合約上才揭露，也沒有任何原因欄位。業者名稱與統編（業者自己的公開資訊，且屋主已用連結看過）、已驗證的業別、業者代填的資料。不回業者端的建立者、別的申請或業者的任何自然人資料，不回謄本的檔案 key',
    },
  },
  'registry.mandate_request_transcript_for_owner': {
    probe: null,
    reason: `屋主組織專用，只回呼叫者組織綁定、待屋主確認、沒失效而且有代傳謄本的申請，其餘回零列。${NO_OBJECT_ID}`,
    disclosure: {
      kind: 'none',
      reason: '回業者代傳謄本的檔案 key 與謄本表單欄位，給伺服器端轉成屋主組織的謄本，route 不得回給前端。不含業者的個資',
    },
  },
  'registry.confirm_mandate_request_draft': {
    probe: null,
    reason: `屋主組織專用，申請必須是呼叫者組織綁定的，租賃單位必須是呼叫者組織自己的。${NO_OBJECT_ID}`,
    disclosure: {
      kind: 'none',
      reason: '寫入函式。只回結果代碼與呼叫者自己的租賃單位 ID。不改 draft，所以業者端看到的申請不因屋主確認而改變',
    },
  },
  'registry.submit_mandate_request': {
    probe: null,
    reason: `屋主組織專用。租賃單位被佔用的檢查只讀呼叫者組織自己的申請，別人的租賃單位與不存在的租賃單位都回 unit_not_found。${NO_OBJECT_ID}`,
    disclosure: {
      kind: 'none',
      reason:
        '寫入函式。只回結果代碼、租賃單位數量與被清掉的謄本檔案 key。units_occupied 不透露是哪一家業者，也不透露是進行中的申請、有效的委託或有效的包租。對業者組織寫入的站內通知只含申請種類與租賃單位數量',
    },
  },
  'registry.submittable_unit_ids': {
    probe: async (tx, { unitId }) => (await tx.query('SELECT * FROM registry.submittable_unit_ids($1::text[])', [[unitId]])).rows,
    reason:
      '組織脈絡內都能呼叫，只看呼叫者組織自己的租賃單位（org.properties 的 RLS）而且自己的所有權節點已核對。別的組織的租賃單位與不存在的 ID 都回零列，逐位元相同。判定只有這一份，送出、選單與進度共用（MIL-224）。判定本身是內部函式 registry.org_established_on。新增分租單位與設備的閘另用 registry.org_may_build_on：自己的節點已核對，或有效的申請涵蓋那個錨點（MIL-222、MIL-210）',
    disclosure: {
      kind: 'none',
      reason:
        '只回呼叫者自己的租賃單位 ID，不回節點狀態、核對結果、建號與任何別的組織的資料。物件還沒成立、自己的節點在核對、核對沒通過、被個案擋住、節點已失效，結果一律是「不在清單裡」，屋主分不出自己是否被個案擋住（ADR-0028 決議 1）',
    },
  },
  'registry.owner_unit_options': {
    probe: null,
    reason: '屋主組織專用，只回呼叫者組織自己、沒封存的租賃單位。業者、平台與營運者脈絡一律 42501。沒有參數，沒有別人能猜的 ID（MIL-224）',
    disclosure: {
      kind: 'none',
      reason:
        '只回呼叫者自己的租賃單位 ID 與四種分類（能送出、核對中、未通過、還沒交謄本）。待驗證、被個案擋住、已核對但物件還沒成立，三者都是「核對中」，屋主分不出自己是否被個案擋住。不回建號、核對結果與別的組織的資料。業者組織讀不到這個函式（MIL-224）',
    },
  },
  'registry.owner_request_progress': {
    probe: null,
    reason: `屋主組織專用，只回 owner_org_id 等於呼叫者組織的申請，別人的申請 ID 與不存在的申請 ID 都回零列。業者、平台與營運者脈絡一律 42501。${NO_OBJECT_ID}`,
    disclosure: {
      kind: 'none',
      reason:
        '只回申請 ID 與六種步驟之一（或 NULL）。不改 mandate_requests_for_owner 與 mandate_requests_for_practice 的形狀，業者端沒有任何路徑讀到屋主的進度，屋主打開連結、確認、交謄本、物件成立，業者讀到的申請逐位元相同（MIL-224）',
    },
  },
  'registry.owner_request_principal_notice': {
    probe: null,
    reason: `屋主組織專用，只回 owner_org_id 等於呼叫者組織的申請，別人的申請 ID 與不存在的申請 ID 都回零列。業者、平台與營運者脈絡一律 42501。${NO_OBJECT_ID}`,
    disclosure: {
      kind: 'none',
      reason:
        '只回申請 ID 與兩個布林：申請上有沒有告知版本、呼叫者是不是送出者（還沒送出時是 NULL）。不回送出者是誰、屋主組織的其他成員與業者的任何資料。不改 mandate_requests_for_owner 與 mandate_requests_for_practice 的形狀，業者端沒有任何路徑讀到它，屋主有沒有同意告知，業者讀到的申請逐位元相同（MIL-210 畫面段）',
    },
  },
  'registry.pending_request_for_node': {
    probe: null,
    reason: `組織脈絡內都能呼叫（成立的兩個點在屋主組織的 operator 脈絡內呼叫），只看脈絡組織自己的節點與申請。別的組織的節點 ID 與不存在的節點 ID 都回零列。參數是節點 ID，不是物件、錨點或租賃單位 ID，沒有「A 組織的物件」可探測。route 測試與 pg 測試逐位元比對（MIL-224）`,
    disclosure: {
      kind: 'none',
      reason:
        '只回脈絡組織自己還沒送出的申請：申請 ID、種類、業者名稱（屋主在申請頁本來就看得到）與連結失效時間。不回 email、代填資料、謄本與別的組織的資料。成立通知用它判斷要不要提示「還有一份申請沒送出」（MIL-224）',
    },
  },
  'registry.withdraw_mandate_request': {
    probe: null,
    reason: `屋主組織專用。申請還在待屋主確認時回 not_submitted，不通知業者，業者看不出屋主打開過連結。${NO_OBJECT_ID}`,
    disclosure: {
      kind: 'none',
      reason: '寫入函式。只回結果代碼。對業者組織寫入的站內通知只含「申請已收回」與申請種類，不寫原因，不帶屋主的任何資料',
    },
  },
  'registry.attach_mandate_request_transcript': {
    probe: null,
    reason: `業者專用，只能改呼叫者組織自己的申請。謄本的檔案 key 必須在 org/<業者組織 ID>/registry-requests/<申請 ID>/ 底下，指向別人的檔案會被拒（22023）。${NO_OBJECT_ID}`,
    disclosure: {
      kind: 'none',
      reason: '寫入函式。只回結果代碼與被取代的舊檔 key（業者自己的檔案）。不含屋主或別的組織的任何資料',
    },
  },
  'registry.mandate_request_file_for_practice': {
    probe: null,
    reason: `業者專用，只回呼叫者組織自己的、待屋主確認、沒失效而且有代傳謄本的申請，其餘回零列，逐位元相同。${NO_OBJECT_ID}`,
    disclosure: {
      kind: 'none',
      reason: '回業者自己代傳的謄本檔案 key、雜湊、內容類型與檔名。route 在同一個交易寫稽核事件 request.file_read，提交後才讀檔。不含屋主資料',
    },
  },
  'registry.accept_mandate_request': {
    probe: null,
    reason: `業者組織專用，呼叫者在這個組織的角色必須是 admin（函式查 control.org_memberships），否則 42501。申請必須是呼叫者組織的，別的組織的申請與不存在的申請都回 not_found。管理人員的任職必須屬於呼叫者自己組織的執業主體，別家的任職 ID 回 manager_not_eligible。${NO_OBJECT_ID}`,
    disclosure: {
      kind: 'none',
      reason:
        '寫入函式。只回結果代碼，不回任何資料。對屋主組織寫入的站內通知只含申請種類與租賃單位數量，不帶業者與管理人員的名稱。不寫案件成員，不改呼叫者關係。MIL-210 後半起，接受時為申請含的每個有效租賃單位，在業者的組織建一列營運資料（地址、類型、坪數，名稱用地址），業者之後讀得到那一列，申請無效時自動讀不到（migration 0100）。屋主的任何讀取回應不因此改變',
    },
  },
  'registry.decline_mandate_request': {
    probe: null,
    reason: `業者組織專用，呼叫者的角色必須是 admin，否則 42501。別的組織的申請與不存在的申請都回 not_found，已失效與狀態不符都回 not_pending。不收原因。${NO_OBJECT_ID}`,
    disclosure: {
      kind: 'none',
      reason: '寫入函式。只回結果代碼。資料庫不存原因。對屋主組織寫入的站內通知文字只寫「未接受」與申請種類，屋主讀申請時沒有任何能推出原因的欄位',
    },
  },
  'registry.end_mandate_request': {
    probe: null,
    reason: `申請當事人專用：業者（admin）或申請綁定的屋主（admin、staff）。第三個組織的申請回 not_found，與不存在的申請相同。函式依呼叫者的組織判斷是哪一方，不相信呼叫端傳入的身分。${NO_OBJECT_ID}`,
    disclosure: {
      kind: 'none',
      reason: '寫入函式。只回結果代碼與結束的一方（呼叫者自己）。不收原因。對另一方寫入的站內通知只含「業者已結束申請」或「屋主已結束申請」與申請種類，不帶任何個資',
    },
  },
  'registry.request_grants_property': {
    probe: (tx, { unitId }) => tx.query('SELECT registry.request_grants_property($1, $2) AS granted', [newUlid(), unitId]),
    reason: `讀取政策用，任何脈絡都能呼叫，只回 true 或 false。呼叫者組織必須是那份申請的業者，別的組織拿任何申請 ID 與單位 ID 來問都是 false，與申請不存在相同。判定只讀 app_rw 寫不到的資料（申請、申請含的單位、已驗證的鍵、錨點）（MIL-210）`,
    disclosure: {
      kind: 'none',
      reason: '只回布林值。呼叫者最多只能問出「這是不是我自己的有效申請」。不回申請、屋主、謄本與任何欄位（MIL-210）',
    },
  },
  'registry.accepted_unit_verification': {
    probe: async (tx, { unitId }) => (await tx.query('SELECT * FROM registry.accepted_unit_verification($1)', [unitId])).rows,
    reason: `業者因為一份有效的申請看得到這個租賃單位時回一列（established、status），其餘回零列。別的組織、不存在的單位與申請無效（接受之前、結束、失效、屋主賣掉房子）逐位元相同（MIL-210）`,
    disclosure: {
      kind: 'none',
      reason: '只回物件已成立與核對狀態 verified。不回謄本、登記名義人、屋主組織、其他共有人與節點 ID。失敗與待核對由呼叫端合成「待核對」（MIL-210）',
    },
  },
  'registry.caller_created_unit': {
    probe: (tx, { unitId }) => tx.query('SELECT registry.caller_created_unit($1) AS created', [unitId]),
    reason: `觸發器 properties_a_origin_guard 在 app_rw 的身分下呼叫，所以授權給 app_rw。只回布林：單位是呼叫者組織自己建的（created_by_org），或舊單位而且呼叫者在那個錨點有節點。別的組織的單位、業者因為申請持有的單位與不存在的單位都是 false，逐位元相同（MIL-210 後半資料段二）`,
    disclosure: {
      kind: 'none',
      reason: '只回布林值。呼叫者最多只能問出「這個單位是不是我自己建的」，不回建立者、錨點、申請與任何欄位（MIL-210）',
    },
  },
  'registry.created_sublet_request': {
    probe: (tx, { unitId }) => tx.query('SELECT registry.created_sublet_request($1) AS request_id', [unitId]),
    reason: `觸發器 properties_source_guard 在 app_rw 的身分下呼叫，所以授權給 app_rw。回呼叫者組織自己建的分租單位，建立當下靠哪一份申請持有。別的組織建的、屋主自己建的、整戶單位、舊資料與不存在的單位一律是空值，逐位元相同（MIL-210 後半資料段二）`,
    disclosure: {
      kind: 'none',
      reason: '只回呼叫者自己的申請 ID（業者本來就知道），或空值。不回屋主、物件、錨點與別人的申請（MIL-210）',
    },
  },
  'registry.caller_unit_grants': {
    probe: async (tx, { unitId }) => (await tx.query('SELECT * FROM registry.caller_unit_grants($1)', [unitId])).rows,
    reason: `業者因為有效的申請持有這個租賃單位時，每份申請回一列 (request_id, kind)，其餘零列。別的組織、不存在的單位與申請無效（接受之前、結束、失效、屋主賣掉房子）逐位元相同（MIL-210 後半資料段二）`,
    disclosure: {
      kind: 'none',
      reason: '只回呼叫者自己的申請 ID 與種類（management 或 master_lease）。不回屋主、謄本、共有人、節點與別人的申請。送簽前提用它決定出租權源的種類與共有人同意的判定（MIL-210）',
    },
  },
  'registry.request_kinds_of': {
    probe: null,
    reason: `參數是申請 ID，不是物件或租賃單位的 ID。只回業者是呼叫者組織的申請的種類，別的組織的申請與不存在的申請都沒有列，逐位元相同。${NO_OBJECT_ID}`,
    disclosure: {
      kind: 'none',
      reason: '只回呼叫者自己的申請 ID 與種類。物件 API 的 source 欄位用它。不回屋主與任何別人的資料（MIL-210）',
    },
  },
  'registry.request_may_source_case': {
    probe: (tx, { unitId }) => tx.query('SELECT registry.request_may_source_case($1, $2, $3, $4) AS ok', [newUlid(), unitId, 'management', null]),
    reason: `建案前的預檢，任何脈絡都能呼叫，只回 true 或 false。呼叫者組織必須是那份申請的業者，申請現在對這個租賃單位有效，而且種類與案件種類對應。別的組織拿任何申請 ID 與單位 ID 來問都是 false，與申請不存在、申請無效、種類不對應相同（MIL-239）`,
    disclosure: {
      kind: 'none',
      reason: '只回布林值。呼叫者最多只能問出「這是不是我自己的有效申請，而且能連這種案件」。不回申請、屋主、物件與任何欄位。真正的守門是 org.cases 的觸發器 cases_source_guard（MIL-239）',
    },
  },
  'registry.request_principal': {
    probe: null,
    reason: `業者組織專用，只回呼叫者組織自己的申請，而且申請現在至少對一個租賃單位有效。別的組織、屋主自己、不存在的申請、還沒接受、未接受、已結束、已失效、屋主賣掉所有房子、舊的申請沒有記錄送出者，一律回零列，逐位元相同。營運者脈絡 42501。${NO_OBJECT_ID}`,
    disclosure: {
      kind: 'none',
      reason:
        '設計上回屋主送出申請的那一個人的 party ID、姓名與完整 email，只在申請有效時（spec「業者看得到的內容」，屋主送出前看過告知 request_principal_sharing）。這是屋主的聯絡資料，不是執業登記矩陣管的欄位（證號、統編、任職、核對紀錄），所以矩陣沒有這一列。不回屋主組織、組織的其他成員、其他申請與其他物件。TypeScript 的 readRequestPrincipal 每次讀取寫稽核事件 request.principal_read。零列與申請不存在的比對在 src/lib/pg/request-case-link.test.ts',
    },
  },
  'registry.mark_request_contract_sent': {
    probe: null,
    reason: `業者組織專用，呼叫者必須在組織脈絡內（營運者與沒有組織的脈絡 42501）。申請必須是呼叫者組織的，案件必須是這份申請連結的、呼叫者組織的案件，否則回 not_found，與申請不存在相同。p_now 必須在資料庫時間前後 5 分鐘內。${NO_OBJECT_ID}`,
    disclosure: {
      kind: 'none',
      reason: '寫入函式。只回結果代碼，不回任何資料。只寫 contract_sent_at，只寫第一次。申請現在不是已接受（含已失效）時不寫，所以已失效的申請不能靠它復活（MIL-239）',
    },
  },
  'registry.complete_request_for_case': {
    probe: null,
    reason: `業者組織專用，條件同 mark_request_contract_sent。案件必須是申請的主要案件，而且生效中、案件的合約已全員簽完，否則不改。住宅包租申請還有租賃單位沒有包租案件涵蓋時，只補 contract_sent_at，申請維持已接受（units_pending，MIL-266）。${NO_OBJECT_ID}`,
    disclosure: {
      kind: 'none',
      reason: '寫入函式。只回結果代碼，不回任何資料。申請從已接受轉成已完成，之後業者看得到物件的條件改成連結的主要案件在進行中（MIL-239）',
    },
  },
  'registry.request_unit_marks': {
    probe: null,
    reason: `業者組織專用，只回呼叫者組織自己的申請，而且申請現在對那個單位有效。別的組織、屋主自己、不存在的申請、申請無效（接受之前、結束、失效、賣掉房子），一律零列，逐位元相同。營運者脈絡 42501。${NO_OBJECT_ID}`,
    disclosure: {
      kind: 'none',
      reason:
        '擬約時平台帶入的標示：每個單位的建號（業者本來就讀得到錨點與建號），加上委託人自己那一列的應有部分（權利範圍，是這份契約的內容）。不回其他共有人的姓名、列號與應有部分，也不回他們在不在平台上。沒有所有權部的舊物件回 unknown，不回任何數值（MIL-212）',
    },
  },
  'registry.request_manager': {
    probe: null,
    reason: `業者組織專用，條件同 request_unit_marks。任職必須仍屬於申請的執業主體。別人拿申請 ID 問，一律零列，逐位元相同。營運者脈絡 42501。${NO_OBJECT_ID}`,
    disclosure: {
      kind: 'none',
      reason:
        '回申請接受時指派的租賃住宅管理人員的姓名、證書字號與帳號 email。這是業者自己組織的人員，業者本來就讀得到姓名與證號（registry.org_employments）。契約第十五點要印這三項（公告第 15 點）。矩陣管的是證號原文的對外揭露，這裡只回給同一個執業主體（MIL-212）',
    },
  },
  'registry.record_request_principal_notice': {
    probe: null,
    reason: `屋主組織專用，呼叫者必須是屋主組織的成員（營運者、業者組織與沒有組織的脈絡 42501）。申請必須是呼叫者組織的，否則回 not_found，與申請不存在相同。申請記錄的送出者不是呼叫者時回 not_submitter。p_now 必須在資料庫時間前後 5 分鐘內。${NO_OBJECT_ID}`,
    disclosure: {
      kind: 'none',
      reason:
        '寫入函式。只回結果代碼，不回任何資料。屋主對自己已送出的申請補同意「申請送出者資料告知」，寫 principal_notice_version（不降版）。申請沒有記錄送出者的舊申請，同時記呼叫者為送出者，因為補同意的人就是資料被業者看到的人（MIL-212）',
    },
  },
  'registry.on_behalf_mandate': {
    probe: null,
    reason: `參數是呼叫者組織自己的租賃案件 ID，不是物件或租賃單位的 ID。別的組織的案件、不存在的案件、不是代管的租賃案件、沒有組織脈絡與營運者脈絡，一律回零列，逐位元相同。回一列必須同時成立：申請已完成而且現在仍有效（request_grants_property）、委託管理案件與鏡像都在生效中、目前合約已完成、這個單位在清單與鏡像裡、符合的案件剛好一個。${NO_OBJECT_ID}`,
    disclosure: {
      kind: 'none',
      reason:
        '只回清單存的委託範圍字串陣列（收租、押金管理、修繕、點交），呼叫者自己的委託。不回屋主、申請、案件、合約與別的單位。零列不區分原因（委託管理案件不在生效中、申請無效、清單沒有這個單位、不是自己的案件），與 decideAccess 對外的回應一致（MIL-212 資料段二）',
    },
  },
  'registry.notify_mandate_ended': {
    probe: null,
    reason: `業者組織專用，呼叫者必須在組織脈絡內（營運者與沒有組織的脈絡 42501）。案件必須是呼叫者組織的委託管理案件，別的組織、屋主、不存在的案件一律回 not_found，與案件不存在相同。案件鏡像的狀態不是終止或到期回 not_ended。同一個案件只通知一次。${NO_OBJECT_ID}`,
    disclosure: {
      kind: 'none',
      reason:
        '寫入函式。只回結果代碼。對屋主組織寫一則固定內容的站內通知（標題與本文不含姓名、地址與案件內容），收件人是送出申請的人，連結是屋主自己的案件頁。通知時間是資料庫的 now()，呼叫端不能指定（MIL-212 資料段二）',
    },
  },
  'registry.notify_mandator_fill_contact': {
    probe: null,
    reason: `業者組織專用，呼叫者必須在組織脈絡內（營運者與沒有組織的脈絡 42501）。案件必須是呼叫者組織的委託管理案件，別的組織、屋主、不存在的案件、沒有來源申請，一律回 not_found，與案件不存在相同。代辦申請回 proxy_owner，合約不是草稿、或三項都已填而且委託人已選電子通知（範本 v3 起，#1321）回 not_needed。第一則由 org.notifications 的唯一鍵 notifications_mandator_fill_once 保證只有一則；屋主讀過還沒處理時再呼叫寫一則 mandate.fill_contact_again，沒讀的再通知只有一則（唯一鍵 notifications_mandator_fill_again_unread，migration 0462）。${NO_OBJECT_ID}`,
    disclosure: {
      kind: 'none',
      reason:
        '寫入函式。只回結果代碼。對屋主組織寫一則固定內容的站內通知（標題與本文不含姓名、地址、電話與案件內容），收件人是送出申請的人，連結是屋主自己的案件頁。不回申請與屋主的任何資料。通知時間是資料庫的 now()，呼叫端不能指定（GitHub #252）',
    },
  },
  'registry.expire_mandate_requests': {
    probe: null,
    reason: `清除失效申請的代填資料。只回被清掉的檔案 key，不帶申請 ID。p_now 不得晚於資料庫時間，不能靠傳未來的時間清掉還沒失效的資料。${NO_OBJECT_ID}`,
    disclosure: {
      kind: 'none',
      reason: '只回被清掉的謄本檔案 key（不含申請 ID、組織與個資），讓呼叫端把檔案從 FileStore 刪除',
    },
  },
};

export const mandateRequestsRls: RlsRegistration = { registryTables, registryFunctions, definerOnlyTables };
