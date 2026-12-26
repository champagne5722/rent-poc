> 2026-12-20 狀態快照：這份盤點只反映當天的程式與票，之後的變動沒有更新，現況以 `dev` 與 GitHub 的票為準。

# Phase 1 完整業務流程盤點：每一步能不能從畫面走通（#845）

調查日：2026-12-20。調查人：研究子代理。

## 結論

- 在示範站目前的版本，五種業務都走不完整條流程。斷點在「建案、擬約、送簽」：新版後台沒有這三步的畫面入口，開啟中的 #946 到 #951 與 #945 才會補上。
- 屋主登錄資產、屋主或業者的申請與接受、刊登、前台查看房源與詢問，從畫面能走通。
- 租期中的主辦端操作（業者與自管屋主的點交、修繕處理、收租、結算、終止）沒有畫面入口。舊畫面在 #903 移除，新版案件詳情沒有接回，也沒有開啟中的票涵蓋（#966 的六項不含這些）。承租人端的點交確認與報修仍能用。
- 端到端測試（`e2e/flows/five-businesses.e2e.ts`）的建案、擬約、送簽走 API，不是畫面。測試通過不代表畫面走得通。

## 限制（必須先讀）

- 這次沒有 Bash 工具，無法執行 `git fetch`、`git show origin/dev:<路徑>` 與 `gh`。替代做法如下，請把結論當「程式與票面的檢視」，不是實際操作示範站的結果。
  - 讀主工作目錄的檔案。它在分支 `claude/project-thread-xgjy5k-retro`，已合併過一次 origin/dev，但比示範站舊幾張票。
  - 關鍵檔案改讀 GitHub 上 `dev` 分支的原始檔（`raw.githubusercontent.com`）校正：`src/lib/contract-doc/actions.ts`、`src/components/asset-detail/AssetDetailNext.tsx`、`src/components/case-detail/CaseDetailNext.tsx`。
  - 票面讀 GitHub API（`api.github.com`），由 WebFetch 的小模型摘要，不是逐字全文。
- 沒有實跑示範站。表格的「能走通」是依「程式裡有畫面入口並接上 API」判定。
- 開啟中 issue 清單不完整：第 1 頁（#1020 到 #522）完整，編號 #499 到 #265 的區段沒讀到，只靠關鍵字搜尋補查。

## 1. 流程表：業務 × 步驟

圖例：能 = 能走通（後台或前台有畫面入口可完成）；部分；不能；不適用。括號內的 E 編號指下一節的依據。

| 步驟 | 租賃（自管、代管） | 委託管理 | 包租 | 轉租 | 委託租賃 |
| -- | -- | -- | -- | -- | -- |
| 1 屋主登錄資產 | 能（E1） | 能（E1） | 能（E1） | 能（E1，資產由包租業者持有） | 能（E1） |
| 2 委託或申請 | 不適用（直接建立） | 能（E2） | 能（E2） | 不適用（直接建立） | 能（E2） |
| 3 建案 | 不能（E3） | 不能（E3） | 不能（E3） | 不能（E3） | 不能（E3） |
| 4 確認當事人 | 部分（E4：能加共同承租人；共有人同意書只在申請階段） | 部分（E4：屋主能填委託人資料，共有人同意書在申請階段） | 部分（E4：共有人同意書在申請階段） | 不能（E4：次承租人資料在合約欄位，沒有畫面入口） | 部分（E4：共有人同意書在申請階段） |
| 5 擬約 | 不能（E5） | 不能（E5） | 不能（E5） | 不能（E5） | 不能（E5） |
| 6 送簽並在點點簽沙盒簽完 | 不能（E6） | 不能（E6） | 不能（E6） | 不能（E6） | 不能（E6） |
| 7 生效 | 部分（E7：簽完後系統自動生效；只有種子或 API 建的案件走得到） | 部分（E7） | 部分（E7，附件二也要簽完） | 部分（E7；通知出租人沒有畫面，E7） | 部分（E7） |
| 8 點交 | 部分（E8：承租人確認能；主辦端建立與送出不能） | 不適用（委託管理案件沒有點交） | 不能（E8：包租的退租點交由業者主辦，沒有畫面） | 部分（E8：次承租人確認能；主辦端不能） | 不適用 |
| 9 收租與修繕 | 部分（E9：承租人報修能；主辦端處理、收租只剩唯讀） | 不適用（沒有點交與修繕） | 不能（E9） | 部分（E9） | 不適用 |
| 10 到期或終止 | 部分（E10：代管租賃的「結束此案件」屋主能；自管與主辦端不能） | 部分（E10：屋主能「終止委託」；業者端不能） | 不能（E10） | 不能（E10） | 不能（E10：沒查到畫面入口） |
| 11 結算 | 不能（E11） | 不適用（沒有結算狀態） | 不適用（押金與結算在平台外，data-model 第 4.1 節） | 不能（E11） | 不適用 |
| 加：刊登 | 能（E12） | 不適用 | 能（E12） | 不適用 | 能（E12，案件生效後才有刊登權） |

前台：

| 步驟 | 結果 | 依據 |
| -- | -- | -- |
| 查看房源（首頁、搜尋、房源頁） | 能 | E13 |
| 預約看屋 | 部分：承租人送出詢問並填方便的時間，刊登者在後台記下看屋時間；平台不排時段。示範站的確認信不會寄出 | E13、E14 |

## 2. 依據（頁面路由、API 路由、票號）

路徑都相對於 repo 根目錄。

- E1 登錄資產：頁面 `src/app/properties/new/page.tsx`，API `src/app/api/properties/route.ts`、`src/app/api/properties/[id]/ownership/route.ts`；營運端核對 `src/app/desk/ownership/[id]/page.tsx`。種子已核對完（docs/deployment.md 第 267 節起的前提）。
- E2 申請：頁面 `src/app/requests/new/page.tsx`、`src/app/requests/[id]/(detail)/page.tsx`、`src/app/request/[code]/page.tsx`；代辦 `src/app/requests/proxy/new/page.tsx`、`src/app/proxy-confirm/[code]/page.tsx`；API `src/app/api/mandate-requests/**`。接受與指派專任管理人員在 `src/components/mandate-requests/PracticeRequestDetail.tsx`。#980（連結改成複製動作）已併入 dev。
- E3 建案：
  - `src/app/contracts/new/page.tsx` 只做重導（註解：「新版的建立入口（#946）做好之前沒有建立頁」）。
  - 申請詳情的擬約入口以 `DRAFT_ENTRY_AVAILABLE` 隱藏（`src/components/mandate-requests/draft-entry-hidden.test.ts` 第 9 到 11 行）。
  - 資產詳情對資料庫資產不顯示「新增案件」（dev 的 `src/components/asset-detail/AssetDetailNext.tsx` 註解：「#946 到 #948 做好建立入口後接回」）。
  - 後端 API `POST /api/contracts`（`src/app/api/contracts/route.ts`）存在，只有 API。
  - 票：#946 租賃、#947 包租與轉租、#948 從申請建委託管理與委託租賃，三張都開啟中，無阻擋。
- E4 確認當事人：
  - 共有人同意書：`src/components/ownership/CoOwnerConsentPanel.tsx`，掛在 `OwnerRequestDetail.tsx`（申請階段）。新版文件頁與案件詳情顯示共有人同意書是 #957（開啟中）。
  - 委託人資料：`src/components/mandator-contact/MandatorContactPanel.tsx`，只掛在屋主端唯讀案件頁 `src/app/owner/cases/[id]/page.tsx`（`CaseDetail.tsx` 第 196 行，限委託管理）。
  - 加入共同承租人：`src/components/case-detail/CaseMembers.tsx`（#966、#969 已併入）。
- E5 擬約：`src/app/contracts/[id]/edit/page.tsx` 只重導；`src/lib/contract-doc/actions.ts` 的「繼續編輯」未接上。票：#949 填欄位、#950 簽署區與預覽、#951 確認送簽，都開啟中。
- E6 送簽與簽署：
  - 送簽沒有畫面按鈕。API `POST /api/contracts/[id]/send` 存在。票：#945（案件詳情放主要動作，被 #942 到 #944 阻擋；清單上 #942 仍開啟）、#951。
  - 簽署：dev 的 `actions.ts` 已接上撤回、複製為新草稿、重寄簽署通知、取得簽署連結、下載已簽 PDF、Audit Trail File、預覽（#943、#944 已併入；清單上 #942 仍開啟，原因沒查到）。
  - 附件二與不動產說明書：送出的畫面（`CaseDocumentsPanel`、`BrokeringPanel`）只在舊的 `CaseDetail.tsx` 且 `!readOnly` 才有，現在沒有路由使用，所以不能從畫面送出、也不能從畫面指派經紀人與上傳說明書。
  - 「模擬目前的簽署人簽署」按鈕只在 mock 模式出現（`src/components/case-detail/MockSignButton.tsx`）。示範站是點點簽沙盒（第 3 節），按鈕不會出現。#982 要把它拿掉。
  - 種子建的「簽署中」文件在沙盒模式簽不下去：#973（開啟中）。
- E7 生效：webhook `src/app/api/webhooks/dottedsign/route.ts`；mock 用 `src/app/api/mock/advance/route.ts`；案件詳情顯示「生效中」（`src/app/cases/[id]/(detail)/page.tsx`）。轉租簽完後通知出租人：`src/app/api/cases/[id]/sublease-owner-notice/route.ts`，新版沒有畫面（舊畫面已移除，沒找到新入口）。
- E8 點交：承租人 `src/app/tenant/cases/[id]/page.tsx` 的點交分頁。主辦端的 `CaseInspectionPanel`、`CaseMoveOutPanel` 只掛在舊的 `src/components/CaseDetail.tsx`，現在只剩屋主唯讀頁 `src/app/owner/cases/[id]/page.tsx` 使用，而且 `canWrite={!readOnly && detail.isHost}` 在唯讀頁為否。新版 `CaseDetailNext.tsx`（dev）沒有任何主辦端操作按鈕。
- E9 收租與修繕：承租人報修 `TenantRepairPanel`（`src/app/tenant/cases/[id]/page.tsx`）。主辦端 `CaseRepairPanel`、`CaseLedgerPanel`、`CaseReceiptsPanel` 同樣只剩唯讀頁。#966 第 4 項「案件的帳務設定」要補回，但本文沒列修繕處理與收租登錄。舊規格票 #199（帳務）、#200（租期中與退租）仍開啟，不是新版後台的票。
- E10 到期或終止：`MandateTerminatePanel`、`CaseReleasePanel` 掛在 `CaseDetail.tsx`（第 324 到 328 行），屋主端唯讀頁不擋這兩區（第 86 行註解），所以屋主能用；API `src/app/api/cases/[id]/terminate/route.ts`、`release/route.ts`。申請端的結束：`OwnerRequestFlow.tsx` 呼叫 `/api/mandate-requests/[id]/end`。包租、轉租、委託租賃的結束畫面入口沒查到。
- E11 結算：`CaseSettlementPanel` 只在 `detail.isHost && !readOnly`（主辦端，已無路由）或 `showOwnerSettlement`（代管租賃委託已無效，屋主端）時顯示。
- E12 刊登：資產詳情的刊登區（`src/components/asset-detail/ListingSection.tsx`，#965 已併入）；API `src/app/api/properties/[id]/listing/route.ts`、`src/app/api/listings/[id]/publish/route.ts`。E2E 以畫面走通（`five-businesses.e2e.ts` 第 483 到 547 行）。#984、#985 已併入 dev。
- E13 前台：`src/app/rent/page.tsx`、`src/app/rent/search/page.tsx`、`src/app/rent/listings/[id]/page.tsx`、`src/app/rent/listings/[id]/inquiry/page.tsx`、`.../inquiry/done/page.tsx`；API `src/app/api/rent/listings/**`。#561 的 13 張子票完成 12 張（票面摘要）。
- E14 預約看屋：詢問表單 `src/components/front/InquiryForm.tsx`（欄位「方便看屋的時間」，頁面寫「平台不排時段、不帶看、不收定金」）；後台記看屋時間 `src/components/InquiryViewingCard.tsx`、API `src/app/api/inquiries/[id]/viewing/route.ts`。示範站 `MAILER_ADAPTER=log`（`.github/workflows/ci-deploy.yml` 第 431 行），信寫進日誌，不寄出；示範用的信件頁是 `/demo/mail`。#769（濫發防護）與 #988（真實寄送）開啟中。

## 3. 示範站的設定事實

| 項目 | 事實 | 出處 |
| -- | -- | -- |
| 哪個分支會部署 | 部署工作只在 `refs/heads/demo` 執行，推 `dev` 不部署。調查時 `demo` 在 `915b997`（2026-12-19 17:40 UTC），`dev` 在 `40dfc06`，領先 3 個提交，其中最近一筆是 #1014 的流程文件 | `.github/workflows/ci-deploy.yml` 第 36 到 37 行與第 314 行；GitHub API 比較 `demo...dev` |
| 點點簽 | 沙盒。repo 變數 `DOTTEDSIGN_ENABLED=true` 時才掛載點點簽金鑰，否則是 mock | workflow 第 392 到 402 行；`docs/deployment.md` 第 194 行 |
| `DOTTEDSIGN_ENABLED` 的實際值 | 這次沒查到變數本身（需要 `gh variable list`）。#973 本文寫「repo 變數 DOTTEDSIGN_ENABLED 為 true」，據此判斷是沙盒 | #973 本文（摘要） |
| 沙盒的限制 | 不寄邀請信，業者在文件頁按「取得簽署連結」把連結轉交簽署人；簽署人驗證設定必須空白 | `docs/deployment.md` 第 165、166、286 行 |
| 信件與驗證碼 | `MAILER_ADAPTER=log`，不寄信；登入驗證碼看 `/demo/otp`。使用者 2026-12-19 決定暫時保留 `/demo/otp`、`/demo/mail`、`/demo/sms`，等真實寄送再拿掉（#988） | workflow 第 431 行；#845 留言 10（摘要） |
| 示範資料 | `npm run db:seed` 建立，27 個可登入帳號、11 個示範組織；承租人沒有帳號（ADR-0100） | `docs/deployment.md` 第 236 到 262 行 |
| 示範站是否已換成新版 | #860「示範站清空並換成新版」仍開啟。部署是否成功、資料是否已清空，這次沒查到 | #860 在開啟清單中 |
| 網站入口 | Basic Auth，使用者 `demo` | workflow 第 430 行 |

### 示範帳號與角色（種子資料，email 網域 `example.com`，驗證碼在 `/demo/otp`）

出處：`docs/research/rebuild-845/mock-data-spec-2026-12-17.md` 第 1 節（只讀了第 1 節，含 grep 摘出的帳號列）；數量對照 `docs/deployment.md` 第 249 行的「27 個可登入帳號」。

| 類別 | 帳號與角色 |
| -- | -- |
| 屋主 林小姐（個人） | `lin@` 管理員 |
| 屋主 陳家（家族） | `chen.ming@` 管理員、`chen.hua@` 業務人員 |
| 屋主 好居投資（法人） | `haoju.admin@` 管理員、`haoju.staff@` 業務人員 |
| 屋主 王先生 | `wang@` 管理員 |
| 屋主 黃小姐 | `huang@` 管理員 |
| 屋主 張先生（信託） | `chang@` 管理員 |
| 跨組織唯讀 | `accountant@`（同時是陳家與好居投資的唯讀成員） |
| A 安家租賃管理（代管業） | `a.admin@` 管理員、`a.pm1@` 專任管理人員、`a.pm2@` 管理人員、`a.pm3@` 任職待核對 |
| B 好室包租（包租業） | `b.admin@` 管理員、`b.pm@` 專任管理人員 |
| C 大城不動產經紀（經紀業） | `c.admin@` 管理員、`c.broker@` 經紀人、`c.agent@` 經紀營業員 |
| D 全方位租賃（代管加經紀） | `d.admin@` 管理員、`d.pm@` 專任管理人員、`d.broker@` 經紀人 |
| E 小日子租賃工作室（代管，合夥商號） | `e.partner1@` 管理員與專任管理人員、`e.partner2@` 業務人員 |
| 平台營運 | `ops.reviewer@`、`ops.lead@`（審核部）、`ops.support@`（客服部）、`ops.admin@`（資訊部） |
| 屋主李○妹（代辦） | 沒有人能登入 |
| 承租人 T01 到 T17 | 沒有帳號，只當簽署人與點交、報修連結的收件人 |

部署時用 `DEMO_SEED_OWNER_EMAIL`、`DEMO_SEED_MANAGER_EMAIL`、`DEMO_SEED_MASTER_LESSOR_EMAIL` 另加真實登入帳號，各自加進林小姐、安家、好室包租組織當管理員（`docs/deployment.md` 第 251 到 257 行）。

`docs/deployment.md` 第 267 到 315 行的「在 demo 上走租賃（代管）骨幹」已和畫面不一致：第 4、6、8、10、12、14、15 步都要求按案件頁或 `/cases` 上已不存在的按鈕（擬定合約、送簽、建立租賃案件、建立入住點交、發起退租、記錄並結案）。

## 4. 已在規劃中的缺口與對應的開啟中 issue

| 缺口 | 開啟中的 issue | 備註 |
| -- | -- | -- |
| 建立案件：租賃 | #946 | 無阻擋 |
| 建立案件：包租與轉租 | #947 | |
| 從申請建立委託管理與委託租賃案件 | #948 | |
| 草稿續編：填欄位、簽署區與預覽、確認送簽 | #949、#950、#951 | |
| 案件詳情放主要動作（送簽、撤回、複製） | #945 | 被 #942、#943、#944 阻擋；#943、#944 已併入，#942 清單上仍開啟 |
| 下載已簽 PDF、稽核軌跡檔、預覽 | #942 | dev 的 `actions.ts` 已接上，票未關，原因沒查到 |
| 補回舊畫面的次要操作（刪除草稿、補抓簽署檔、加入共同承租人、帳務設定、案件事件、待辦提醒） | #966 | 不含點交、修繕、收租登錄、結算、終止 |
| 共有人同意書顯示在文件頁與案件詳情 | #957 | |
| 沙盒下種子的簽署中文件簽不下去 | #973 | |
| 拿掉模擬簽署按鈕與 mock 分支 | #982 | |
| 示範資料與示範專用行為移除 | #981、#986、#987 | |
| 我的待辦（首頁） | #871 | |
| 屋主資產總覽 `/owner` 拿掉 | #781 | 屋主端的唯讀案件頁仍是舊畫面 |
| 示範站清空並換成新版 | #860 | |
| 登入驗證碼與信件改真實寄送 | #988、#218 | 要付費服務，見第 5 節 |
| 前台詢問濫發防護 | #769 | |
| 前台地圖與看屋時間 | #561（12 張子票已完成） | |
| 簽約清單模型、法定契約名稱 | #583、#587、#585 | |
| 範本：房屋委託租賃契約書與轉租同意確認書 | #862 | |
| 租期中與退租、帳務的舊規格 | #199、#200 | 不是新版後台的票 |

沒有對應開啟中 issue 的缺口（搜尋「點交」「修繕」「結算」「退租」「終止」「後台新版」都沒找到）：主辦端點交、修繕處理、收租登錄、結算、終止委託、包租與轉租與委託租賃的結束、附件二與不動產說明書的送出與經紀人指派、轉租通知出租人。#982 以外的標題沒有涵蓋它們。第 5 節第 3 項要使用者決定。

## 5. 範圍不明確、需要產品決定（不自己猜）

1. 「示範站部署的版本」指哪個分支。工作流程只部署 `demo` 分支，不部署 `dev`；兩者目前只差 3 個提交。建議：之後的盤點與驗收一律以 `demo` 分支為準，並在 #860 記下清空與部署的完成時間。
2. 「能走通」要不要包含 API。現況是 E2E 建案與送簽走 API，畫面沒有入口。建議：Phase 1 完成的定義用畫面走通，並把 #946 到 #951 與 #945 列為 B 線完成條件，E2E 的 API 步驟隨之換成畫面步驟。
3. 租期中與退租（主辦端點交、修繕處理、收租、結算、終止）在新後台要不要納入 Phase 1。目標原話是「資產流動的所有事情」，但新版後台目前沒有這些畫面，也沒有票。建議：納入，並在 #845 開一張票涵蓋，不納入就寫進 Out of scope。這會決定 B 線還剩多少工作量。
4. 示範站簽署要不要接受「沙盒不寄信、業者手動轉交連結」。每一份文件每位簽署人都要複製連結，示範時比 mock 慢。建議：接受，並以 #973 讓種子的簽署中文件也能在沙盒簽；若示範要快，另外開一個 mock 模式的示範環境，需要使用者決定。
5. 預約看屋的定義。PRODUCT.md 寫目標 4「尚未另外確認範圍」；#561 的方案 B 是「詢問加刊登者記時間加確認信」，平台不排時段。建議：確認方案 B 就是「預約」。
6. 示範站的確認信與登入驗證碼要不要改成真實寄送。需要付費的寄信與簡訊服務（#988、#218），屬使用者才能決定的付費事項。建議：示範前先決定；不付費就維持 `/demo/mail` 與 `/demo/otp`，並讓前台完成頁寫明示範站不寄信。
7. 包租案件的標的粒度。#845 留言 6 把「一個租賃單位一件案件，還是多單位一件」列為待決；data-model 第 4 節與 ADR-0116 已寫「同一物件的一個以上單位，其他物件各自建一件」。我沒查到使用者的最後定案。建議：由使用者確認 data-model 的寫法是不是定案。
8. 屋主端的案件頁。新版後台沒有屋主專屬畫面，屋主現在看到的是舊畫面的唯讀版（`/owner/cases/[id]`），#781 又要拿掉 `/owner`。屋主的委託人資料、終止委託、結束此案件寄在這個舊畫面。建議：在 #750（屋主畫面重新定案）決定這三項的新位置後，再拿掉舊畫面。
9. #583 沒寫明的文件：純代租與純代管的第二份文件、代租代管的第三份文件。建議：這些由 #587 與 #862 定案前，E2E 只驗已有範本的那一份。
10. 包租、轉租與委託租賃「到期或終止」的結束方式。data-model 第 4.1 節定包租走「退租中、結算中、已結案」，委託租賃沒有結算狀態，轉租連動包租到期。畫面入口都沒有。建議：併入第 3 項一起決定。

## 6. 出處與閱讀範圍

| 出處 | 讀的範圍 |
| -- | -- |
| `PRODUCT.md` | 讀了全文 |
| `docs/domain-model.md` | 讀了全文（54 行，且第 5 行說資產與案件改看 data-model） |
| `docs/data-model.md` | 讀了全文（410 行） |
| `GLOSSARY.md` | 沒讀（任務書要求讀全文，這次沒做；表中詞彙用 data-model 的用詞） |
| #845 本文 | 讀了 GitHub API 回傳的小模型摘要，不是逐字全文 |
| #845 留言 12 則 | 讀了摘要，不是逐字全文 |
| #583 | 讀了摘要 |
| #561 | 讀了摘要 |
| #945、#946、#952、#966、#973 | 讀了摘要 |
| 開啟中 issue 清單 | 第 1 頁（#1020 到 #522）讀了標題；第 2 到 3 頁只讀到部分（缺 #499 到 #265），另用關鍵字搜尋補查 |
| `.github/workflows/ci-deploy.yml` | 讀了部分（第 370 到 446 行，加關鍵字搜尋 `DOTTEDSIGN`、`on:`、分支條件） |
| `docs/deployment.md` | 讀了部分（第 186 到 315 行，加關鍵字搜尋） |
| `docs/research/rebuild-845/mock-data-spec-2026-12-17.md` | 讀了部分（只讀第 1 節的帳號列） |
| `e2e/flows/five-businesses.e2e.ts` | 讀了全文 |
| `src/app/contracts/new/page.tsx`、`src/app/contracts/[id]/edit/page.tsx`、`src/app/contracts/[id]/(detail)/page.tsx`、`src/app/cases/[id]/(detail)/page.tsx`、`src/app/tenant/cases/[id]/page.tsx`、`src/app/owner/cases/[id]/page.tsx`、`src/app/owner/(overview)/page.tsx` | 讀了全文（工作目錄的版本） |
| `src/lib/contract-doc/actions.ts` | 讀了全文（工作目錄，較舊）；dev 版只讀 WebFetch 摘要 |
| `src/components/CaseDetail.tsx` | 讀了部分（第 320 到 380 行，加關鍵字搜尋） |
| `src/components/case-detail/CaseDetailNext.tsx` | 工作目錄讀了前 80 行；dev 版讀 WebFetch 摘要 |
| `src/components/asset-detail/AssetDetailNext.tsx` | 只讀 dev 版的 WebFetch 摘要 |
| `src/components/front/InquiryForm.tsx`、`src/components/mandate-requests/draft-entry-hidden.test.ts` | 只讀關鍵字附近的行或前 30 行 |
| src/app 路由清單 | 工作目錄的檔案搜尋結果（整份），比示範站舊幾張票 |
