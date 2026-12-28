# 前台對後台的設計提案與影響範圍（2026-12-03）

> **歷史資料（2026-12-28 標記）**：這是 2026-12-03 的影響盤點與設計提案，內容反映當時的規劃與程式。現行的決定看 `docs/adr/` 與 `GLOSSARY.md`。文中若寫承租人登入或承租人端，那是舊做法：承租人不登入的決定見 ADR-0100，改用免登入連結已定、還沒做（#1588、#1630）。以下原文保留。

依據：#561、#567 到 #571、四份調研、front-v1 示意畫面、dev 分支程式碼。未改 repo。路徑相對於 repo 根目錄。

## 結論

1. 後台的承租人端能整組拿掉，簽署不受影響。`case_members` 的 `lessee`、`co_lessee` 必須留下，簽署、點交與換 email 都靠它。
2. 拿掉前必須先補三個缺口：點交的承租人確認（現在沒有代確認，`src/lib/inspection-records/repository.ts:681`）、報修進度回報、轉租修繕紀錄的取閱。
3. 骨幹建議：刊登建在租賃單位；詢問存進刊登者的組織，一鍵帶入建約；前台與後台同一專案、同一資料庫，前台只讀發布快照；承租人一律用一次性連結，不登入。
4. 7 張票：取消 #437、#440、#441、#445；改寫 #439、#438、#382 的承租人部分。另改寫 #442。
5. 要使用者決定 4 題，見最後。

## A 設計提案

### #568 刊登

- 刊登建在租賃單位（`GLOSSARY.md:246`），同一單位同時只有一筆生效刊登。替代做法是建在案件上，但案件要擬約才有，順序相反。
- 刊登者：屋主組織；代管業者須有生效的委託管理案件且涵蓋該單位；包租業者須有已完成的包租合約（`src/lib/cases/creation.ts:72`）。沿用 `findCoveringMasterLeaseCase`（`src/lib/case-store/repository.ts:154`）。依據：條例 28-I、29-I（刊登法規調研 §2）。
- 物件必須已成立且所有權節點已核對（`db/migrations/0091_property_build_gate.sql:36`）。
- 欄位：從 `org.properties` 帶出坪數、類型、預設租金、設備（`0003_registry_and_properties.sql:90`）。另填屋齡、法定用途、照片、租金、押金（至多 2 個月）、管理費、可入住日。謄本重用登錄申請的檔案。
- 下架：該單位的租賃案件進入送簽或生效時自動下架；委託或包租終止時自動下架；刊登者可隨時手動下架。到期下架查不到明文，先不做。
- 字句：送出時比對禁用字串（廣告僅供參考、不可設籍、不可申報、不可申請租金補貼）。歧視字句交律師。

### #569 詢問到簽約

- 新增 `org.listing_inquiries`，屬刊登者組織。欄位：姓名、手機、Email、預計入住日、看屋時間文字、留言、個資告知版本與同意時間。前台只經定義者函式寫入。防濫發：同手機同刊登 24 小時 1 筆（建議值，假設）。
- 刊登者在站內通知與 Email 收到（`src/lib/notifications/notify.ts`），選單新增「詢問」。狀態：新、已聯絡、已擬約、已結束。
- 擬約：詢問頁按「用這筆詢問擬約」，帶物件與詢問編號進 `/contracts/new`（`src/lib/nav.ts` 的 `CREATE_CONTRACT_HREF`），預填乙方姓名與 Email（`src/lib/types.ts:642`），再走 `createLeaseCase`（`src/lib/case-store/commands.ts:137`）。
- 承租人 party 維持在送簽時建立（`src/lib/case-store/contract-subscription.ts:54`），詢問不建 party。
- 沒成交的詢問，刊登下架 90 天後刪除聯絡資料，用既有計時器。90 天是假設，律師題。

### #567 承租人不登入

| 節點 | 誰做 | 紀錄 |
| -- | -- | -- |
| 合約交付 | 簽署完成時平台寄 Email 與已簽 PDF 一次性連結；業者也能下載交紙本（`src/lib/access/actions/contract.ts:77`） | 寄送寫稽核 |
| 入住與退租點交 | 出租方照舊送出。送出時寄確認連結，承租人在連結頁確認或標示不同意。替代做法：出租方記「現場確認」。兩者並存 | `inspection_confirmations` 加 `method`；補充沿用 `lessee_side`（`0102_inspection_records.sql:63`） |
| 退租缺席 | 沿用催告與視為完成（條例 12） | 不變 |
| 轉租現況確認書 | 用合約的電子簽署 | 簽署紀錄 |
| 報修 | 承租人聯絡出租方，出租方代建（`POST /api/cases/[id]/repairs` 已有 channel）。狀態變更時寄 Email。替代做法是公開報修連結，易濫發，不採 | `reporter_relation='host'` |
| 轉租修繕紀錄 | 業者端新增匯出 PDF，寄給承租人 | 寄送寫稽核 |

收藏與通知不做（已定）。

### #570 架構

- 同一專案、同一服務、同一資料庫。前台放獨立 route group，網址前綴建議 `/rent`，proxy 預留依 host 分派。獨立網站要另做 API 或複製模組，違反重用原則。
- 前台路徑加進 `isSessionExemptPath`（`src/lib/auth/session-gate.ts:28`）。demo 的 Basic Auth 要另決定（`src/lib/demo-access.ts:7`）。
- 新增 `front` schema，只放 `front.published_listings`（發布時寫入的快照，地址到路段）與 `front.submit_inquiry`。新增 `public` 脈絡（`src/lib/pg/with-tx.ts:22`），只能讀該表與執行該函式。`registry`、`org` 對前台維持無權限，納入 `src/lib/pg/rls-catalog-suite.ts`。下架即刪快照，查無與不存在同一回應（ADR-0028）。
- 共用：物件、租賃單位、案件、合約、簽署、`notify()`、`src/lib/file-store`、連結碼機制（#419）。
- 設計：前台用自己的 token 與 skill，不套 `DESIGN.md` 與 `backoffice-ui`。

### #571 拿掉的順序

1. 改 ADR-0022 決議 6、術語表。
2. 補替代：點交連結、報修進度信、合約交付信、修繕匯出。
3. 拿入口：`/tenant`、身分切換器（`src/components/IdentitySwitcher.tsx:25`）、登入落點（`src/lib/orgs/onboarding-rules.ts:71`）、`shellFor`（`src/lib/nav.ts:135`）、`tenant.login`（`src/lib/auth/session-service.ts:64`）、`src/lib/auth/account-service.ts:114`。
4. 拿 `/api/tenant/**` 12 個 route、`src/lib/tenant/*`、tenant 元件與 11 個測試檔。
5. 新 migration 刪 `org.party_has_tenant_membership`（`0049_tenant_access.sql:30`），改寫 0102、0109、0110 的 lessee 讀取政策，刪動作表承租人列。
6. 手冊與 seed（`src/lib/demo-seed/seed.ts:36`）。

## B 對後台的影響

| 區域 | 新增 | 修改 | 拿掉 | 不變 |
| -- | -- | -- | -- | -- |
| 選單與頁面 | 「詢問」、單位列「刊登」、修繕匯出 | 點交分頁顯示確認方式；修繕可註明代承租人 | `/tenant`、`/tenant/cases/[id]`、承租人殼層（`src/app/tenant/`） | 案件、合約、物件頁 |
| 資料表與欄位 | `org.listings`、`org.listing_inquiries`、`front.*`、`method` 欄位 | 0102、0109、0110 政策 | `party_has_tenant_membership` | `case_members` 的承租人關係、修繕與點交各表 |
| API | `/api/front/*`、刊登、詢問、匯出 | 簽署完成事件加寄交付信 | `/api/tenant/cases/**` | 換 email（`/api/cases/[id]/members/[memberId]`）、webhook |
| 權限與隔離 | `public` 脈絡、刊登動作、現場確認動作 | `inspection.read`、`repair.read`、`inspection.confirm` 去承租人關係 | `repair.report`、`inspection.supplement`、`deposit.dispute`（無呼叫端） | 主辦組織角色、`org_isolation` |
| 通知與信件 | 新詢問、點交確認信、交付信、報修進度信 | 不同意通知（`inspection-records/repository.ts:613`）改由連結頁觸發 | 承租人報修通知（`src/lib/repairs/repository.ts:794`） | 未確認提醒（`src/lib/jobs/timers/inspection-reminders.ts`）、OTP |
| 簽署 | 無 | #439 的信拿掉連結（見 C） | 承租人合約頁的「前往簽署」與連結直達（#440、#441） | 四種合約、紙本確認連結（`/confirm/[code]`）、簽署服務商連結 |
| 使用者手冊 | 刊登、詢問、承租人收到的信 | `nodes/handover.md`、`nodes/repair.md`、`reference/notifications.md:64`、`modules/switch-identity.md` | `docs/manual/tenant/`、`roles/tenant.md`、`SUMMARY.md:36,83` | 其餘頁 |
| 規格與票 | 前台、刊登、詢問規格與 ADR | #200、#201、`GLOSSARY.md:73,98,147,155,162` | 見 C | 無 |

`party` 脈絡拿掉前，先 grep 有無其他使用者；本次未查。

## C 票與規格

| 票 | 建議 | 理由 |
| -- | -- | -- |
| #437 | 取消 | 通知入口加在承租人殼層，殼層拿掉 |
| #439 | 改寫 | 保留寄通知信與個資告知，拿掉連結碼與平台連結。個資法第 9 條的告知仍需要 |
| #440 | 取消 | 承租人合約頁拿掉，簽署用簽署服務商信 |
| #441 | 取消 | 連結直達合約頁以登入為前提 |
| #445 | 取消 | 承租人首頁拿掉 |
| #438 | 改寫 | 只留待處理的邀請，去掉待簽合約 |
| #382 | 改寫 | 刪承租人的故事（票文提到 19、79 到 81、83 到 85、87、90），屋主與業者部分保留 |
| #442 | 改寫 | 重寄的對象改為通知信，優先序低 |

其他受影響：#200（承租人報修與確認的故事改為出租方代記）、#201（承租人身分定義）、#224（承租人識別字改名範圍縮小）、#419（成為前台一次性連結的依賴）、#531（權限矩陣刪承租人列）、#218（前台所有承租人通知靠真的寄信，優先序提高）、#566（預約看屋改為詢問）、#521（內容不變）。#431 已拿掉承租人入口，不變。

## D 架構圖輸入

節點：
- 承租人（小林）：前台搜尋頁、刊登頁、詢問頁、確認頁；一次性連結頁（點交確認、合約下載）；簽署服務商的簽署頁；Email。
- 刊登者（屋主、代管、包租）：後台租賃單位「刊登」、「詢問」列表、建約精靈、案件、點交、修繕。
- 平台：`front.published_listings`、`org.listings`、`org.listing_inquiries`、`notify()` 與 outbox、連結碼表、案件、合約、簽署、檔案儲存。
- 簽署服務商：簽署任務、webhook。

連線：
1. 刊登者發布刊登，寫入 `org.listings`，並複製到 `front.published_listings`。
2. 小林搜尋，前台讀快照，不碰 `org`、`registry`。
3. 小林送詢問，經 `front.submit_inquiry` 寫入 `org.listing_inquiries`，`notify()` 通知刊登者。
4. 刊登者從詢問進建約精靈，建案件與合約，送簽。
5. 簽署服務商寄信給小林，簽署後 webhook 回平台。
6. 完成時平台寄交付信，小林用連結下載。
7. 點交送出時平台寄確認連結，小林確認，寫回點交紀錄。
8. 報修：小林聯絡刊登者，刊登者建修繕紀錄，狀態變更寄 Email。
9. 刊登者簽約或下架，刊登自動下架，快照刪除。

## 要定案的新詞

前台、刊登、刊登者、詢問、發布快照、一次性連結、現場確認。示意畫面用「租屋」稱呼刊登的標的，術語表禁用「房源」。

## 要使用者決定

1. 代管業者能否刊登。ADR-0030:111 寫第一階段不提供，刊登法規調研顯示條例 13-IV 允許並要求註名稱。建議開放，需有效委託，並改 ADR-0030。
2. 詢問表單的 Email 是否必填。示意畫面選填，但確認連結、交付信與簽署都靠 Email。建議必填。
3. demo 環境的前台是否放行 Basic Auth。建議 demo 沿用，上線前再開放，和 #218 一起處理。
4. 沒成交詢問的保存期限與「所有權文件已由平台核對」的對外文案。建議先用 90 天與現有文案，交律師確認。

## 未查證的事

- #419、#542、#436 只讀了標題，沒有讀內文。一次性連結要重用 #419 的機制，是依標題推論。
- 簽署服務商是否提供重寄簽署信，沒有查。這影響 #442 取消或改寫。
- `party` 脈絡（`src/lib/pg/with-tx.ts:22`）有無其他使用者，沒有查。
- 手冊提到承租人的檔案有 40 多個，多數只是一般用語。B 表只列內容必須改的檔案，沒有逐檔讀。
- 示意畫面沒有開啟瀏覽器逐頁看，欄位依設計方向文件（未收入 repo）的文字。
