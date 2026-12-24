# 畫面的規則

改畫面前讀這份。這份從 `AGENTS.md` 的「畫面」搬來，第 1 層的來源改指共用正本。工具、裝置與基準照 `AGENTS.md` 接點表「畫面：」開頭的列。

畫面分成後台與前台。前台是 `/rent` 底下的租屋網站，其餘都是後台（ADR-0107）。兩者的 skill 與設計來源不同，不得混用。

畫面的規則分三層。第 1 層是可用性基準，前台與後台共用，來源是共用正本的 `usability-baseline` skill，工具、裝置與基準照接點表「畫面：」開頭的列。實作或審查畫面時，先套用它，再套用 `backoffice-ui` 或 `front-site-ui`。第 2 層的版型與第 3 層風格的值必須符合基準。風格的值讓畫面不合格時，改值，基準不放寬。

**試行中，尚未定案：**產品管理平台（知識庫入口）的外觀用後台的設計系統，其他報告頁維持共用的統一介面。依據：使用者 2026-12-21 在決策卡選「改用後台的設計系統」，2026-12-23 決定先不放進共用正本，之後和另一個專案的做法統一。

## 後台

### 現行與舊的

這一節是「新畫面用什麼、舊的怎麼處理」的唯一正本，其他文件引用這裡。依據：ADR-0119 決議 5，ADR-0121，使用者 2026-12-25「舊的框架那些東西清一清，只留需要的就好」（#1513）。

| 東西 | 位置 | 狀態 |
| -- | -- | -- |
| 官方元件、官方外框與官方的值 | `src/components/reui/official/`、`src/components/reui/blocks/`、`theme-official.css` | 現行。新畫面與新元件一律用它，做法見「使用官方元件」 |
| antd 的頁與元件、`DESIGN.md`、`src/components/page/` | 還沒刪的舊後台頁 | 舊的。頁與元件整套刪除，`DESIGN.md` 在最後一批一起處理（ADR-0121）。刪除之前只修錯。不得用它做新頁，不得新增元件，不得把舊頁改寫成官方外觀 |
| 舊的自製基礎元件、Linear 尺寸與 ReUI 預設尺寸 | `src/components/reui/ui/`、`theme-linear.css`、`theme-reui.css` | 舊的，和舊後台頁一起刪除。不得在這裡新增元件 |

- 這份文件裡提到 antd、`DESIGN.md`、`theme-linear.css` 的段落，只適用還沒刪的舊頁。
- 舊頁的清單是頁面登記表 `src/lib/ui-structure/route-registry.mjs` 裡 `status` 是 `pending` 的頁。刪什麼、留什麼、刪除之前必須先做完的事，照 ADR-0121；刪除由 #1142 分批進行，全部刪完後移除 antd、`theme-linear.css`、`theme-reui.css`，並處理 `DESIGN.md`。
- 保留而且仍用 antd 的頁（承租人與簽署人的頁）先換成官方元件的簡單版，功能、API 與連結不變（ADR-0121 決議 3）。登入頁、第一次登入填組織資料、示範站看驗證碼、信件、簡訊的三頁，以及登入後的簡單落點頁 `/home` 已經換好（#1520）：畫面在 `src/components/auth/` 與 `src/components/demo/`，登入後的落點規則在 `src/lib/orgs/onboarding-rules.ts` 的 `landingPath` 與 `landingPathFor`。
- 前端的新頁在使用者提供新的設計系統與範例之前暫停（使用者 2026-12-25）。

實作或修改後台的畫面（頁面、元件、表單、空狀態、PDF 以外的視覺）時，必須先用 Skill tool 載入這兩個專案 skill，並照它們的流程做：

1. `.claude/skills/impeccable`：設計流程與稽核指令。
2. `.claude/skills/backoffice-ui`：頁面類型、區塊分組、容器、主要動作位置、說明文字、選單與標題。

用官方元件做的頁（原型、已經換成官方外觀的頁、保留頁的簡單版）另外載入 `.claude/skills/shadcn`，做法照下面的「使用官方元件」。

每一類問題只有一個來源。不得從別處另找答案，也不得照抄既有頁面。

| 問題 | 唯一來源 |
| -- | -- |
| 回饋、防錯、對比、點擊目標、鍵盤等可用性基準 | `usability-baseline` skill |
| 頁面結構與佈局 | `backoffice-ui` skill |
| 色彩、字級、間距、圓角的值 | `DESIGN.md`（ADR-0009）。用官方元件的頁是 `src/components/reui/theme-official.css`（ADR-0119） |
| antd 元件的 props、semantic 欄位、token 名稱 | `antd` skill |
| HTML、CSS、瀏覽器支援 | `docs/agents/frontend-guidance.md` |

- 既有頁面與 `backoffice-ui` 不一致時，以 skill 為準。
- 來源之間衝突時，可用性基準以 `usability-baseline` 為準，頁面結構以 `backoffice-ui` 為準，外觀以 `DESIGN.md` 為準。
- `ui-ux-pro-max` 只用來選圖表類型。`design-taste-frontend` 只用於行銷網站，後台不用。
- 純後端、資料層、測試的工作不受此限。

## 前台

實作或修改 `/rent` 的畫面時，必須先載入 `.claude/skills/front-site-ui` 與 `.claude/skills/impeccable`，照 `front-site-ui` 的流程做。前台不套用 `backoffice-ui` 與 `DESIGN.md`。

| 問題 | 唯一來源 |
| -- | -- |
| 回饋、防錯、對比、點擊目標、鍵盤等可用性基準 | `usability-baseline` skill |
| 區塊順序、token 的值、租屋資料的寫法、刊登法規限制 | `front-site-ui` skill |
| 設計流程與稽核指令 | `impeccable` skill |
| 配色對比、字型的繁中子集、無障礙清單 | `ui-ux-pro-max` skill，只查資料 |
| HTML、CSS、瀏覽器支援 | `docs/agents/frontend-guidance.md` |

- 前台用 shadcn/ui 加 Tailwind v4，元件在 `src/components/front/ui/`。不用 antd。
- `design-taste-frontend` 只用於行銷官網。前台是找租屋的工具，不用它。
- `src/app/` 的畫面檔由 commit 前檢查歸給 `backoffice-ui`，所以 commit 前台的頁面時也要載入 `backoffice-ui`，只取得紀錄，不照它的規則做。

## 兩者共用

瀏覽器支援的目標是 Baseline Widely available，較新的功能必須有後備。Skill 清單裡有 `modern-web-guidance:modern-web-guidance` 時，實作畫面前先載入它查對應的指南。沒有時讀 `docs/agents/frontend-guidance.md`。PR 的自動審查會對照這份清單。

另外兩個 skill：

- `antd`：寫 antd 程式碼前，查 props、semantic 欄位與 token。改完後用 `antd lint` 掃已棄用的 API。CLI 由主控安裝，agent 不得自行安裝或升級。
- `react-best-practices`：資料改在 server component 載入，client component 只管互動。

### 使用官方元件（shadcn/ui）

要做新的畫面或區塊時，先找官方現成的，再用官方工具安裝。不得手抄官方的程式碼，不得憑記憶調整尺寸。依據：使用者 2026-12-23「我不要再有第二次自己重做然後什麼都不對的狀況」（ADR-0119）。

目前用這個做法的是展示站的「外框」、「資料列表」、原型、已經換成官方外觀的頁，以及保留頁的簡單版（ADR-0121 決議 3）。還沒刪的舊後台頁不換成官方外觀（ADR-0121 決議 2 取代 ADR-0119 決議 10 的逐頁換頁）。現行的外觀是 ADR-0119 決議 5 的官方設定；前端的新頁等使用者提供新的設計系統與範例後才做（ADR-0121 決議 6）。

做新頁分兩段：

1. 原型：放在展示站的 `/settings/design-system/prototypes/`，用版型 `PrototypeTemplate`（`src/components/reui/templates/`）與假資料。必須做出沒有資料、資料很長、載入中、載入失敗。假資料用正式資料的型別（例如 `CaseListRow`），名稱取自系統現有的定義。
2. 串接：使用者確認原型後才做。頁面與元件沿用原型的，把假資料換成正式資料。正式頁和原型的差別照 ADR-0119 決議 8。

哪些頁要先給使用者看原型，照 ADR-0119 決議 6。

#### 原型認可後做正式頁

案件列表、案件詳情、表單（登錄物件、新增案件對話框）三頁原型，使用者 2026-12-24 都認可了（ADR-0119 決議 8）。之後做同類型的頁，只讀下列文件就要做得出一樣的版面，不回頭問使用者：

| 要知道的事 | 在哪裡 |
| -- | -- |
| 版面：列表、詳情、建立的頁首、動作與屬性的位置，窄螢幕的排法 | `backoffice-ui` 的 `references/page-types.md`「官方外觀的版型」 |
| 正式頁和原型的差別、案件詳情的「下一步」寫什麼 | ADR-0119 決議 8 |
| 已經換成官方外觀的頁與保留頁簡單版的色、字、圓角、間距 | ADR-0119 決議 10 的值。同一條決議的「現有頁逐頁換成官方外觀」已由 ADR-0121 取代 |
| 案件列表的欄位、檢視、篩選 | `docs/ui/list-spec.md` 的「案件列表」 |

做原型或正式頁時，照下列範本寫提示，並先寫好驗收清單：

- 列表：`docs/ui/prototype-prompts/list.md`
- 詳情：`docs/ui/prototype-prompts/detail.md`
- 表單：`docs/ui/prototype-prompts/form.md`
- 驗收清單的寫法（案件列表）：`docs/ui/prototype-prompts/case-list-acceptance.md`

待辦：原型套到真實頁時才改的三件事（#1128 留言 8016868309）。原本由換頁的票（#1138 到 #1141）處理；舊後台頁改成整套刪除之後（ADR-0121），這三件事留到前端照新設計系統重做對應的頁時處理，不為了它們去改舊頁：

1. 側欄第一組的標題與麵包屑第一層「首頁」，改用真實的選單。案件列表（#1392）與案件詳情（#1394）已做完，用真實選單與登入身分；表單頁換頁時照同樣的做法，見下一節。
2. 合約文件暫用頁的麵包屑，補上第一層「案件」。案件詳情的合約文件連到真實的合約文件頁，它的麵包屑第一層已是「案件」（#1394）。
3. 詳情的屬性補上委託案件的「到期日」。已做完（#1394）：原型與正式頁用同一份規則（`src/lib/case-detail/mandate-end.ts` 的 `mandateEndFact`）。

#### 正式頁登記使用官方外框

適用範圍：這一節只適用已經換成官方外觀的頁（第一頁是案件列表，#1392；第二頁是案件詳情，#1394）與它們之後的維護。還沒刪的舊後台頁不照這一節逐頁換成官方外觀，整套刪除（ADR-0121 決議 2，見「現行與舊的」）。前端照新設計系統重做時，登記的做法由那時的決定寫回這裡。

已經換成官方外觀的頁是照下列步驟改用官方外框的。這一節是這個做法的唯一正本，其他文件與註解引用這裡。

1. 在 `src/lib/design-system/official-shell.ts` 的 `OFFICIAL_SHELL_PAGES` 加這一頁的網址。只認完全相同的網址，底下的頁不跟著換；要換時各自登記。動態段照路由寫成 `[id]`，只對網址的一段（例如 `/cases/[id]` 對 `/cases/<編號>`，不對 `/cases/<編號>/<下一層>`）。後台外框（`AppShell`）在登記的頁讓出位置，頁面自己畫官方外框。登入後的簡單落點頁 `/home` 與示範站的信件、簡訊兩頁也登記在這裡，但只是讓後台外框讓出位置：它們自己畫置中的官方卡片，沒有側欄，不走第 2、4、5 步（#1520）。
2. 頁面元件用原型的同一個版型（例如 `DashboardListTemplate`），外框傳 `src/components/shell/use-official-sidebar.ts` 的結果：側欄的選單、組織、使用者與麵包屑第一層取自真實的選單（`adminMenuFor`）與登入身分，和後台外框同一個來源。不得用展示站的示範內容（`demoShellView`）。側欄最上面那一格是身分切換：資料與切換動作和後台外框同一份（`shell-data.ts` 的 `useIdentities`），有兩種以上身分時是下拉選單，只有一種時是回首頁的連結。
3. 這一頁的每一種狀況都用同一個頁面元件畫：載入中（`loading.tsx`）、載入失敗、沒有權限、沒有資料。外框讓出位置後，舊的 antd 空狀態與骨架不再有外框，所以不得沿用。
4. 在 `src/lib/ui-structure/route-registry.mjs` 把這一頁的版型改成 `official-list`（詳情是 `official-detail`，#1394；建立頁換的時候，照同樣的方式加版型），主元件改成新的頁面元件。改成 `migrated` 之前，畫面上的字必須先登記進文案檢查（`src/lib/ui-copy/pages.ts` 的渲染設定）；案件列表還沒登記，維持 `pending`。
5. 量測：`e2e/flows/usability.e2e.ts` 的清單與 `e2e/flows/usability-pages.json` 照常登記，這一頁標成 `OFFICIAL`（`official: true`，不標 `BACKOFFICE`）。標成 `OFFICIAL` 的頁由這支量測量官方外框：每個元素的尺寸用 `e2e/helpers/official-parts.ts` 的 `OFFICIAL_SHELL_PARTS`（和展示站同一份目標值），加上視窗不捲動、內容區只有一個主要捲動區、頁首捲動時不動（捲動結構和後台外框同一份量法，`e2e/helpers/frame.ts` 的 `official` 模式；官方外框沒有浮起的卡片、捲軸寬度照官方範例，所以不量那兩項）；違規數寫進 `usability-baseline.json`，基準是 0，CI 的 usability 工作會跑。之後換成官方外觀的頁只要標成 `OFFICIAL` 就會被量。另寫這一頁的流程測試，至少量 1280 與 1440 寬沒有橫向捲動、axe 通過、外框的側欄與麵包屑是真實選單、從這一頁到還沒換的頁再回來都正常（案件列表的範例：`e2e/flows/case-list-official.e2e.ts`；案件詳情：`e2e/flows/case-detail-official.e2e.ts`）。

安裝與使用官方元件的步驟（指令一律用 `npx --no-install shadcn`，版本是根目錄 `package.json` 鎖定的那一版，不用 `shadcn@latest`）：

1. 新增或修改任何畫面前，必須先用 Skill 工具載入 `shadcn`（`.claude/skills/shadcn`），元件的用法照它的規則。實測（2026-12-23）：沒寫這條時 3 次都沒有載入，寫了之後 5 次都有。
2. 先找現成的：整頁或區塊查 https://ui.shadcn.com/blocks ，元件查 https://ui.shadcn.com/docs/components ，或執行 `npx --no-install shadcn search @shadcn -q "<關鍵字>"`。
3. 看用法：`npx --no-install shadcn docs <元件>`。
4. 安裝到專用目錄：先照 `docs/agents/environment.md` 的「開發環境」設定 `npm_config_cache`（沒設時 `npx` 會因為 `~/.npm` 的權限失敗），再執行 `npx --no-install shadcn add <名稱> -c src/components/reui/official`。`-c` 必須寫，沒寫會裝到全站的目錄。不得加 `--overwrite`。裝完後，專用目錄會多出 `node_modules/` 與 `package-lock.json`，`package.json` 也會被改：刪掉前兩個，還原後一個，套件一律寫在根目錄的 `package.json`。
5. 區塊（例如 `sidebar-07`）會裝到 `src/components/reui/blocks/`。只換內容，結構與樣式照原檔。沒有功能的項目拿掉。
6. `src/components/reui/official/ui/` 的檔案不得手改。和官方不同的地方寫在外層（`src/components/reui/blocks/`、`templates/`）或 `theme-official.css`。安裝或升級後，執行 `node scripts/ui/official-components.mjs --update` 更新雜湊，並在 PR 寫出安裝指令。
7. 不得在這個 repo 執行 `shadcn init` 或 `shadcn apply`：它們會改寫全站的顏色與字型，包含前台。要看官方原樣時，在 repo 外的空白專案執行。
   - 指令前的檢查（S2-11，#1365）會擋下在 repo 裡的 `init`、`apply`、`add --overwrite`、`add --all`，以及不是專案固定版本的 shadcn。執行方式只准 `npx --no-install shadcn …` 或 `npx [-y] shadcn@<固定版本> …`；`add <元件>`、`info`、`docs`、`search`、`view`、`--dry-run`、`--diff` 照常可用。規則、判斷表與已知漏掉的寫法在 `scripts/hooks/skill-flow/README.md` 的「擋下會整批蓋掉元件與設定的 shadcn 指令」。
   - 要在 repo 外的空白專案看官方原樣，照抄下面的指令，不需要使用者放行。先建立有框架的空白專案（例如 Next.js；只有 `package.json` 時官方工具可能認不出框架而停止）。資料夾必須已經存在、有 `package.json`，不在這個 repo 與任何工作樹裡面（也不是它們的上層），路徑寫完整的字面路徑（不寫 `~`、變數、`..`）；不加 `--name`、`--monorepo`；標準輸入不接管線或檔案。`<固定版本>` 是根目錄 `package.json` 的 `shadcn` 版本。
     - `npx -y shadcn@<固定版本> init --preset <代碼> -c /完整/路徑/空白專案`
     - `npx -y shadcn@<固定版本> apply <代碼> -c /完整/路徑/空白專案`
   - 實測（2026-12-24，`shadcn@4.24.1`，在 repo 外的副本）：在專用目錄執行 `shadcn apply <代碼> -c src/components/reui/official`，官方工具認不出框架，直接停止，不改任何檔。
   - 替專用目錄補上框架標記後，同一個指令會改寫共用的 `src/lib/utils.ts`，並留下 `node_modules/` 與 `package-lock.json`。換樣式時，23 個元件檔改了 18 個。

- `.claude/skills/shadcn/SKILL.md` 有本機修改（#1364、#1354）：拿掉載入時自動執行的指令與預先放行的 `allowed-tools`，檔內所有指令改成 `npx --no-install shadcn`（鎖定的版本），「已注入的專案資訊」的描述改成自己執行 `info`，並在檔頭寫明 design-system 與 preset 的段落不適用這個 repo。所以它的內容和 `skills-lock.json` 記的來源雜湊不同；升級這個 Skill 時，必須重做這些修改。核可的內容記在 `.claude/skill-approvals.json`，CI 會比對；更新步驟見 `docs/agents/third-party-skills.md`。
- shadcn Skill 的 `design-system.md`、`design-system-page.md` 與 preset 的段落不適用這個 repo：它們會建立新專案、整批安裝並手改已安裝的元件，和上面第 6、7 步衝突。

官方文件：[安裝](https://ui.shadcn.com/docs/installation)、[指令](https://ui.shadcn.com/docs/cli)、[components.json](https://ui.shadcn.com/docs/components-json)、[主題](https://ui.shadcn.com/docs/theming)、[側欄](https://ui.shadcn.com/docs/components/sidebar)、[skill](https://ui.shadcn.com/docs/skills)。

### 換主題的步驟（DESIGN.md 與主題檔）

`DESIGN.md` 的 `colors` 與 `rounded.lg` 由現行主題檔產生（#1132）。數值的正本是主題檔，`DESIGN.md` 裡有 `design-sync` 標記的區塊不手改。`typography` 的字級與行高、`components.Layout.headerHeight` 在主題檔有對應代號，但使用者確認 ReUI 版之前不改 `DESIGN.md` 的值；現行主題下的差異逐項登記在 `src/lib/ui-structure/design-typography.ts` 的 `KNOWN_DESIGN_DIFFS`。其他欄位（`spacing`、`components` 的其餘項、`rounded.sm`、`rounded.md`）主題檔沒有對應代號，維持手寫。

現行主題是 `theme-linear.css`。現有頁換成官方外觀時不走下列步驟：換過的頁取 `theme-official.css` 的值，`theme-linear.css` 與 `DESIGN.md` 只描述還沒換的頁，最後一批換完時一起處理（ADR-0119 決議 10）。使用者確認 ReUI 版之後，才做下列步驟：

1. 在 `src/lib/ui-structure/design-sync.ts` 把 `DESIGN_THEME_FILES` 改成 `DESIGN_THEME_FILES_REUI`（即 linear 加 `theme-reui.css`，後者疊在前者之上）。常數只改這一處，字級與頁首高另有第 3 步。
2. 執行 `npm run design:sync`，重新產生 `DESIGN.md`。
3. 執行 `npm test -- src/lib/ui-structure/design-typography.guard.test.ts`。換成 ReUI 版時不接受任何已知差異，測試會列出每一個要手改的欄位與新值（例如 `typography.caption.fontSize` 與 `components.Layout.headerHeight`）。逐項改 `DESIGN.md`，並把 `KNOWN_DESIGN_DIFFS` 清空。
4. 檢查 `DESIGN.md` 的差異，確認只有預期的值變動；`DESIGN.md` 的文字說明只准出現 `src/lib/ui-structure/design-sync.ts` 的 `PROSE_HEX_ALLOWED` 列的色碼（不是主題的色票），不必另外改。
5. 這些檢查必須通過：`npm test -- src/lib/ui-structure/theme-sync.guard.test.ts`、`src/lib/design-theme.test.ts`、`src/lib/ui-structure/theme-contrast.guard.test.ts`，以及 `npm run typecheck` 與 `npm run lint`。
6. `DESIGN.md` 驅動 antd 頁面，值變動會改變 antd 頁面外觀；交付前要讓使用者看到變動的值。

`DESIGN.md` 與產生結果不一致時，`npm test` 會失敗（G13），訊息寫要執行 `npm run design:sync`。

### 展示站的截圖基準

設計系統展示站（`/settings/design-system`）的每一頁，CI 會拍 1 倍的截圖，和進版控的基準比對（#1132）。使用者 2026-12-21 的要求是展示站只確認畫面正確，所以只比畫面，不看後端。

- 範圍：ReUI 版 17 頁（`e2e/flows/design-system-reui.e2e.ts`）、Linear 版 7 頁（`e2e/flows/design-system-showcase.e2e.ts`）。頁名清單在 `scripts/e2e/visual-baseline-map.mjs` 的 `EXPECTED_BASELINES`。
- 原型頁（`/settings/design-system/prototypes/`）刻意不放截圖基準：原型會依使用者的意見一直改，截圖只給人看（`e2e/flows/design-system-prototypes.e2e.ts` 檔頭的說明，`e2e/screenshots/design-system-prototype-*.png`）。
- 基準位置：`e2e/screenshots/flows/<測試檔名>/<主題>-<頁名>.png`。基準只能取自 CI（Linux 字型），不得在開發機產生。
- 開發機（非 Linux）不比對，印出原因並在測試記錄留下 `baseline-skipped`，這不算比對通過。
- 基準還沒有時，測試必須失敗，訊息寫出哪一頁。候選圖（1 倍）在 CI 產物 `design-system-screenshots`，檔名 `design-system-baseline-<主題>-<頁名>.png`。
- 有差異時，測試失敗，訊息寫出哪一頁。

更新基準的步驟：

1. 取得 CI 的執行編號（run id）。必須是 CI 的執行。
2. 在 CI 產物 `design-system-screenshots` 看過候選圖，確認新的樣子是對的。有差異時，必須先判斷是畫面改壞了還是預期的改動。
3. 執行 `npm run e2e:baseline:update -- <run id>`。腳本用 `gh` 下載產物並放到基準位置。已有基準而且內容會變的頁，腳本拒絕覆蓋並列出是哪幾頁，不寫入任何檔案。
4. 看過列出的頁之後，才加 `--force` 重跑：`npm run e2e:baseline:update -- <run id> --force`。
5. 把變動的基準檔連同原因放進 commit。

### 應用組合的自查表

「應用組合」是用現有四層組成的完整示範頁，在 `/settings/design-system/compositions/` 底下（#1222）。它不是第五層，清單在 `src/lib/design-system/catalog.ts` 的 `COMPOSITIONS`。新增或修改一頁應用組合時，逐項確認下表。「自動檢查」欄的量測在 `e2e/flows/design-system-reui.e2e.ts`，每一項都要有故意寫錯會失敗的自我檢查。

| 要確認的事 | 自動檢查 |
| -- | -- |
| 空、載入中、錯誤、停用四種狀態都有示範。前三種用網址參數 `state=empty`、`state=loading`、`state=error` 切換（`src/lib/design-system/demo-state.ts`，只有展示站的示範頁讀它） | `listStateProblems`、`shellStateProblems`，每個狀態一個測試，含停用的控制項 |
| 超長文字與 200 筆資料不破版，沒有橫向捲動。被截短的字，滑鼠移過或鍵盤聚焦時看得到全文 | `overflowProblems`、`dataTableProblems`、`shellProblems` |
| 1280 與 1440 寬都正常 | `atWidths` 包住上一列的量測 |
| 金額靠右、有千分位、用等寬數字。日期是 YYYY-MM-DD。欄位名稱與內容同一邊對齊 | `dataTableProblems`；資料本身由 `src/lib/design-system/demo-list.test.ts` 檢查 |
| 焦點看得見 | `focusProblems` |
| 只用鍵盤就能操作。按鈕消失或停用後，焦點有去處 | 操作流程的測試（列表示範、勾選多筆） |
| 同一個業務狀態在每一頁都是同一種顏色。名稱與色調取自 `src/lib/status-presentation.ts`，不另寫 | `statusColorProblems` |
| 每頁至多一個主要動作，在頁首右端。例外：資料列表的 ReUI 版照官方 Tasks 放在工具列右端（使用者 2026-12-22「既然找了框架就直接用」，#1222） | `primaryProblems`（傳入主要動作的位置）；結構另由 `ListTable.render.test.ts`、`ShellTemplate.render.test.ts`、`blocks.render.test.ts` 檢查 |
| 文字、字重、按鈕高度、點擊目標、對比 | `commonProblems`（展示站每一頁共用） |
| 用官方設定的頁（根節點帶 `data-official`：「外框」與「資料列表」的 ReUI 版，以及原型頁）和 shadcn/ui 官方原樣一樣，不套展示站其他頁的規則（ADR-0119）。元件的尺寸在官方的元件檔，不得在頁面用 px 蓋掉。改這幾頁時，把截圖和 `e2e/references/shadcn-b27GcrRo/` 的官方原樣並排看過。原型頁沒有截圖基準（見上面「展示站的截圖基準」） | 外框與資料列表：`officialPartProblems`（`e2e/flows/design-system-reui.e2e.ts`，逐一元素和官方頁量到的值比對）。原型頁不跑它：那個函式與對照值寫在 reui 測試檔內，對照值含「標題下的說明」等原型頁沒有的元素，直接套會誤報找不到。原型頁的側欄與頁首是同一個官方外框，由「外框」頁的量測涵蓋；其餘靠 `e2e/flows/design-system-prototypes.e2e.ts`（操作、1280 與 1440 寬的橫向捲動、axe）、部署後驗收（`scripts/ci/demo-acceptance-design-system.mjs` 的頁首高、h1、內文字級、按鈕高、文字色）、合併前的同一支量測（`e2e/flows/design-system-acceptance-measure.e2e.ts`，#1387：由 CI 的 `usability` 工作對本機伺服器跑驗收清單的每一頁與最後一步「切回 Linear 尺寸」，清單、量測與預期值匯入驗收腳本。新增或改名原型頁時，只改驗收腳本的 `PAGES`，這支測試自動跟著量）與 `src/lib/ui-structure/official-theme.guard.test.ts`、`official-components.guard.test.ts` |

列表的勾選框不算可填欄位：G8 規定可填欄位只在篩選列，勾選框只選取列，不寫入資料。它是資料列表的選用變體，產品的列表預設關閉；展示站的 ReUI 版照官方範例一律開啟（`docs/ui/list-spec.md`「刻意不做」）。

### 使用者定的 UI 規則

使用者 2026-12-19 在 #944 的【定案】留言定的規則，後台與前台都適用，正本只在這一節。依據：使用者原話稱這些是「基本的 UI/UX 準則」，沒有限定後台。

1. 畫面不得直接顯示網址。必須提供「取得〈某某〉連結」的動作，按下後把連結複製到剪貼簿，並用回饋寫明是哪一位的連結（例如「已複製某某的簽署連結」）。做法參考同類產品分享、複製連結的慣例，在 PR 寫出依據。
2. 示範站與正式站必須用同一套畫面，不得做示範專用的提示或分支。外部服務回應失敗時，必須照正式環境的錯誤處理給回饋。
   - 暫時例外：示範站登入的驗證碼頁 `/demo/otp`（含 `/demo/mail`、`/demo/sms`、`api/demo/notify`）依 #845 2026-12-19T07:15 的【定案】暫時保留。移除由 #988 處理，#988 完成後刪掉這個例外。
3. 重大與不可逆的操作必須再次確認。
4. 內容未完成時不得送出（例如合約沒寫完不得送簽）。
5. 基本 UI/UX 問題不得問使用者，必須依 `usability-baseline`、`backoffice-ui`、`front-site-ui` 與同類產品的做法自行定案，在 PR 寫出依據。品質必須以資深設計師的標準評估（`impeccable` 的 `critique`）。
