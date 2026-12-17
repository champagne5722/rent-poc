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
| 第 3 層的風格：去 AI 味 | impeccable detect 的 slop 類 31 條，加上 `front-site-ui` 的 A 組 | 無 |
| 第 3 層的風格：值有沒有離開設計系統 | 後台：`rent/ui-no-hardcoded-style` 與 impeccable 的 `design-system-*`；前台：`front-site-ui` D2 | 無 |
| 字的排版（行長、行高、標題層級） | impeccable detect 的 quality 類 | 無 |
| 設計流程（取得脈絡、規劃、收尾） | impeccable 的 `context`、`shape`、`polish` | 無 |

衝突時：

- 判定以表格第二欄為準。例如 axe 與 impeccable 的對比數字不同時，以 axe 為準（WCAG 的演算法）。
- impeccable `audit` 以 44px 為觸控目標。後台不是觸控為主，以 WCAG 2.5.8 的 24px 為準；前台照 44px。
- impeccable 的 craft-floor 鼓勵有個性的外觀。後台是 Operate 模式，以 `DESIGN.md` 為準，克制優先；第 1 層的條目不因外觀讓步。
- impeccable `critique` 的分數是參考，不是合格標準。合格看 `usability-baseline` 的檢查表。

## 這個專案的落地

- `jsx-a11y` 的規則在 `eslint.config.mjs` 的可用性基準區塊。
- 後台用 antd 時，非同步結果訊息與欄位錯誤的朗讀由 `message`、`notification`、`Form.Item` 內建，自製元件要人工檢查。
- 頁面語言是 `zh-Hant` 或 `zh-TW`。
- 分組間距與視覺焦點照 `backoffice-ui` 的 R9、R10。前台寬 390 的橫向捲動由 `front-site-ui` 的 R1 檢查。
- 不申請無障礙標章：法律沒有明文要求民間平台通過檢測（《身心障礙者權益保障法》第 52 條之 2 只列政府機關與學校網站）。以 WCAG 2.2 AA 為基準。

## 已知缺口

改 `backoffice-ui`、`front-site-ui`、`DESIGN.md` 前，先查下面和第 1 層的缺口與衝突。

對照日期：2026-12-12。對照對象：`backoffice-ui`（源自 Ant Design 設計準則）、`front-site-ui`、`DESIGN.md`。改這三份之前讀這一頁。處理完的條目從這裡刪掉，在處理的 PR 寫明。

### 已經涵蓋（第 2 層是第 1 層的落地）

| 第 1 層 | 第 2 層的落地 |
| -- | -- |
| U8 接近律、共同區域 | 間距分級（卡片之間 `lg` 大於卡片內 `md`）、表面分層、R9 |
| U8 一個視覺焦點；U4 Hick | 每畫面至多一顆 primary（K3、R10）、頁籤 2 到 6 項（K19）、卡片至多 5 張（K31） |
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
| G5 | 沒有對比的規則（後台） | U8-1、U8-2 | 見衝突 C1 |
| G6 | 沒有「狀態不只靠顏色」 | U5-4 | 狀態標籤、圖表 |
| G7 | 沒有拖曳的替代方式 | U7-4 | 簽名框編輯（`SignatureFieldEditor`）：新增欄位用點的，有預設落點；移動與調整大小只能拖曳 |
| G8 | 沒有「不重複輸入」 | U4-1 | 合約精靈。和「改版後台的簽約流程」的方向一致（精靈預填已知資料） |
| G9 | 沒有時限的規則 | U6-4 | 登入驗證碼、送簽期限 |
| G10 | 沒有「動作名稱寫動詞加對象」 | U2-3 | 現況程式碼沒有違規，沒有規則擋新增 |
| G11 | 合約列表有一個篩選欄位沒有標籤（axe `label`） | U2-1 | 合約列表 |
| G12 | 前台頁首的「租屋」連結寬 40px，小於觸控 44px | U7-1 | 前台全部頁面 |

### 衝突

| 編號 | 衝突 | 判定 | 處理 |
| -- | -- | -- | -- |
| C1 | 對比不足，渲染檢查在 10 個後台頁量到 42 處。來源：`ink-subtle` #8a8f98 在白底 3.24:1，經 `colorTextTertiary` 用在次要文字（`Typography` secondary、欄位提示、空狀態說明、選單群組標題、統計標題），佔多數；頁籤選中色 `primary` 在 canvas 上 4.41:1；成功標籤 #1f9e3e 在 #eef6f0 上 3.16:1；下拉選單的 placeholder 是 antd 預設的 #bfbfbf，1.83:1，不在 `DESIGN.md`。另外 `semantic-warning` #e08a2e 在白底 2.68:1，輸入框邊框 `hairline-strong` 1.5:1 | 第 1 層優先（U8-1、U8-2）。值屬於第 3 層，改值不改規則 | 開票改 `DESIGN.md` 的值：次要文字改用 4.5:1 以上的灰，`ink-subtle` 只留給停用；語意色與 placeholder 補足對比。改完把 `e2e/flows/usability-baseline.json` 的 `axe:color-contrast` 降下來 |
| C2 | `backoffice-ui`「危險動作要確認」不分能否復原。Raskin 與 NN/g 建議能復原的動作用復原，確認框用多了使用者會不讀就按 | 第 1 層 U5：不能復原的才確認 | 告知第 2 層的負責人：R14 改成「不能復原的危險動作要確認」。目前後台的危險動作多是刪除與作廢，多數不能復原，所以影響小 |
| C3 | `backoffice-ui`「說明只在三處」與 WCAG 3.3.2（輸入前要有標籤或說明）、Nielsen 10 | 不衝突，需寫清楚：格式與限制屬於「欄位旁的一句提示」 | 告知第 2 層的負責人，在 surfaces-and-details 寫明 |
| C4 | 主要動作的位置：表單的送出在底部靠左，精靈的下一步在底部固定列右端 | 兩者都是 Ant Design 的慣例，不同頁面類型各自一致，符合 U3 | 不改。新的「工作區加資訊區」版型決定位置時，同一個版型內只用一種 |
| C5 | U6 允許「驗證碼填滿自動送出」；`docs/agents/frontend-guidance.md` F7 規定驗證碼用單一輸入框，不得拆成自動跳格的多個框。登入頁現在用 antd `Input.OTP`（多個框） | 兩者不衝突：自動送出可以保留，輸入框必須是一個。F15 管的是選單與勾選，不含驗證碼 | 登入頁改成單一輸入框，列入 #794 |
