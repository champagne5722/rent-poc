# 後台頁面佈局盤點（MIL-272）

這份文件記錄後台每一頁現在的佈局組成。只記事實，不寫改版方案。之後的佈局最佳化工作用它對照 Ant Design 設計準則。

## 範圍與來源

- 程式基準：`origin/dev`，commit `7a17863a`。
- 全部從程式與文件判讀。沒有啟動 dev server，沒有開瀏覽器，沒有跑測試。
- 「一屏以上」的長度是依元件數量粗估，不是量測值。
- 既有盤點：`docs/ui/final/README.md` 是重構後的分數與 audit，沒有佈局組成。`docs/manual/getting-started/navigation.md` 是選單說明。
- `docs/agents/frontend-guidance.md` 與 `docs/agents/pr-review.md` 提到 MIL-230，但 repo 內沒有 MIL-230 的盤點文件。
- 承租人端、demo 頁、收款帳戶只在路由總表列一列。

### 計數規則

- 區塊是頁面主流中由上而下排列的單元。
- 計入：頁首、提示（Alert 或說明段落）、卡片、篩選列、卡片外的表格與表單、頁籤、步驟條、摺疊面板。
- 「卡片」包含 antd `Card`、`SettingsSection`、`NextStep`。
- 卡片內的 Descriptions、Table、Form 屬於該卡片的內容，不另計。
- Tabs 與 Collapse 的每個面板各算一個區塊。
- 條件式區塊寫出條件。數量欄寫「最多」時，表示所有條件都成立。
- 路徑縮寫：`components/` 指 `src/components/`，`lib/` 指 `src/lib/`。

## 一、殼層與頁面版型

### 四種殼層

| 殼層 | 套用的路徑 | 組成 | 來源 |
|---|---|---|---|
| 後台殼層 | 除下列三種以外的所有路徑 | 左側 Sider 加頂部列加內容區 | `components/AppShell.tsx:105` |
| 屋主端殼層 | `/owner` 底下 | 只有頂部列加內容區 | `components/OwnerShell.tsx:13` |
| 承租人端殼層 | `/tenant` 底下 | 簡易頂部列加內容區，用 inline style | `components/TenantShell.tsx:14` |
| 無殼層 | `/login`、`/demo/otp`、`/request/[code]`、`/confirm/[code]`、`/proxy-confirm/[code]` | 各頁自己的外框 | `lib/auth/auth-screens.ts:5` |

- `/demo/mail` 不在無殼層清單內，所以套後台殼層。
- 後台殼層的頂部列左側顯示頁面區域名稱，來源是 `resolvePageTitle`（`components/AppShell.tsx:206`）。

### 頁面版型模板

| 模板 | 檔案 | 組成 |
|---|---|---|
| ListPage | `components/page/ListPage.tsx:29` | 頁首、說明、篩選列、表格 |
| DetailPage | `components/page/DetailPage.tsx:32` | 頁首、提示、下一步卡片、主欄 16 加側欄 8、全寬區 |
| SettingsPage | `components/page/SettingsPage.tsx:18` | 頁首、提示、由上而下的設定區段 |
| WizardFrame | `components/contract-wizard/WizardFrame.tsx:60` | 標題、步驟條、內容、底部動作列 |
| 公開頁外框 | `RequestLinkPage.tsx:24`、`ConfirmScreen.tsx`、`PublicScreens.tsx` | 置中單欄，寬度以 375px 為底 |
| 自寫版面 | `Workbench`、`OwnerOverview`、`PropertyListTabs`、`DesignShowcase`、承租人端 | 直接組合 Flex、Card、Table |

DetailPage 的主欄與側欄只在 xl 以上並排（`DetailPage.tsx:29`）。窄於 xl 時，側欄排到主欄下方。

## 二、路由總表

`src/app/` 下共 37 個 `page.tsx`。身分欄的「無帳號」指沒有登入的人。

| # | 路由 | 主要元件 | 誰用 | 頁面性質 |
|---|---|---|---|---|
| 1 | `/` | `components/Workbench.tsx` | 業者、屋主 | 工作台 |
| 2 | `/cases` | `components/CaseList.tsx` | 業者、屋主 | 列表 |
| 3 | `/cases/[id]` | `components/CaseDetail.tsx` | 業者（主辦）、屋主（案件成員） | 詳情、工作台（多個操作面板） |
| 4 | `/confirm/[code]` | `components/paper-confirm/ConfirmScreen.tsx` | 無帳號（紙本簽署的簽署人） | 結果、確認 |
| 5 | `/contracts` | `components/ContractList.tsx` | 業者、屋主 | 列表 |
| 6 | `/contracts/[id]` | `components/ContractDetail.tsx` | 業者、屋主 | 詳情、工作台（簽署進度與操作） |
| 7 | `/contracts/[id]/edit` | `components/ContractWizard.tsx` | 業者、屋主 | 分步精靈（第 1 到 4 步） |
| 8 | `/contracts/new` | `app/contracts/new/NewContractWizard.tsx` | 業者、屋主 | 分步精靈（建草稿的入口步驟） |
| 9 | `/demo/mail` | `app/demo/mail/DemoMailList.tsx` | 開發與 demo | 列表 |
| 10 | `/demo/otp` | `components/DemoOtpList.tsx` | 開發與 demo | 列表 |
| 11 | `/design` | `components/DesignShowcase.tsx` | 所有後台身分 | 其他（樣式展示） |
| 12 | `/desk` | `components/DeskQueue.tsx` | 平台營運者 | 列表 |
| 13 | `/desk/co-owner-consents/[id]` | `components/CoOwnerConsentReviewPanel.tsx` | 平台營運者 | 詳情加判定表單 |
| 14 | `/desk/items/[id]` | `components/DeskItemPanel.tsx`、`components/CredentialReviewPanel.tsx` | 平台營運者 | 詳情加判定表單 |
| 15 | `/desk/ownership/[id]` | `components/OwnershipReviewPanel.tsx` | 平台營運者 | 詳情加判定表單 |
| 16 | `/login` | `components/LoginForm.tsx`、`components/OnboardingForm.tsx` | 無帳號 | 表單（兩步驟加選身分） |
| 17 | `/notifications` | `components/NotificationList.tsx` | 業者、屋主 | 列表 |
| 18 | `/owner` | `components/OwnerOverview.tsx` | 屋主 | 工作台（資產總覽） |
| 19 | `/owner/[...rest]` | 無（呼叫 `notFound()`） | 屋主 | 結果（404） |
| 20 | `/owner/cases/[id]` | `components/CaseDetail.tsx`（`readOnly`） | 屋主 | 詳情（唯讀加少數操作面板） |
| 21 | `/payment-accounts` | `components/PaymentAccountList.tsx` | 業者、屋主 | 列表（頁首有主要動作，編輯用 Modal） |
| 22 | `/practice` | `components/PracticePanel.tsx` | 業者 | 設定 |
| 23 | `/practitioner` | `components/PractitionerPanel.tsx` | 業者組織的成員 | 設定（先同意個資告知，再登錄） |
| 24 | `/properties` | `components/PropertyListTabs.tsx` | 業者、屋主 | 列表（兩個頁籤）、表單（Modal） |
| 25 | `/properties/[id]` | `components/PropertyDetail.tsx` | 業者、屋主 | 詳情（含頁籤） |
| 26 | `/proxy-confirm/[code]` | `components/proxy-confirm/ProxyConfirmScreen.tsx` | 無帳號（沒有帳號的屋主） | 結果、確認 |
| 27 | `/registrations/[id]` | `components/RegistrationDetail.tsx` | 業者、屋主 | 詳情 |
| 28 | `/request/[code]` | `components/mandate-requests/RequestLinkPage.tsx` | 無帳號，登入後是屋主 | 結果，登入後轉為確認流程 |
| 29 | `/requests` | `components/mandate-requests/RequestList.tsx` | 業者、屋主（各一個元件） | 列表 |
| 30 | `/requests/[id]` | `OwnerRequestDetail.tsx`（屋主）、`PracticeRequestDetail.tsx`（業者） | 業者、屋主 | 詳情加確認流程 |
| 31 | `/requests/new` | `components/mandate-requests/RequestNewPage.tsx` | 業者 | 表單，送出後換成結果畫面 |
| 32 | `/requests/proxy/[id]` | `components/proxy-requests/ProxyRequestDetail.tsx` | 業者 | 詳情 |
| 33 | `/requests/proxy/new` | `components/proxy-requests/ProxyRequestNewPage.tsx` | 業者 | 表單，送出後換成結果畫面 |
| 34 | `/settings/members` | `components/MembersPanel.tsx` | 屋主組織與業者組織 | 設定 |
| 35 | `/tenant` | `components/TenantCaseList.tsx` | 承租人 | 列表 |
| 36 | `/tenant/[...rest]` | 無（呼叫 `notFound()`） | 承租人 | 結果（404） |
| 37 | `/tenant/cases/[id]` | `components/TenantCaseView.tsx` | 承租人 | 詳情（頁籤） |

- 各 `page.tsx` 多數只做資料載入與權限分流，畫面在表列的元件內。
- 沒有權限時，頁面回 `NoAccess` 或 `ForbiddenList`、`ForbiddenDetail`，內容是頁首加一段空狀態說明。

## 三、選單現況

### 後台側邊選單的組成

選單項目登記在 `lib/nav/*.ts`，順序由 `lib/nav.ts:29` 的 `NAV_MODULES` 決定。`AppShell` 把項目分三組依序畫出（`components/AppShell.tsx:170`）。

| 順序 | 組 | 項目 | 出現條件 |
|---|---|---|---|
| 1 | 共用項目 | 工作台 `/` | 目前身分不是平台營運者 |
| 2 | 共用項目 | 物件 `/properties` | 同上 |
| 3 | 共用項目 | 案件 `/cases` | 同上 |
| 4 | 共用項目 | 合約 `/contracts` | 同上 |
| 5 | 共用項目 | 申請 `/requests` | 同上 |
| 6 | 共用項目 | 收款帳戶 `/payment-accounts` | 同上 |
| 7 | 共用項目 | 通知 `/notifications` | 同上，有未讀時帶數字徽章 |
| 8 | 共用項目 | 設計 `/design` | 同上 |
| 9 | 身分項目 | 執業主體 `/practice` | 身分種類是 `practice` |
| 10 | 身分項目 | 審核台 `/desk` | 身分種類是 `operator` |
| 11 | 身分項目 | 成員管理 `/settings/members` | 身分種類是 `owner` 或 `practice` |
| 12 | 個人項目 | 我的證書 `/practitioner` | 身分種類是 `practice` |

- 選單上方另有品牌名稱與「建立合約」按鈕。按鈕是 default 樣式，連到 `/properties`（`AppShell.tsx:155`、`lib/nav.ts:118`）。
- 平台營運者看不到共用項目與「建立合約」按鈕（`AppShell.tsx:134`）。
- 身分種類在頁面載入後才由 `/api/auth/identities` 讀入。讀入前只有共用項目。
- 身分種類有四種：`owner`、`practice`、`party`、`operator`（`lib/auth/account-service.ts:86`）。

### 每種身分實際看到的順序

| 身分 | 頁面所在殼層 | 選單由上而下 |
|---|---|---|
| 業者（`practice`） | 後台殼層 | 建立合約按鈕、工作台、物件、案件、合約、申請、收款帳戶、通知、設計、執業主體、成員管理、我的證書 |
| 屋主（`owner`），在後台路徑 | 後台殼層 | 建立合約按鈕、工作台、物件、案件、合約、申請、收款帳戶、通知、設計、成員管理 |
| 屋主，在 `/owner` | 屋主端殼層 | 沒有選單。頂部列只有品牌名稱與帳號列 |
| 平台營運者（`operator`） | 後台殼層 | 審核台（一項，沒有建立合約按鈕） |
| 承租人（`party`），在 `/tenant` | 承租人端殼層 | 沒有選單 |
| 承租人，開後台路徑 | 後台殼層 | 建立合約按鈕、工作台、物件、案件、合約、申請、收款帳戶、通知、設計 |

### 頂部列

| 殼層 | 左側 | 中間 | 右側（由左至右） |
|---|---|---|---|
| 後台殼層 | 頁面區域名稱，secondary 文字色 | 無 | 登入者名稱、身分切換、「成員」按鈕、「登出」 |
| 屋主端殼層 | 品牌名稱，連到 `/owner` | 單項選單時不畫（`OwnerShell.tsx:31`） | 同上 |
| 承租人端殼層 | 品牌名稱，連到 `/tenant` | 無 | 名稱、身分切換、「登出」，沒有「成員」按鈕 |

- 「成員」按鈕在 `components/AccountBar.tsx:48`，沒有身分條件，連到 `/settings/members`。
- 屋主端上方列的選單只有「資產總覽」一項（`lib/nav/owner-overview.ts:5`）。第二項出現時，選單列自動回來。
- 屋主端沒有「通知」「物件」「申請」入口。要到這些頁，屋主必須按「成員」進後台，或直接輸入網址。

### 選單名稱與頁面標題對照

| 選單名稱 | 頂部列左側 | 頁面 h1 | 來源 |
|---|---|---|---|
| 工作台 | 工作台 | 待處理的事 | `Workbench.tsx:98` |
| 物件 | 物件 | 物件列表 | `PropertyListTabs.tsx:44` |
| 案件 | 案件 | 案件列表 | `CaseList.tsx:45` |
| 合約 | 合約 | 合約列表 | `ContractList.tsx:174` |
| 申請 | 申請 | 申請列表 | `RequestList.tsx:107` |
| 收款帳戶 | 收款帳戶 | 收款帳戶列表 | `PaymentAccountList.tsx:331` |
| 通知 | 通知 | 通知列表 | `NotificationList.tsx:51` |
| 設計 | 設計 | 設計樣式 | `DesignShowcase.tsx:82` |
| 執業主體 | 執業主體 | 執業主體登錄 | `PracticePanel.tsx:94` |
| 審核台 | 審核台 | 審核項目列表 | `DeskQueue.tsx:105` |
| 成員管理 | 成員管理 | 成員管理 | `MembersPanel.tsx:71` |
| 我的證書 | 我的證書 | 證書與任職 | `PractitionerPanel.tsx:190` |

- `/practitioner` 沒有權限時，空狀態頁首又是第三種名稱「我的證書登錄」（`app/practitioner/(page)/page.tsx:22`）。
- 沒有選單項目的頁面，頂部列左側沿用最接近的選單名稱。例：`/registrations/[id]` 顯示「物件」（`lib/nav.ts:174`）。

## 四、每一頁的區塊清單

每頁先寫由上而下的順序，再寫數量與巢狀。「卡片巢狀」指卡片內再放卡片。

### 後台殼層的頁面

#### `/` 工作台

1. 頁首：標題「待處理的事」，右側 primary「建立合約」。
2. 申請提醒 Alert：0 到 n 則。條件：屋主組織有尚未送出的申請（`Workbench.tsx:110`）。
3. 兩欄（xl 以上並排）：左欄卡片「等我處理，流程才會前進」，內含表格或空狀態，標題右側有連結「全部合約」。右欄卡片「概況」，內含 3 到 4 個 Statistic，每個是連結。

- 數量：頁首 1、提示 0 到 n、卡片 2。
- 卡片巢狀：無。
- 平台營運者進來時，只有頁首加一段空狀態（`app/(workbench)/page.tsx:26`）。

#### `/cases` 案件列表

1. 頁首：「案件列表」，沒有動作。
2. 篩選列：Segmented 5 段（全部、草稿、簽署中、生效中、已結束）。
3. 表格：8 欄，橫向捲動 1000px，沒有操作欄。

- 數量：頁首 1、篩選列 1、表格 1。沒有說明段落。
- 空狀態有 primary「建立合約」，連到 `/properties`（`CaseList.tsx:59`）。

#### `/cases/[id]` 案件詳情

由上而下：

1. 頁首：標題是案件名稱，標籤是案件狀態，屋主進入時多一個「檢視」或「唯讀」標籤，有返回連結。
2. 下一步卡片：標題、負責人、補充說明。動作是 default 的「前往目前合約」或「前往物件」。
3. 主欄：
   1. 卡片「委託人資料」。條件：屋主的委託管理案件。
   2. 卡片「終止委託」。條件：委託管理案件生效中，有終止權限。
   3. 卡片「結束此案件」。條件：代管租賃案件的委託已無效。
   4. 卡片「放棄案件」。條件：草稿，或簽署中的順序說明。
   5. 卡片「通知屋主」。條件：轉租案件的主辦組織。
   6. Alert 成功「業者已記錄書面通知」。條件：屋主看轉租案件且已記錄。
   7. 卡片「案件成員 N」：表格、分隔線、內嵌 inline Form「加入共同承租人」、更新 email 的 Modal。表單與分隔線條件：主辦組織且有管理成員權限。
   8. 卡片「合約 N」：表格。條件：有合約。
4. 側欄：卡片「案件屬性」，Descriptions 5 到 7 列。
5. 全寬：一組 Collapse，面板見下。

Collapse 面板（`CaseDetail.tsx:155`）：

| 面板 | 條件 | 預設 |
|---|---|---|
| 帳務設定 | 主辦組織或屋主唯讀版本 | 展開 |
| 修繕紀錄 | 同上，且不是委託管理案件 | 收合 |
| 入住點交 | 同上 | 收合 |
| 退租點交 | 同上，且不是委託管理案件 | 退租中時展開 |
| 系統外結算 | 主辦組織且不是委託管理案件，或屋主在委託無效時 | 結算中時展開 |
| 案件事件 N | 有事件 | 收合 |

- 帳務設定面板內有 7 個區段：社宅代管旗標、押金、期別、記錄入帳（條件）、入帳紀錄、匯款識別、預設收款帳戶。每段是一個標題加表格或表單。
- 修繕紀錄的新增、轉知、詳情用三個 Drawer（`CaseRepairPanel.tsx:134`）。
- 數量：頁首 1、卡片 4 到 6、Collapse 1 組（3 到 6 個面板）、內嵌表單 1。提示 0 到 1。
- 卡片巢狀：無。面板內是區段，不是卡片。

#### `/contracts` 合約列表

1. 頁首：「合約列表」，沒有動作。
2. 篩選列：Segmented（全部加各狀態，各帶筆數）、物件 Select、租期 RangePicker。
3. 表格：10 欄，橫向捲動 1100px，操作欄固定在右側。

- 數量：頁首 1、篩選列 1、表格 1。
- 列上動作是文字按鈕：繼續編輯、開啟、撤回（danger 加 Popconfirm）、已簽 PDF、複製為新草稿（`ContractList.tsx:124`）。
- 空狀態有 primary「建立合約」（`ContractList.tsx:207`）。

#### `/contracts/new` 建約第 1 步

1. 標題「建立合約」，下方水平步驟條 4 步（目前在第 1 步）。
2. 卡片「案件與物件」：案件種類標籤、合約名稱、物件摘要 Descriptions。
3. 卡片（無標題）：分流條件表單（2 到 3 個 Select）、Alert 說明、範本說明。
4. 錯誤 Alert：0 到 1，條件是建立失敗。
5. 底部動作列：左側草稿狀態文字，右側「返回物件」與 primary「下一步」。

- 數量：頁首 1、步驟條 1、卡片 2、提示 1 到 2。
- 卡片巢狀：無。

#### `/contracts/[id]` 合約詳情

由上而下：

1. 頁首：標題「合約 #末碼」，標籤是狀態（mock 模式多一個標籤）。右側按鈕：草稿是 primary「繼續編輯」。已完成是 primary「下載已簽 PDF」加 default「下載 Audit Trail File」。
2. 提示：0 到 n 個 Alert。來源：共有人同意書提醒（草稿）、操作失敗、失效提醒（可帶「撤回」按鈕）。
3. 下一步卡片：動作是 danger「撤回」或 primary「複製為新草稿」。簽署中另有「取得簽署連結」「重寄簽署通知」，mock 模式有模擬 webhook 按鈕列。
4. 主欄（xl 以上在左）：
   1. 共有人同意書面板（SettingsSection，內有 Alert、表單、表格）。條件：租賃合約草稿。
   2. 卡片「審閱期」（含表單）。條件：草稿。
   3. 紙本簽署卡片。條件：選了紙本簽署。線上簽署時不畫。
   4. 卡片「簽署進度」，內含垂直步驟條。條件：非草稿。
   5. 卡片「租賃條件」，Descriptions 3 列。條件：非委託管理合約。
   6. 卡片「條款與附件」，Descriptions 3 到 5 列。
   7. 卡片「關聯合約」，橫向鏈。條件：有衍生鏈。
5. 側欄（xl 以上在右）：卡片「合約屬性」（Descriptions）、卡片「文件」（檔案列）、卡片「合約歷程」（Timeline）。
6. 全寬：卡片「簽章紀錄」（每筆含 Descriptions 與表格，條件：有紀錄），卡片「合約內容與簽署區域」或「合約預覽（唯讀）」（逐頁顯示 PDF）。

- 數量：頁首 1、提示 0 到 n、卡片 8 到 11（線上簽署的非草稿合約固定 8 張）。
- 卡片巢狀：簽章紀錄卡片內的 `h3` 子標題不是卡片。無卡片巢狀。

#### `/contracts/[id]/edit` 建約第 1 到 4 步

整頁是 WizardFrame：標題加水平步驟條，內容一次只畫一步，底部動作列。標題是「建立合約：草稿 #末碼」。底部列左側有連結「先離開」與草稿狀態文字，右側「上一步」加 primary「下一步」。第 4 步的 primary 是「確認送簽」。

租賃類合約（租賃、包租、轉租）各步內容：

| 步驟 | 內容（由上而下） | 卡片數 |
|---|---|---|
| 第 1 步 物件與範本 | 卡片「出租物件」（Descriptions）、卡片（分流條件，Form 加 Alert）、卡片「範本與選用條款」（升版提示 Alert 條件、條款勾選） | 3 |
| 第 2 步 填寫欄位 | 一個 Form 內：卡片「雙方資訊」（含執業人員指派區與 Alert 0 到 4）、卡片「租金與租期」、卡片「租賃範圍」（條件：包租與轉租）、卡片「設備附件」（表格）、卡片「狀態附件」（條件） | 3 到 5 |
| 第 3 步 預覽與簽署區 | 卡片「簽署區檢核」、卡片（逐頁 PDF 加簽名框拖放） | 2 |
| 第 4 步 確認送簽 | 送簽阻擋 Alert（0 到 n）、卡片「審閱期」、卡片「簽署方式」、Alert 簽署序列、確認提示 Alert（0 到 n）、換證 Alert（0 到 n）、卡片「送出前摘要」（兩欄 Descriptions） | 3 |

委託管理合約的差異（`components/contract-wizard/management/`）：

| 步驟 | 內容 | 卡片數 |
|---|---|---|
| 第 1 步 | 卡片「委託管理契約書」（Alert 加範本說明） | 1 |
| 第 2 步 | 一個 Form 內：雙方、受託人資料、委託期間、報酬給付、委託項目、交付、租賃單位標記（每單位一組欄位）、狀態附件（表格加 Alert）、通知 | 最多 9 |
| 第 3 步與第 4 步 | 同租賃類 | 2、3 |

- 數量（最大值）：第 2 步委託管理合約是頁首 1、步驟條 1、Form 1、卡片 9、底部列 1。
- 每一步的卡片都是平鋪，沒有巢狀。
- 路由 `/contracts/new` 與這一頁共用 WizardFrame，但前者標題與草稿狀態文字不同。

#### `/design` 設計樣式

1. h1「設計樣式」。
2. Alert 1 則。
3. 8 張 Sample 卡片：字階、色彩、間距與圓角、Table 與 Tag、Button、Card 與 Descriptions、Menu 與 Layout、Form 與 Alert 與 Steps。

- 數量：頁首 1、提示 1 以上、卡片 8。`docs/ui/final/data/results.json` 記錄這頁有 5 處巢狀卡片。

#### `/desk` 審核項目列表

1. 頁首：「審核項目列表」。
2. 篩選列：Segmented 2 段（待核對、已結案，各帶筆數）。`active` 固定為 false，所以沒有「清除篩選」。
3. 表格：橫向捲動 max-content，每列有「核對」。

- 數量：頁首 1、篩選列 1、表格 1。

#### `/desk/items/[id]` 審核項目

有兩個元件，依項目類型切換。兩者都是 DetailPage。標題是項目類型名稱，標籤是項目狀態，返回連結「返回審核台」。

業別與認領項目（`DeskItemPanel.tsx`）：

1. 下一步卡片。
2. 主欄：卡片「業別」、卡片「認領方」（內有 Alert 與 1 到 2 個 Descriptions）、證據檔卡片（表格）、卡片「歷次核對」（表格，條件：有紀錄）、卡片「登錄核對結果」（Form，條件：業別項目且未結案）、卡片「判定歸屬」（Form，條件：認領項目且未結案）。
3. 側欄：卡片「項目屬性」、卡片「執業主體」。

證書、任職與同意書項目（`CredentialReviewPanel.tsx`）：

1. 提示：Alert 0 到 1（同一證號在別處有任職）。
2. 下一步卡片。
3. 主欄：卡片「同一證號的其他任職」（條件）、證據卡片（條件）、卡片「歷次核對」（條件）、卡片「登錄核對結果」（Form，條件：未結案）。
4. 側欄：卡片「項目屬性」、「執業人員」、「任職」（後兩張有條件）。

- 數量（最大值）：業別與認領各 7 張卡片，證書類 8 張卡片。頁首各 1，提示 0 到 1。
- 判定表單在主欄最下方，是卡片內的 Form。

#### `/desk/ownership/[id]` 出租權源核對

1. 頁首：標題「出租權源核對」（修正建號項目是另一個標題）。
2. 提示：Alert 0 到 1（項目停在待處理）。
3. 下一步卡片。
4. 主欄，依狀態分四種：
   1. 一般項目：兩張並排卡片「登錄方填的資料」「使用者送的謄本資料」，其下是卡片「判定」（Form，內含所有權部編輯器與送出前確認 Modal）。條件：未結案。
   2. 矛盾個案：兩張並排卡片、個案區塊取代判定表單。
   3. 修正建號項目：3 張並排比對卡片，加卡片「核准」（Form）與卡片「退回」（Form），各含確認 Modal。
   4. 已結案：卡片「判定結果」，條件式卡片「謄本的所有權部」。
5. 側欄：卡片「項目屬性」。

- 數量（最大值，修正建號未結案）：頁首 1、提示 1、卡片 7（下一步、屬性、3 張比對、核准、退回）。

#### `/desk/co-owner-consents/[id]` 共有人同意書核對

1. 頁首：標題「共有人同意書核對」。
2. 提示：Alert 0 到 1。
3. 下一步卡片。
4. 主欄：卡片「同意書資訊」、卡片「涵蓋的共有人」（表格）、卡片「判定」（Form，條件：待核對）、卡片「記錄撤回同意」（Form，條件：已通過）。
5. 側欄：卡片「項目屬性」。

- 數量（最大值）：卡片 6。

#### `/notifications` 通知列表

1. 頁首：「通知列表」，右側 default「全部標為已讀」。
2. 篩選列：Segmented 2 段（全部、未讀）。
3. 表格：4 欄，操作欄固定在右側，列上有「標為已讀」。

- 數量：頁首 1、篩選列 1、表格 1。

#### `/practice` 執業主體登錄

1. 頁首：「執業主體登錄」。
2. 提示：Alert 0 到 n，每個需補件或已失效的業別一則。
3. 卡片「基本資料」：Descriptions 3 欄。
4. 卡片「業別」：表格。
5. 卡片「執業人員任職」：表格，有 danger 文字按鈕。
6. 卡片「送件或補件」：Form 加 Upload 加 primary 送出。唯讀角色時是一則 Alert。

- 數量：頁首 1、提示 0 到 n、卡片 4。
- 沒有登錄資料時，頁首加一段空狀態。

#### `/practitioner` 證書與任職

- 狀態一（尚未同意個資告知）：頁首、卡片（告知全文，條件式 Alert 0 到 2、primary「同意」加 default「不同意」）。
- 狀態二（已同意）：
  1. 頁首：「證書與任職」。
  2. 提示：Alert 0 到 n（需補件的證書與任職）。
  3. 卡片「我的證書」：表格。
  4. 卡片「在這個執業主體的任職」：表格，含 Upload 與 danger 文字按鈕。
  5. Alert 0 到 1（操作結果訊息）。
  6. 卡片「登錄或補件證書」：Form，欄位 8 個以上，內有 Alert 0 到 3，primary 送出在表單底部。

- 數量（最大值，狀態二）：頁首 1、提示 n 加 1、卡片 3。

#### `/properties` 物件列表

1. 頁首：「物件列表」，右側 primary「登錄物件」。
2. Tabs：「物件」與「登錄申請 N」兩個頁籤，頁籤選擇寫進網址的 `tab` 參數。
   - 「物件」頁籤：說明段落、篩選列（Segmented 3 段、搜尋 Input、條件式 Switch「顯示已封存」）、表格（6 欄）。每列可展開，展開內容是巢狀的租賃單位表格（8 欄，size small）。
   - 「登錄申請」頁籤：說明段落、表格（3 欄，沒有篩選列）。
3. Modal：登錄與編輯物件的表單（`PropertyEditorModal.tsx:226`）。

- 數量：頁首 1、頁籤 1（2 個面板）、篩選列 1、表格 2 加巢狀表格 1。
- 列上動作：物件列有「建立案件」下拉、「查看」。租賃單位列有「建立案件」、「編輯」、「封存」。

#### `/properties/[id]` 物件詳情

1. 頁首：標題是物件名稱，標籤含核對狀態、已封存、來源。右側 primary「新增分租單位」加 default「封存」。條件：未封存，所有權已變更時沒有 primary。
2. 下一步卡片（沒有動作）。
3. 主欄：
   1. 卡片「案件」：展開式表格，右上角是 default 的「建立案件」下拉或「建立租賃案件」等單一按鈕。
   2. 卡片「所有權部」。條件：有所有權部資料。
   3. Tabs 3 個面板：
      - 「基本資料」：Descriptions。
      - 「建號與核對」：建號區塊（Alert、Descriptions、Button、修正 Modal）加所有權區塊（Alert 加最多 3 張卡片：出租權源文件、個資告知、上傳謄本）。
      - 「單位」：表格。
4. 側欄：卡片「物件屬性」。
5. Modal：新增分租單位。

- 數量（最大值）：頁首 1、卡片 4 加頁籤內最多 3 張、頁籤 1。
- 卡片巢狀：無。頁籤內的卡片與頁籤外的卡片同層。

#### `/registrations/[id]` 登錄申請詳情

1. 頁首：標題是申請名稱，標籤是登錄步驟。右側 default「編輯申請內容」加 danger「收回申請」（Popconfirm）。
2. 提示：Alert 1（申請說明）。
3. 下一步卡片。
4. 主欄：
   1. Alert 1（案件區的位置改放說明）。
   2. 小標題 h2「申請內容」加 Descriptions。
   3. 小標題 h2「建號」加建號區塊。
   4. 小標題 h2「謄本」加所有權區塊（最多 3 張卡片）。
5. 側欄：卡片「申請屬性」。

- 數量：頁首 1、提示 2、卡片 2 加最多 3、三個以 h2 分段的區塊。
- 沒有 Tabs，與 `/properties/[id]` 呈現同樣的建號與謄本內容。

#### `/requests` 申請列表

- 業者版：
  1. 頁首：「申請列表」，右側 default「建立代辦申請」（條件：有代辦資料）加 primary「產生申請連結」。
  2. 說明段落。
  3. 表格：7 欄，操作欄固定在右側，沒有篩選列。
- 屋主版：頁首、說明段落、表格 6 欄、沒有頁首動作、沒有篩選列。

- 數量：頁首 1、提示 1、表格 1。

#### `/requests/[id]` 申請詳情（屋主版）

DetailPage，標題是「業者名稱 的申請種類」，標籤是申請狀態。

1. 下一步卡片。
2. 主欄（屋主確認流程 `OwnerRequestFlow`，待屋主確認時）：
   1. 水平步驟條「登錄物件並交謄本、平台核對、送出申請」。
   2. 卡片「業者代填的物件資料」（Descriptions、Alert、告知、兩個 size large 按鈕）。條件：業者有代填。
   3. 卡片「謄本」，內含出租權源文件、個資告知、上傳謄本三張卡片。條件：物件尚未成立。
   4. 卡片「選擇要交出的租賃單位」：勾選列清單，空時顯示空狀態加按鈕。
   5. 卡片「申請送出者資料告知」。條件：已選單位。
   6. Alert 0 到 2、提示段落、「已選 N 個租賃單位」、size large 的 primary「送出申請」。
3. 主欄（送出後）：告知卡片（條件）、步驟條（條件）、卡片「申請內容」、danger 按鈕「收回申請」或「結束申請」（size large）。
4. 每個共有物件單位另有一個共有人同意書卡片（0 到 n）。
5. 側欄：卡片「業者與申請」。

- 數量（待確認狀態最大值）：卡片 6 加 3 張巢狀、步驟條 1、提示 2。
- 卡片巢狀：有。卡片「謄本」內含 3 張卡片（`OwnerTranscriptStep.tsx:66`）。

#### `/requests/[id]` 申請詳情（業者版）

1. 頁首：標題是申請種類，標籤是狀態。
2. 下一步卡片：動作依狀態。待接受是 danger「不接受」加 primary「接受」。已接受是「擬定委託管理合約」（primary，按鈕在 `DraftContractEntry.tsx:76`）加 danger「結束申請」。下方有 Alert 0 到 2。
3. 主欄：接受前是卡片「代填的物件資料」。接受後是卡片「受託的租賃單位」（表格）與卡片「委託人」。
4. 側欄：卡片「申請資訊」。接受後沒有主欄區塊時，申請資訊改放主欄占滿寬度（`PracticeRequestDetail.tsx:315`）。
5. Modal：接受並指派管理人員（Radio 清單）。

- 數量：頁首 1、卡片 4。

#### `/requests/new` 產生申請連結

- 表單狀態：SettingsPage，標題「產生申請連結」。外層是一個 Form。
  1. 提示：Alert 0 到 1（錯誤）。
  2. 卡片「申請的種類」。
  3. 卡片「代填物件資料（選填）」。
  4. 卡片「代傳謄本（選填）」，條件：勾選代填。
  5. primary「產生申請連結」。
- 結果狀態：頁首「已產生…連結」，Alert 1 到 2，卡片「給屋主的連結」（QR code、連結、primary「複製連結」），兩個 default 按鈕「再產生一個」「查看這份申請」。
- 沒有可產生的種類時：頁首加空狀態與 primary「前往執業主體」。

- 數量：表單狀態卡片 2 到 3，結果狀態卡片 1。

#### `/requests/proxy/[id]` 代辦申請詳情

1. 頁首：標題含屋主名稱，標籤是階段，有返回連結。
2. 提示：條件，一次性連結卡片（卡片，內含 Alert 與 primary「複製連結」）。
3. 下一步卡片：動作是 primary「重新產生連結」、danger「撤銷連結」、primary 連結等。
4. 主欄：卡片「補傳謄本」（Form，條件）、卡片「申請資訊」。沒有側欄。
5. Modal：重新產生或撤銷連結的確認。

- 數量：頁首 1、卡片 3 到 4。

#### `/requests/proxy/new` 建立代辦申請

- 表單狀態：SettingsPage。提示 Alert 1 到 2，卡片 4（申請的種類、屋主資料、物件資料、代傳謄本），primary 送出。
- 結果狀態：頁首、Alert 0 到 1、卡片「補傳謄本」（條件）、兩個 default 按鈕。

- 數量：表單狀態卡片 4。

#### `/settings/members` 成員管理

1. 頁首：「成員管理」。
2. 卡片「邀請成員」：inline Form（email、角色、primary 送出）。條件：組織管理員。
3. 卡片「成員」：表格，操作是 danger 文字按鈕加 Popconfirm。
4. 卡片「待處理的邀請」：表格。條件：組織管理員。

- 數量：頁首 1、卡片 2 到 3。

#### `/demo/mail` 寄件紀錄

1. 頁首列：標題、default 按鈕。
2. Alert 1。
3. 表格。

- 數量：Alert 1、表格 1。套後台殼層。

### 屋主端殼層

#### `/owner` 資產總覽

1. 頁首：「資產總覽」，沒有動作。
2. 說明段落：資料截止時間。
3. 卡片（概況）：3 到 8 個 Statistic，分兩組。財務數字只在屋主有財務權限時出現。
4. 提示：Alert 0 到 n（業者的管理權限被撤銷）。
5. 卡片「需要注意（N 件）」：清單，空時顯示空狀態。
6. 卡片「委託管理（N）」：列清單，每列有「查看案件」。
7. 租賃單位區：h2「全部租賃單位（N）」、說明段落、篩選列（Segmented 加 3 個 Checkbox）、卡片（無內距）內含表格。窄螢幕改成每個單位一張卡片，卡片內有 Descriptions。

- 數量：頁首 1、提示 1 加 n、卡片 4（窄螢幕另加每單位 1 張）、篩選列 1。
- 沒有物件時只有頁首與一張空狀態卡片，內有 primary「登錄物件」。只有委託管理案件時，只有頁首加卡片「委託管理」。

#### `/owner/cases/[id]` 屋主的案件詳情

- 與 `/cases/[id]` 是同一個元件（`CaseDetail`，`readOnly`），版面相同。
- 差異：頁首多「檢視」或「唯讀」標籤，返回連結是「返回資產總覽」。「委託人資料」卡片出現。「案件成員」沒有加入與更新 email。Collapse 面板為唯讀版本。
- 數量：同 `/cases/[id]`。

### 無殼層的頁面

#### `/login` 登入

1. 單一置中卡片（`AuthPanel`），內含：
2. Alert 0 到 2（錯誤或已重寄）。
3. 依步驟三選一：
   - 信箱表單（1 欄加 primary 全寬按鈕）。
   - 驗證碼表單（Input.OTP 加 primary 全寬按鈕加兩個文字按鈕）。
   - 選身分的流程（兩個大按鈕，之後是 Form 加送出與返回）。

- 數量：卡片 1、提示 0 到 2、表單 1。

#### `/request/[code]` 申請連結

- 無效連結：h1「連結無法使用」加 Alert 1。
- 未登入：h1、Descriptions（業者資料）、primary 全寬「登入並繼續」。
- 登入後：h1 加標籤、一行說明、同 `/requests/[id]` 的屋主確認流程（見該頁屋主版）、default 按鈕「查看申請詳情」（送出後）。
- 首次使用沒有身分時：多一個 Form「屋主名稱」加 primary「建立屋主帳號並繼續」。
- 版面是置中單欄，寬度以 375px 為底，按鈕是 size large。

#### `/confirm/[code]` 紙本簽署確認

1. h1：文件名稱，加說明段落。
2. Descriptions：契約摘要。
3. 段落：「你是這份契約的…」。
4. 區段「個人資料告知」：告知全文加 Checkbox。
5. 區段「契約掃描檔」：連結。
6. 區段「確認」：兩個 size large 按鈕（確認、否認），確認後進入複核畫面。

- 數量：區段 3、Descriptions 1。沒有卡片。

#### `/proxy-confirm/[code]` 代辦申請確認

1. h1、說明段落。
2. Alert 0 到 1（內容已更新）。
3. Descriptions：申請摘要。
4. 區段「告知」：一段說明加 3 塊告知。
5. 區段「聲明」。
6. 區段「回答」：兩個 size large 按鈕（同意、不同意），不同意時換成原因與送出。

- 數量：區段 3、Descriptions 1。沒有卡片。

#### `/demo/otp` 驗證碼

1. 置中單欄：標題與 default「重新整理」。
2. Alert 1。
3. 表格。

- 版面用 inline style（`DemoOtpList.tsx:22`）。

### 只列一列的頁面

`/tenant`、`/tenant/cases/[id]`、`/tenant/[...rest]`、`/payment-accounts`、`/demo/mail`、`/demo/otp` 不做區塊清單（`/demo/mail` 與 `/demo/otp` 上方有簡述）。

## 五、主要動作的位置

「primary」指 antd `type="primary"` 的按鈕。

| 頁 | 主要動作（primary） | 次要動作 | 危險動作 |
|---|---|---|---|
| `/` | 頁首：建立合約 | 列內文字連結「繼續編輯」「去簽署」 | 無 |
| `/cases` | 只在空狀態：建立合約 | 無 | 無 |
| `/cases/[id]` | 沒有頁首動作。各面板自帶 primary：建立入住點交（`CaseInspectionPanel.tsx:155`）、新增與轉知修繕（`CaseRepairPanel.tsx:120`）、發起退租（`CaseMoveOutPanel.tsx:103`）、記錄並結案（`CaseSettlementPanel.tsx:300`） | 下一步卡片的「前往目前合約」「前往物件」；案件成員的「加入」「更新 email」 | 面板內：放棄案件（`CaseAbandonPanel.tsx:78`）、終止委託（`MandateTerminatePanel.tsx:123`）、結束此案件（`CaseReleasePanel.tsx:112`）。三者在主欄卡片內，不在頁首 |
| `/contracts` | 只在空狀態：建立合約 | 列內文字按鈕：繼續編輯、開啟、已簽 PDF、複製為新草稿 | 列內：撤回（danger 文字按鈕加 Popconfirm） |
| `/contracts/new` | 底部列：下一步 | 底部列：返回物件 | 無 |
| `/contracts/[id]` | 頁首：繼續編輯（草稿）、下載已簽 PDF（已完成）。下一步卡片：複製為新草稿 | 頁首：下載 Audit Trail File。下一步卡片：取得簽署連結、重寄簽署通知 | 下一步卡片與失效 Alert：撤回（danger 加 Popconfirm） |
| `/contracts/[id]/edit` | 底部列：下一步、確認送簽 | 底部列：上一步、先離開 | 無 |
| `/desk` | 無（列內「核對」連結） | 無 | 無 |
| `/desk/*/[id]` | 判定表單卡片內：送出判定、送出（按鈕在表單底部） | 無 | 無 |
| `/notifications` | 無 | 頁首：全部標為已讀（default）。列內：標為已讀 | 無 |
| `/practice` | 「送件或補件」卡片底部：送出 | 無 | 任職列：danger 文字按鈕 |
| `/practitioner` | 「同意」，以及「登錄或補件證書」卡片底部：送出 | 「不同意」、列內上傳 | 任職列：danger 文字按鈕加 Popconfirm |
| `/properties` | 頁首：登錄物件。空狀態的登錄物件是 default（物件頁籤）或 primary（登錄申請頁籤） | 列內：建立案件下拉、查看、編輯 | 列內：封存（文字按鈕，不用 danger 樣式） |
| `/properties/[id]` | 頁首：新增分租單位 | 頁首：封存（default）。案件卡片右上角：建立案件（default） | 無 danger，封存刻意不用 danger（`ArchivePropertyButton.tsx:4`） |
| `/registrations/[id]` | 無 primary | 頁首：編輯申請內容（default） | 頁首：收回申請（danger 加 Popconfirm） |
| `/requests` | 頁首：產生申請連結（業者） | 頁首：建立代辦申請（default）。列內：查看 | 無 |
| `/requests/[id]` 業者版 | 下一步卡片：接受、擬定委託管理合約 | 下一步卡片外的 Modal：先不要 | 下一步卡片：不接受、結束申請（danger） |
| `/requests/[id]` 屋主版 | 主欄最下方：送出申請（size large）。告知卡片：同意 | 同意與不同意並列，size large | 主欄：收回申請、結束申請（danger，size large） |
| `/requests/new` | 表單底部：產生申請連結。結果畫面：複製連結 | 結果畫面：再產生一個、查看這份申請 | 無 |
| `/requests/proxy/[id]` | 下一步卡片：依階段，重新產生連結等 | 無 | 下一步卡片：撤銷連結（danger） |
| `/settings/members` | 邀請卡片內：送出 | 無 | 成員列與邀請列：移除與撤銷（danger 文字按鈕加 Popconfirm） |
| `/owner` | 只在空狀態：登錄物件 | 列內「查看案件」「查看申請」 | 無 |
| `/request/[code]` | 登入前：登入並繼續。登入後同屋主版 | 同屋主版 | 同屋主版 |
| `/confirm/[code]`、`/proxy-confirm/[code]` | 確認或同意（size large、全寬） | 否認或不同意（size large、全寬） | 無 |

## 六、同類頁面之間的不一致

行號以 `origin/dev` 為準。

### 詳情頁

1. 同樣內容用四種方式組織。
   - 物件詳情用 Tabs，內容是基本資料、建號與核對、單位（`PropertyDetail.tsx:161`）。
   - 登錄申請詳情用 h2 加長捲動，內容是申請內容、建號、謄本（`RegistrationDetail.tsx:105`、`:109`、`:113`）。兩頁都用 `AnchorPanel` 與 `OwnershipPanel`。
   - 案件詳情把操作區放進 Collapse（`CaseDetail.tsx:224`）。
   - 合約詳情是 11 張以內的平鋪卡片（`ContractDetail.tsx:787`）。
2. 承租人端與主辦端用不同容器呈現同類內容。承租人案件用 Tabs 放概況、點交、修繕（`TenantCaseView.tsx:48`）。主辦端用 Collapse 放帳務、修繕、點交、結算（`CaseDetail.tsx:224`）。
3. 側欄內容與標題不統一。
   - 案件：1 張「案件屬性」（`CaseDetail.tsx:225`）。
   - 合約：3 張「合約屬性」「文件」「合約歷程」（`ContractDetail.tsx:779`）。
   - 物件：1 張「物件屬性」（`PropertyDetail.tsx:121`）。
   - 登錄申請：1 張「申請屬性」（`RegistrationDetail.tsx:80`）。
   - 屋主申請：1 張「業者與申請」，用 SettingsSection（`OwnerRequestDetail.tsx:54`）。
   - 業者申請：「申請資訊」，有時在側欄，有時占滿主欄（`PracticeRequestDetail.tsx:315`）。
   - 代辦申請：沒有側欄（`ProxyRequestDetail.tsx:119`）。
   - 審核台：「項目屬性」加相關資料卡片（`DeskItemPanel.tsx:137`）。
4. 提示的位置不統一。合約與登錄申請用 DetailPage 的 `notices`（`ContractDetail.tsx:725`、`RegistrationDetail.tsx:78`）。案件把 Alert 放進主欄（`CaseDetail.tsx:259`）。登錄申請另有一則 Alert 放在主欄（`RegistrationDetail.tsx:103`）。
5. 詳情頁的主要動作位置有五種。
   - 頁首：合約（`ContractDetail.tsx:367`）、物件（`PropertyDetail.tsx:109`）。
   - 下一步卡片：業者申請（`PracticeRequestDetail.tsx:187`）、代辦申請（`ProxyRequestDetail.tsx:81`）。
   - 表單底部：審核台（`DeskItemPanel.tsx:327`）。
   - 主欄最下方的大按鈕：屋主申請（`OwnerRequestFlow.tsx:569`）。
   - 面板內：案件（見第五節）。
6. 同一頁出現多顆 primary。案件詳情的多個 Collapse 面板各有 primary，同時展開時同屏不只一顆（`CaseInspectionPanel.tsx:155`、`CaseRepairPanel.tsx:120`、`CaseMoveOutPanel.tsx:103`、`CaseSettlementPanel.tsx:300`）。頁首與下一步元件的註解寫每個畫面至多一顆（`PageHeader.tsx:19`、`NextStep.tsx:19`）。
7. 建立案件是主要業務入口，但按鈕是 default。位置在案件卡片右上角（`CasesPanel.tsx:59`、`CreateCaseEntry.tsx:33`）。同頁的 primary 是「新增分租單位」。
8. 返回連結文字各頁自訂：「返回合約列表」（`ContractDetail.tsx:723`）、「返回案件列表」（`CaseDetail.tsx:58`）、「返回登錄申請列表」（`RegistrationDetail.tsx:76`）、「返回審核台」（`DeskItemPanel.tsx:135`）。屋主進案件頁時是「返回資產總覽」。

### 列表頁

9. 篩選列內容不一致。
   - 合約：Segmented 加 Select 加 RangePicker（`ContractList.tsx:175`）。
   - 物件：Segmented 加搜尋 Input 加 Switch（`PropertyList.tsx:154`）。
   - 案件、通知、收款帳戶：只有 Segmented（`CaseList.tsx:46`、`NotificationList.tsx:58`、`PaymentAccountList.tsx:339`）。
   - 審核台：Segmented，`active` 固定 false（`DeskQueue.tsx:106`）。
   - 登錄申請與申請列表：沒有篩選列（`RegistrationList.tsx:34`、`RequestList.tsx:105`）。
10. 說明段落有無不一致。收款帳戶、物件、登錄申請、申請列表有（`PaymentAccountList.tsx:338`、`PropertyList.tsx:153`、`RegistrationList.tsx:35`、`RequestList.tsx:115`）。合約、案件、通知、審核台沒有。
11. 頁首主要動作有無不一致。物件、收款帳戶、申請有 primary（`PropertyListTabs.tsx:47`、`PaymentAccountList.tsx:333`、`RequestList.tsx:49`）。合約與案件的頁首沒有動作，建立合約只出現在空狀態（`ContractList.tsx:207`、`CaseList.tsx:59`）。
12. 建立合約的入口有三種文字。側邊選單、工作台、案件空狀態、合約空狀態叫「建立合約」，物件頁叫「登錄物件」與「建立案件」。「建立合約」的目的地都是 `/properties`（`lib/nav.ts:118`）。
13. 表格設定不一致。橫向捲動寬度有 1000、1100、1116 與 max-content（`CaseList.tsx:68`、`ContractList.tsx:215`、`PropertyList.tsx:204`、`DeskQueue.tsx:123`）。內嵌表格用 size small，頁面表格用 middle（`PropertyList.tsx:74`、`ListTable.tsx:22`）。
14. 列上動作的呈現不一致。合約列是 Link 包 Button type link（`ContractList.tsx:124`）。申請列是同樣的包法（`RequestList.tsx:25`）。案件列沒有操作欄，只有名稱連結（`CaseList.tsx:70`）。
15. 頁籤與頁首的關係。物件頁的頁首在 Tabs 之上，頁籤內的列表不畫頁首（`PropertyListTabs.tsx:43`、`PropertyList.tsx:152`）。其他列表頁的頁首在 ListPage 內。

### 設定頁與表單

16. 頁首標題與頂部列名稱的關係不一致。`PageHeader` 的註解寫兩處不寫同一個詞（`PageHeader.tsx:12`）。成員管理兩處完全相同。物件、案件、合約、申請、收款帳戶、通知的 h1 是選單名稱加「列表」。工作台、設計、執業主體、審核台、我的證書的 h1 是另一組詞（見第三節對照表）。
17. 新增與編輯的容器有五種。
    - 彈窗 Modal：物件（`PropertyEditorModal.tsx:226`）、收款帳戶（`PaymentAccountList.tsx:154`）、更新 email（`CaseDetail.tsx:314`）。
    - 抽屜 Drawer：修繕（`CaseRepairPanel.tsx:134`）。
    - 卡片內的 inline Form：加入共同承租人（`CaseDetail.tsx:300`）。
    - 設定區段表單：邀請成員（`MembersPanel.tsx:73`）。
    - 獨立頁：合約精靈（`ContractWizard.tsx:633`）。
18. 確認危險或不可逆動作的方式有四種。Popconfirm（`ContractList.tsx:142`、`MembersPanel.tsx:160`）、`modal.confirm`（`PracticeRequestDetail.tsx:150`、`OwnerRequestFlow.tsx:330`）、`ConfirmDialog`（`ReviewForm.tsx:183`）、Modal 加自訂頁尾（`ProxyLinkDialog.tsx:60`）。
19. danger 樣式的使用不一致。「撤回」是 danger（`ContractDetail.tsx:352`），「封存」不是（`ArchivePropertyButton.tsx:4`）。「結束此案件」與「放棄案件」是 primary 加 danger（`CaseReleasePanel.tsx:112`、`CaseAbandonPanel.tsx:78`）。「結束申請」是 danger 加 default 外框（`PracticeRequestDetail.tsx:202`）。
20. 按鈕尺寸不一致。屋主確認流程與公開頁用 `size="large"` 加觸控尺寸 class（`OwnerRequestFlow.tsx:440`、`:495`、`:570`、`PrincipalNoticeBlock.tsx:145`、`RequestLinkPage.tsx:144`）。同一個流程在後台殼層的 DetailPage 內渲染時，仍是 large（`OwnerRequestDetail.tsx:71`）。其他頁都是預設尺寸。
21. 表單放在哪裡。申請與代辦申請把 Form 包在 SettingsPage 外層（`RequestNewPage.tsx:199`、`ProxyRequestNewPage.tsx:171`）。成員、執業主體把 Form 放在卡片內（`MembersPanel.tsx:74`、`PracticePanel.tsx:145`）。精靈把 Form 放在 Card 之外，卡片在 Form 之內（`LeaseWizardUi.tsx:374`）。

### 同一個畫面的兩個外框

22. 屋主確認流程 `OwnerRequestFlow` 在兩處渲染。`/request/[code]` 是無殼層的置中單欄（`RequestLinkPage.tsx:141`）。`/requests/[id]` 是 DetailPage 加側欄（`OwnerRequestDetail.tsx:71`）。
23. 同一份謄本與建號元件在三處出現，外框各不同：物件詳情的頁籤（`PropertyDetail.tsx:169`）、登錄申請詳情的 h2 區段（`RegistrationDetail.tsx:110`、`:114`）、屋主申請的 SettingsSection（`OwnerTranscriptStep.tsx:66`）。

### 卡片與版面

24. 卡片巢狀。屋主申請的卡片「謄本」內放 `OwnershipPanel` 的 3 張卡片（`OwnerTranscriptStep.tsx:66`、`OwnershipPanel.tsx:396`、`:410`、`:415`）。`docs/ui/final/data/results.json` 記錄渲染後掃出 11 處巢狀卡片，在建約精靈、案件詳情、設計樣式頁等。
25. 標題層級。卡片標題用 `Card title`（多數頁）。登錄申請詳情與屋主總覽用 h2 `type-section-title`（`RegistrationDetail.tsx:105`、`OwnerOverview.tsx:518`）。合約詳情的簽章紀錄用 h3（`ContractDetail.tsx:738`）。
26. 沒有套用版型模板的頁面。工作台（`Workbench.tsx:96`）、屋主總覽（`OwnerOverview.tsx:604`）、物件列表（`PropertyListTabs.tsx:39`）、承租人端與 demo 頁，各自組合 Flex 與 Card。
27. 精靈有自己的標題與底部列，沒有返回連結與下一步卡片（`WizardFrame.tsx:60`）。詳情頁都有返回連結與下一步卡片。
28. 承租人殼層與 demo 頁用 inline style（`TenantShell.tsx:27`、`DemoOtpList.tsx:22`）。後台與屋主端殼層沒有。

## 七、區塊最多的 5 頁

區塊總數依計數規則，取條件全部成立時的最大值。長度是粗估，1 屏約 800px 內容高度，依元件數量推算，沒有量測。

| 排名 | 頁 | 區塊總數（最大值） | 固定區塊 | 長度估計 |
|---|---|---|---|---|
| 1（並列） | `/contracts/[id]/edit` 第 2 步，委託管理合約 | 13（頁首 1、步驟條 1、Form 1、卡片 9、底部列 1） | 卡片 6 張固定，3 張有條件 | 約 4 屏，每多一個租賃單位多約 0.5 屏 |
| 1（並列） | `/cases/[id]` | 13（頁首 1、卡片 6、Collapse 面板 6） | 頁首 1、卡片 4、面板 2 以上 | 約 3.5 屏，帳務面板預設展開占約 2 屏 |
| 1（並列） | `/requests/[id]` 屋主版（待確認） | 13（頁首 1、提示 2、卡片 9 含 3 張巢狀、步驟條 1） | 頁首 1、卡片 4 | 約 3 屏，每個共有人同意書卡片另加約 1 屏 |
| 4 | `/contracts/[id]` | 12 加提示（頁首 1、卡片 11） | 頁首 1、卡片 8 | 約 4 到 8 屏，逐頁 PDF 預覽占 2 屏以上 |
| 5（並列） | `/properties/[id]` | 10（頁首 1、提示 1、卡片 4、頁籤 1、頁籤內卡片 3） | 頁首、下一步、屬性、案件、頁籤 | 約 2 到 2.5 屏 |
| 5（並列） | `/desk/items/[id]` 證書、任職項目 | 10（頁首 1、提示 1、卡片 8） | 頁首、下一步、屬性、核對結果 | 約 2 到 2.5 屏 |

- 案件詳情的 Collapse 面板內另有內容：帳務設定有 7 個區段，修繕有 3 個抽屜，其餘面板各有表單或表格。面板全部展開時，區塊數會大幅增加。
- 精靈共 4 步，一次只畫一步。表中的 13 是委託管理合約第 2 步的數字。
- 同一個合約詳情依狀態不同，卡片數是 8 到 11。8 是線上簽署的非草稿合約，沒有條件式卡片時的數字。
- 第 7 名以後：`/desk/ownership/[id]`（修正建號項目，9）、租賃類精靈第 4 步（約 9 加提示）、租賃類精靈第 2 步（約 9）、`/owner`（7 加提示，窄螢幕多一組單位卡片）。

## 八、五條簽約流程經過的頁

來源是 `docs/manual/flows/` 的五份文件。四種合約類型是租賃、委託管理、包租、轉租，租賃分自管與代管兩條流程，所以共五條流程。

### 約定

- 「到哪頁」寫按下按鈕之後畫面所在的路由。同頁表示留在原頁，彈窗與換步驟都算同頁。
- 點點簽的簽署畫面是外部頁，不計入頁數。
- 每次換身分都要經過 `/login` 與 `/demo/otp`，不計入頁數。
- 屋主只有屋主身分時，登入後落在 `/owner`。要到後台頁，必須輸入網址或按「成員」按鈕。
- 前置：物件成立。委託管理、自管租賃、包租與轉租都需要成立的物件，步驟見下表。

#### 前置：物件成立（P）

| 步 | 誰 | 在哪一頁 | 按哪個按鈕 | 到哪頁 |
|---|---|---|---|---|
| P1 | 屋主 | `/properties` | 登錄物件（primary） | 同頁，開 Modal |
| P2 | 屋主 | `/properties` Modal | 送出登錄申請 | `/registrations/[id]` |
| P3 | 屋主 | `/registrations/[id]` | 同意並繼續 | 同頁 |
| P4 | 屋主 | `/registrations/[id]` | 送出謄本 | 同頁 |
| P5 | 平台營運者 | `/`（落地） | 側邊選單「審核台」 | `/desk` |
| P6 | 平台營運者 | `/desk` | 列內「核對」 | `/desk/ownership/[id]` |
| P7 | 平台營運者 | `/desk/ownership/[id]` | 送出判定、確認送出判定 | `/desk` |
| P8 | 屋主 | `/notifications` | 查看「物件已成立」 | 同頁 |
| P9 | 屋主 | `/properties` | 查看物件 | `/properties/[id]` |

前置經過 5 個路由：`/properties`、`/registrations/[id]`、`/desk`、`/desk/ownership/[id]`、`/notifications`。加上 P9 的 `/properties/[id]` 是 6 個。

### 流程一：租賃（自管）

主辦是屋主。簽署順序是承租人，再屋主。

| 步 | 誰 | 在哪一頁 | 按哪個按鈕 | 到哪頁 |
|---|---|---|---|---|
| 1 | 屋主 | `/properties/[id]` | 案件卡片「建立租賃案件」 | `/contracts/new?property=…&kind=lease` |
| 2 | 屋主 | `/contracts/new` | 下一步（primary） | `/contracts/[id]/edit` |
| 3 | 屋主 | `/contracts/[id]/edit` 第 1 步 | 下一步 | 同頁（第 2 步） |
| 4 | 屋主 | 同頁第 2 步 | 下一步 | 同頁（第 3 步） |
| 5 | 屋主 | 同頁第 3 步 | 下一步 | 同頁（第 4 步） |
| 6 | 屋主 | 同頁第 4 步 | 記錄交付日，選簽署方式，確認送簽 | `/contracts/[id]` |
| 7 | 屋主 | `/contracts/[id]` | 取得簽署連結 | 同頁，連結轉交承租人 |
| 8 | 承租人 | 外部簽署頁 | 簽署 | 外部 |
| 9 | 屋主 | `/contracts/[id]` | 取得簽署連結 | 外部簽署頁，簽完回 `/contracts/[id]` |
| 10 | 屋主 | `/cases/[id]` | 入住點交面板「建立入住點交」，再送出 | 同頁 |
| 11 | 承租人 | `/tenant` | 按案件 | `/tenant/cases/[id]` |
| 12 | 承租人 | `/tenant/cases/[id]` 點交頁籤 | 確認 | 同頁 |
| 13 | 承租人 | `/tenant/cases/[id]` 修繕頁籤 | 報修 | 同頁 |
| 14 | 屋主 | `/cases/[id]` | 修繕紀錄面板處理（Drawer） | 同頁 |
| 15 | 屋主 | `/cases/[id]` | 案件成員卡片「加入」（選用） | 同頁 |
| 16 | 屋主 | `/cases/[id]` | 退租點交面板「發起退租」，再送出退租點交 | 同頁 |
| 17 | 承租人 | `/tenant/cases/[id]` 點交頁籤 | 確認 | 同頁 |
| 18 | 屋主 | `/cases/[id]` | 系統外結算面板「記錄並結案」 | 同頁 |

- 步驟數：18（不含前置 P 的 9 步）。
- 經過的路由：`/properties/[id]`、`/contracts/new`、`/contracts/[id]/edit`、`/contracts/[id]`、`/cases/[id]`、`/tenant`、`/tenant/cases/[id]`，共 7 個。
- 含前置：加上 `/properties`、`/registrations/[id]`、`/desk`、`/desk/ownership/[id]`、`/notifications`，共 12 個。
- 補充：手冊第 2 步只寫「開啟 `/properties/<物件 ID>`」。程式裡從 `/properties` 列表的列上也能建（`PropertyList.tsx:236`）。兩條路都成立。

### 流程二：租賃（代管）

主辦是業者。出租人是屋主，簽署順序是承租人，再屋主。前提是委託管理已生效（流程三）。

| 步 | 誰 | 在哪一頁 | 按哪個按鈕 | 到哪頁 |
|---|---|---|---|---|
| 1 | 業者 | `/properties/[id]` | 案件卡片「建立租賃案件」 | `/contracts/new?property=…&kind=lease` |
| 2 | 業者 | `/contracts/new` | 下一步 | `/contracts/[id]/edit` |
| 3 到 5 | 業者 | `/contracts/[id]/edit` 第 1 到 3 步 | 下一步（三次） | 同頁 |
| 6 | 業者 | 同頁第 4 步 | 確認送簽 | `/contracts/[id]` |
| 7 | 業者 | `/contracts/[id]` | 取得簽署連結 | 同頁，連結轉交承租人 |
| 8 | 承租人 | 外部簽署頁 | 簽署 | 外部 |
| 9 | 業者 | `/contracts/[id]` | 取得簽署連結 | 同頁，連結轉交屋主 |
| 10 | 屋主 | 外部簽署頁 | 簽署 | 外部 |
| 11 | 業者 | `/cases/[id]` | 入住點交面板「建立入住點交」，再送出 | 同頁 |
| 12 | 承租人 | `/tenant` | 按案件 | `/tenant/cases/[id]` |
| 13 | 承租人 | `/tenant/cases/[id]` 點交頁籤 | 確認 | 同頁 |
| 14 | 承租人 | `/tenant/cases/[id]` 修繕頁籤 | 報修 | 同頁 |
| 15 | 業者 | `/cases/[id]` | 修繕紀錄面板處理，或記錄已轉知屋主 | 同頁 |
| 16 | 業者 | `/cases/[id]` | 退租點交面板「發起退租」，建立並送出退租點交 | 同頁 |
| 17 | 承租人 | `/tenant/cases/[id]` 點交頁籤 | 確認 | 同頁 |
| 18 | 業者 | `/cases/[id]` | 退租點交面板「產出點交證明」，選專任管理人員，送簽 | 同頁 |
| 19 | 承租人、屋主、專任管理人員 | 外部簽署頁（點點簽寄的信） | 簽署 | 外部 |
| 20 | 業者 | `/cases/[id]` | 系統外結算面板「記錄並結案」 | 同頁 |
| 選用 | 屋主 | `/owner` | 按單位列 | `/owner/cases/[id]`（唯讀） |

- 步驟數：20（不含選用的 1 步，也不含前置的委託管理）。
- 經過的路由：`/properties/[id]`、`/contracts/new`、`/contracts/[id]/edit`、`/contracts/[id]`、`/cases/[id]`、`/tenant`、`/tenant/cases/[id]`，共 7 個。選用的屋主查看再加 `/owner`、`/owner/cases/[id]`。
- 含委託管理（流程三）與前置 P：聯集共 18 個路由。流程三含 P 有 14 個，加上本流程獨有的 `/properties/[id]`、`/contracts/new`、`/tenant`、`/tenant/cases/[id]` 共 4 個。
- 點交證明的簽署連結沒有按鈕，簽署人只能靠點點簽寄的信（手冊「目前的限制」）。

### 流程三：委託管理

業者向屋主發申請連結。簽署順序是委託人（屋主）、專任管理人員、受託人（業者）。

| 步 | 誰 | 在哪一頁 | 按哪個按鈕 | 到哪頁 |
|---|---|---|---|---|
| 1 | 業者 | `/requests` | 產生申請連結（primary） | `/requests/new` |
| 2 | 業者 | `/requests/new` | 選種類，產生申請連結 | 同頁（結果畫面） |
| 3 | 業者 | `/requests/new` 結果畫面 | 複製連結 | 同頁，連結轉交屋主 |
| 4 | 屋主 | `/request/[code]`（無殼層） | 登入並繼續 | `/login`（經 `/demo/otp`），登入後回 `/request/[code]` |
| 5 | 屋主 | `/request/[code]` | 同意並確認資料（有代填時） | 同頁 |
| 6 | 屋主 | `/request/[code]` | 上傳謄本（物件未成立時），等平台核對（前置 P 的 P4 到 P7） | 同頁，通知後進 `/requests/[id]` |
| 7 | 屋主 | `/requests/[id]` | 勾租賃單位、同意告知、送出申請 | 同頁（狀態待業者接受） |
| 8 | 業者 | `/requests` | 列內「查看」 | `/requests/[id]` |
| 9 | 業者 | `/requests/[id]` | 接受，選管理人員，接受申請 | 同頁 |
| 10 | 業者 | `/requests/[id]` | 下一步「擬定委託管理合約」 | `/contracts/[id]/edit` |
| 11 | 業者 | `/contracts/[id]/edit` 第 1 到 3 步 | 下一步（三次，委託管理版內容） | 同頁 |
| 12 | 屋主 | `/owner`（落地） | 委託管理列「查看案件」 | `/owner/cases/[id]` |
| 13 | 屋主 | `/owner/cases/[id]` | 卡片「委託人資料」儲存 | 同頁 |
| 14 | 業者 | `/contracts/[id]/edit` 第 4 步 | 記錄交付日，確認送簽 | `/contracts/[id]` |
| 15 | 屋主、專任管理人員、業者 | 外部簽署頁；業者在 `/contracts/[id]` 取得簽署連結 | 簽署 | 外部 |
| 16 | 業者 | `/cases/[id]` | 確認案件狀態是生效中 | 同頁 |
| 選用 | 業者或屋主 | `/cases/[id]` 或 `/owner/cases/[id]` | 終止委託，確認終止 | 同頁 |

- 步驟數：16（不含前置 P）。
- 經過的路由：`/requests`、`/requests/new`、`/request/[code]`、`/requests/[id]`、`/contracts/[id]/edit`、`/owner`、`/owner/cases/[id]`、`/contracts/[id]`、`/cases/[id]`，共 9 個。
- 含前置：加上 `/properties`、`/registrations/[id]`、`/desk`、`/desk/ownership/[id]`、`/notifications`，共 14 個。
- 這條流程不經過 `/contracts/new`。委託管理合約從申請詳情的「擬定委託管理合約」直接進精靈。
- 第 11 步與第 14 步是同一個路由，精靈中間插入屋主填委託人資料（第 12、13 步）。
- 屋主走代辦申請時，委託人資料沒有人能填，合約送不出去（手冊 `management-mandate.md` 的限制）。

### 流程四：住宅包租

申請階段與委託管理相同，種類選「住宅包租申請」。簽署順序是出租人（屋主）、專任管理人員、包租業。

| 步 | 誰 | 在哪一頁 | 按哪個按鈕 | 到哪頁 |
|---|---|---|---|---|
| 1 到 9 | 業者與屋主 | 同流程三的步驟 1 到 9 | 同流程三 | 同流程三，停在 `/requests/[id]`（業者，已接受） |
| 10 | 業者 | `/requests/[id]` 卡片「受託的租賃單位」 | 擬約欄「擬定包租合約」（每個單位各一次） | `/contracts/new?property=…&kind=master_lease&request=…` |
| 11 | 業者 | `/contracts/new` | 下一步 | `/contracts/[id]/edit` |
| 12 | 業者 | `/contracts/[id]/edit` 第 1 到 3 步 | 下一步（三次） | 同頁 |
| 13 | 業者 | 同頁第 4 步 | 記錄交付日，確認送簽 | `/contracts/[id]` |
| 14 | 屋主、專任管理人員、業者 | 外部簽署頁 | 簽署 | 外部 |
| 15 | 屋主 | `/owner` | 單位列 | `/owner/cases/[id]` |
| 16 | 屋主 | `/owner/cases/[id]` 卡片「合約 N」 | 下載已簽合約 | 同頁（下載檔案） |
| 選用 | 屋主 | `/owner/cases/[id]` | 卡片「結束此案件」，確認結束 | 同頁 |

- 步驟數：16 加 1 個選用步驟（步驟 1 到 9 展開後）。
- 經過的路由：`/requests`、`/requests/new`、`/request/[code]`、`/requests/[id]`、`/contracts/new`、`/contracts/[id]/edit`、`/contracts/[id]`、`/owner`、`/owner/cases/[id]`，共 9 個。
- 含前置：加上 `/properties`、`/registrations/[id]`、`/desk`、`/desk/ownership/[id]`、`/notifications`，共 14 個。
- 退租、點交、結算在 `/cases/[id]`，手冊不展開。再加 `/cases/[id]` 是 10 個。

### 流程五：轉租

業者把包租的單位轉租給次承租人。簽署順序是承租人（次承租人）、專任管理人員、包租業。前提是包租案件生效中。

| 步 | 誰 | 在哪一頁 | 按哪個按鈕 | 到哪頁 |
|---|---|---|---|---|
| 1 | 業者 | `/properties` | 列內「查看」 | `/properties/[id]` |
| 2 | 業者 | `/properties/[id]` | 案件卡片「建立轉租案件」（多種案件時先按「建立案件」，再選） | `/contracts/new?property=…&kind=sublease` |
| 3 | 業者 | `/contracts/new` | 下一步 | `/contracts/[id]/edit` |
| 4 | 業者 | `/contracts/[id]/edit` 第 1 到 3 步 | 下一步（三次） | 同頁 |
| 5 | 業者 | 同頁第 4 步 | 記錄交付日，確認送簽 | `/contracts/[id]` |
| 6 | 次承租人、專任管理人員、業者 | 外部簽署頁；業者在 `/contracts/[id]` 取得簽署連結 | 簽署 | 外部 |
| 7 | 業者 | `/cases/[id]` | 確認案件狀態是生效中 | 同頁 |
| 8 | 業者 | `/notifications` | 查看「已通知屋主」 | 同頁 |
| 9 | 業者 | `/cases/[id]` 卡片「通知屋主」 | 補寄通知，確認補寄 | 同頁 |
| 10 | 業者 | `/cases/[id]` 卡片「通知屋主」 | 記錄書面通知，填表按「記錄」 | 同頁（Modal） |

- 步驟數：10（步驟 9 與 10 是二選一或接續）。
- 經過的路由：`/properties`、`/properties/[id]`、`/contracts/new`、`/contracts/[id]/edit`、`/contracts/[id]`、`/cases/[id]`、`/notifications`，共 7 個。
- 前提是流程四（包租）已完成。含流程四與前置 P 的聯集是 16 個路由：流程四含 P 有 14 個，加上本流程獨有的 `/properties/[id]` 與 `/cases/[id]`。

### 五條流程的頁數對照

| 流程 | 步驟數 | 路由數（不含前置） | 路由數（含前置 P） |
|---|---|---|---|
| 租賃（自管） | 18 | 7 | 12 |
| 租賃（代管） | 20 | 7 | 18（含委託管理與前置 P） |
| 委託管理 | 16 | 9 | 14 |
| 住宅包租 | 16 | 9 | 14 |
| 轉租 | 10 | 7 | 16（含包租與前置 P） |

- 最常反覆經過的路由是 `/contracts/[id]/edit`（五條流程都有）與 `/cases/[id]`（四條有）。
- `/contracts/[id]/edit` 在每條流程裡以 4 個步驟連續出現，四步都在同一個路由。

## 九、手冊與程式不符的地方

以程式為準。

1. `navigation.md` 寫「我的證書」給專任管理人員。程式的條件是身分種類為 `practice`，業者組織的任何成員都看得到（`lib/nav/practitioner.ts:9`、`lib/nav.ts:107`）。
2. `navigation.md` 的選單表寫共用項目「誰會看到」是業者組織與屋主身分。程式的條件是目前身分不是平台營運者（`AppShell.tsx:174`），所以承租人身分在後台路徑也看得到。
3. `navigation.md` 寫頂部列左側顯示頁面區域名稱，但沒有記錄它與頁首 h1 的差異。12 個選單項目中，成員管理兩處相同，其餘 11 項的 h1 不同（第三節對照表）。
4. `self-managed-lease.md` 的「建立租賃案件」入口只寫物件詳情。程式另在物件列表的物件列與租賃單位列有同樣入口（`PropertyList.tsx:236`、`:130`）。
5. `management-mandate.md` 第 9 步寫登入後畫面顯示三個步驟。程式裡這個畫面在 `/request/[code]` 本身（無殼層），不是 `/requests/[id]`（`RequestLinkPage.tsx:141`）。兩處是同一個元件。
6. 手冊流程沒有寫 mock 模式的「模擬 webhook」按鈕列。它出現在合約詳情的下一步卡片（`ContractDetail.tsx:514`）。

## 十、沒做到與沒驗證的事

- 沒有看過渲染結果，所有數量與長度是從 JSX 判讀。條件式區塊的實際出現取決於資料與權限。
- 帳務設定、點交、修繕、結算、共有人同意書等面板只讀到區段層級，沒有逐欄計數。
- `components/inspection/`、`components/repairs/`、`components/settlement/`、`components/ownership/RosterEditor.tsx` 的內部表單欄位沒有逐一列出。
- 承租人端只確認路由與元件，沒有讀內部區塊。
- 「長度估計」沒有量測。
- 「四種簽約情境」在任務中列了五份文件，本文件以五條流程回報，並說明對應關係。
