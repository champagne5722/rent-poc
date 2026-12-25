# 可用性基準在這個專案的工具與缺口

可用性基準（第 1 層）的規則在共用正本的 `usability-baseline` skill。這份文件只放這個專案的部分：哪個工具判定、和 impeccable 衝突時怎麼辦、目前已知的缺口。接點表「畫面：自動檢查」列指到這裡。

## 檢查的分工

同一件事只由一個機制判定過或不過。其他機制發現同一件事時，只當提示。

| 檢查什麼 | 判定過或不過 | 只當提示 |
| -- | -- | -- |
| 第 1 層的靜態條目（標籤、ARIA、鍵盤事件、alt） | `jsx-a11y`（lint，CI 擋） | impeccable `audit` 的 Accessibility |
| 第 1 層的渲染條目（對比、標籤、名稱、24px 目標、焦點） | `e2e/flows/usability.e2e.ts`（axe，基準比對，CI 擋） | impeccable detect 的 `low-contrast`、`gray-on-color`；`audit` 的 Responsive |
| 第 1 層要人判斷的條目（回饋、防錯、掌控） | `usability-baseline` 的 `references/checklist.md` | impeccable `critique` 的 Nielsen 十項評分 |
| 第 2 層的結構（卡片巢狀、primary 數、頁籤、表單） | `rent/ui-*` 規則與守門測試 | impeccable detect 的 `nested-cards`、`monotonous-spacing` |
| 第 3 層的風格：去 AI 味 | impeccable detect 的 slop 類 31 條（`npm run slop`，和 `scripts/ci/impeccable-slop-baseline.json` 比對，CI 的 `slop` 工作擋，納入 `check`），加上 `front-site-ui` 的 A 組 | impeccable detect 的 quality 類（只報告，不擋） |
| 第 3 層的風格：值有沒有離開設計系統 | 後台：`rent/ui-no-hardcoded-style` 與 impeccable 的 `design-system-*`；前台：`front-site-ui` D2 | 無 |
| 字的排版（行長、行高、標題層級） | impeccable detect 的 quality 類 | 無 |
| 設計流程（取得脈絡、規劃、收尾） | impeccable 的 `context`、`shape`、`polish` | 無 |

衝突時：

- 判定以表格第二欄為準。例如 axe 與 impeccable 的對比數字不同時，以 axe 為準（WCAG 的演算法）。
- impeccable `audit` 以 44px 為觸控目標。後台不是觸控為主，以 WCAG 2.5.8 的 24px 為準；前台照 44px。
- impeccable 的 craft-floor 鼓勵有個性的外觀。後台是 Operate 模式，以 `DESIGN.md` 為準，克制優先；第 1 層的條目不因外觀讓步。
- impeccable `critique` 的分數是參考，不是合格標準。合格看 `usability-baseline` 的檢查表。

## 這個專案的落地

- 新增量測畫面時，除了 `e2e/flows/usability.e2e.ts` 的清單，必須在 `e2e/flows/usability-pages.json` 寫它的 `page.tsx`。CI 靠它只量受影響的畫面（#1239，`docs/deployment.md` 的「依風險分級」）。
- `jsx-a11y` 的規則在 `eslint.config.mjs` 的可用性基準區塊。
- 後台用 antd 時，非同步結果訊息與欄位錯誤的朗讀由 `message`、`notification`、`Form.Item` 內建，自製元件要人工檢查。
- 頁面語言是 `zh-Hant` 或 `zh-TW`。
- CI 的 `usability` 工作會跑的無障礙掃描（`e2e/flows/usability.e2e.ts` 與 `design-system-*.e2e.ts`）必須經 `e2e/helpers/usability.ts` 的 `axeCounts`、`axeViolations`，或先呼叫 `waitForDocumentTitle`：用戶端換頁後標題會晚一點才補上，直接掃描會把過場當成頁面沒有標題（#1433）。等到逾時仍沒有標題時照常掃描並失敗，不放行。刻意重現過場的測試除外。
- 分組間距與視覺焦點照 `backoffice-ui` 的 R9、R10。前台寬 390 的橫向捲動由 `front-site-ui` 的 R1 檢查。
- 不申請無障礙標章：法律沒有明文要求民間平台通過檢測（《身心障礙者權益保障法》第 52 條之 2 只列政府機關與學校網站）。以 WCAG 2.2 AA 為基準。

## 去 AI 味檢查（#800）

| 項目 | 內容 |
| -- | -- |
| 指令 | 檢查：`npm run slop`。把目前的違規寫成新基準：`npm run slop:update`。程式在 `scripts/ci/check-impeccable-slop.mjs`，測試在同資料夾的 `check-impeccable-slop.test.mjs` |
| 掃描範圍 | `src` 全部，約 1.5 秒，所以不只掃改到的檔 |
| 判定 | slop 類 31 條（含 advisory）全部擋。每個檔每條規則的違規數和基準比對：多於基準失敗；少於基準也失敗，要用 `npm run slop:update` 降基準。做法同 `e2e/flows/usability.e2e.ts` |
| 例外 | 只能放基準檔。掃描加 `--no-config` 與 `--no-inline-ignores`，所以程式裡的 `impeccable-disable` 註解與 `.impeccable/config.json` 的忽略清單都不算。更新基準要在 PR 寫明原因 |
| quality 類 | 同一個指令另掃一次（帶專案設定與 `DESIGN.md`），只印報告，不擋 |
| CI | `ci-deploy.yml` 的 `slop` 工作，有後台程式改動的 ready PR 都跑，含只改畫面的 PR。失敗讓 `check` 失敗。只改文件、只改工作習慣環境與 draft 的 PR 略過 |
| 引擎 | `.claude/skills/impeccable/scripts/impeccable`。第一次執行時從 GitHub releases 下載平台執行檔，用 `engine-checksums.txt` 驗證，不需要 npm 套件。本機與 CI 的快取在 `~/.impeccable/bin/<版本>` |
| 檢查壞掉時 | 結束碼 2，不當成沒有違規：引擎沒裝好或下載失敗（引擎結束碼 127）、有目標掃不到（結束碼 1）、JSON 解析失敗、基準檔壞掉，都讓檢查失敗並寫出排查步驟 |

### 靜態掃描看不到的部分（已知限制）

CI 只掃原始碼，不開瀏覽器。2026-12-17 用最小範例逐條驗證 31 條 slop 規則（引擎 0.1.18）：

- 17 條在 HTML、CSS 範例能觸發：`side-tab`、`overused-font`、`gradient-text`、`oversized-h1`、`hero-eyebrow-chip`、`icon-tile-stack`、`gpt-thin-border-wide-shadow`、`bounce-easing`、`codex-grid-background`、`dark-glow`、`cream-palette`、`ai-color-palette`、`pulsing-dot`、`marquee`、`repeating-stripes-gradient`、`theater-slop-phrase`、`marketing-buzzword`。
- 14 條用最小範例沒有觸發：`border-accent-on-rounded`、`flat-type-hierarchy`、`nested-cards`、`monotonous-spacing`、`blinking-cursor`、`radial-halo`、`radial-spotlight-glow`、`shape-assembled-illustration`、`italic-serif-display`、`extreme-negative-tracking`、`kicker-above-heading`、`numbered-section-labels`、`em-dash-overuse`、`aphoristic-cadence`。原因沒有逐一查明：可能需要渲染後的樣式與版面（例如 `nested-cards`、`monotonous-spacing`、`flat-type-hierarchy` 屬 layout 與 type 範圍），也可能是範例不夠完整。這些規則在原始碼裡是否會觸發，沒有保證。
- 寫在 JSX 的 Tailwind 類別（例如 `animate-pulse`、`shadow-[0_0_40px_...]`、`tracking-tighter`、`text-8xl`）只有 `ai-color-palette` 在範例中觸發，其餘沒有。畫面由 React 在執行時組出來的文案與樣式，掃描也看不到。
- 補救：渲染後的檢查用 `impeccable detect --cdp` 或 URL 掃描，目前不在 CI 內。要把渲染後的 slop 規則納入 CI，需要另開票，並接上 `e2e/flows/usability.e2e.ts` 的 dev server。在那之前，這 14 條與 Tailwind 類別靠 `front-site-ui` 的 A 組與人工審查把關。

## 已知缺口

改 `backoffice-ui`、`front-site-ui`、`DESIGN.md` 前，先查下面和第 1 層的缺口與衝突。

對照日期：2026-12-12。對照對象：`backoffice-ui`（源自 Ant Design 設計準則）、`front-site-ui`、`DESIGN.md`。改這三份之前讀這一頁。處理完的條目從這裡刪掉，在處理的 PR 寫明。

### 已經涵蓋（第 2 層是第 1 層的落地）

| 第 1 層 | 第 2 層的落地 |
| -- | -- |
| U8 接近律、共同區域 | 間距分級（分區之間大於分區內，`DESIGN.md` 的「Layout」）、表面、R9 |
| U8 一個視覺焦點；U4 Hick | 每畫面至多一顆 primary（K3、R10）、頁籤 2 到 6 項（K19）、分區至多 5 個（K31） |
| U3 一致 | 選單、標題、返回用同一個詞（K20、K21、R4、R12）；頁面類型固定 |
| U4 極簡 | 不放常駐說明段落（K2、R8） |
| U5 危險動作 | 危險動作排最後並確認（R14） |
| U1、U6 空狀態 | 空狀態寫原因與下一步（R11） |
| U2 標籤在上方 | 表單 `layout="vertical"`（K14）、單欄（K15） |
| U7、U8 前台 | 觸控目標 44px、對比 4.5:1、焦點框、`label`、減少動態（front-site-ui C1 到 C5） |

### 缺口（第 2 層沒有寫，第 1 層補上）

| 編號 | 缺口 | 第 1 層條目 | 影響 |
| -- | -- | -- | -- |
| G1 | 沒有載入、送出中、完成回饋的規則 | U1-1 到 U1-3 | 後台全部頁面 |
| G2 | 沒有欄位錯誤的位置、時機與寫法 | U5-1 | 表單與精靈 |
| G3 | 沒有鍵盤操作與焦點的規則 | U7-2、U8-3 | 後台全部頁面。精靈的固定底部按鈕列可能蓋住焦點（WCAG 2.4.11） |
| G4 | 沒有點擊目標大小的規則 | U7-1 | 表格操作欄用 `size="small"` 的連結按鈕（K27），antd 小按鈕高 24px，剛好等於下限，沒有餘裕 |
| G5 | 沒有對比的規則（後台）。文字對比已由主題的值補足（#793）；邊框與控制項的 3:1 還沒有 | U8-1、U8-2 | 見衝突 C1 |
| G6 | 沒有「狀態不只靠顏色」 | U5-4 | 狀態標籤、圖表 |
| G8 | 沒有「不重複輸入」 | U4-1 | 合約精靈。和「改版後台的簽約流程」的方向一致（精靈預填已知資料） |
| G9 | 沒有時限的規則 | U6-4 | 登入驗證碼、送簽期限 |
| G10 | 沒有「動作名稱寫動詞加對象」 | U2-3 | 現況程式碼沒有違規，沒有規則擋新增 |

### 衝突

| 編號 | 衝突 | 判定 | 處理 |
| -- | -- | -- | -- |
| C1 | 輸入框邊框 `hairline-strong` #d6d3d1 與白底只有 1.5:1，WCAG 1.4.11 要求辨認元件的邊框至少 3:1（視底色差與焦點框而定）。文字對比與語意色已在 #793 補足 | 第 1 層優先（U8-1）。值屬於第 3 層，改值不改規則 | 還沒改：改 `hairline-strong` 會讓所有輸入框與按鈕的外框明顯變深，需要產品決定外觀。決定後改 `src/lib/legacy-antd-theme.yaml` 的值 |
| C2 | `backoffice-ui`「危險動作要確認」不分能否復原。Raskin 與 NN/g 建議能復原的動作用復原，確認框用多了使用者會不讀就按 | 第 1 層 U5：不能復原的才確認 | 告知第 2 層的負責人：R14 改成「不能復原的危險動作要確認」。目前後台的危險動作多是刪除與作廢，多數不能復原，所以影響小 |
| C3 | `backoffice-ui`「說明只在三處」與 WCAG 3.3.2（輸入前要有標籤或說明）、Nielsen 10 | 不衝突，需寫清楚：格式與限制屬於「欄位旁的一句提示」 | 告知第 2 層的負責人，在 surfaces-and-details 寫明 |
| C4 | 主要動作的位置：表單的送出在底部靠左，精靈的下一步在底部固定列右端，詳情在頁首右端（ADR-0119 決議 9）| 表單與精靈是 Ant Design 的慣例，詳情照使用者認可的原型；對話框照官方範例，取消在左、送出在右。不同頁面類型各自一致，符合 U3 | 不改。官方外觀的版型照 `backoffice-ui` 的 `references/page-types.md`「官方外觀的版型」 |
