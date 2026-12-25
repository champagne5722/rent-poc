# 操作手冊的圖

操作手冊在 `docs/manual/`，由 GitBook 發佈。手冊的圖用 `diagram-design` skill 畫。手冊文字的寫法看 `docs/agents/manual-writing.md`。這份文件只寫與 skill 預設值不同的專案規則。

基準圖是 `docs/manual/assets/diagrams/system-overview.html`。新圖的標記寫法、字型堆疊與色碼都照基準圖。

## 開始前

1. 用 Skill tool 載入 `diagram-design:diagram-design`。
2. 安裝品牌設定檔。

   ```bash
   mkdir -p ~/.diagram-design/profiles && cp docs/agents/diagram-design/rent-cloud-admin.md ~/.diagram-design/profiles/rent-cloud-admin.md
   ```

品牌設定檔以 repo 的 `docs/agents/diagram-design/rent-cloud-admin.md` 為準。skill 只讀 `~/.diagram-design/profiles/` 裡的副本，所以每次開始前都重新安裝。

repo 根目錄的 `.diagram-design` 指向這個品牌設定檔，所以 skill 會略過品牌樣式的提問。

樣式在 2026-11-30 定案。skill 要求畫之前先向使用者確認圖型與尺寸，這個專案略過這一步。把圖型、節點數與刪掉的內容寫在回報的第一行。

## 專案規則

| 項目 | 規則 | 原因 |
|---|---|---|
| 檔案位置 | 來源是 `docs/manual/assets/diagrams/<slug>.html`，匯出的 `<slug>.svg` 放在同一個目錄 | 來源與匯出檔一起版控 |
| 手冊引用 | 手冊頁面用相對路徑引用 SVG | GitBook 的 root 是 `docs/manual/` |
| 寬度 | `viewBox` 的寬度是 768，高度依內容取 4 的倍數 | GitBook 內文寬約 736。寬度 960 會把 12px 的中文縮到 9px |
| 字型 | 用系統字型，HTML 不放 Google Fonts 的 `<link>` | SVG 以圖片嵌入時，瀏覽器不載入圖片內的網路字型 |
| 固有尺寸 | `<svg>` 寫 `width` 與 `height`，值等於 `viewBox`。CSS 的 `svg` 規則加 `height: auto` | 匯出腳本不補固有尺寸，缺少時圖可能被縮小 |
| 語言 | `<svg>` 寫 `lang="zh-Hant"` | 瀏覽器依這個屬性選繁體中文字形 |
| 中文字級 | 中文一律 12px 以上。箭頭標籤、欄位標題與圖例用 12px、字重 500 | 中文小於 12px 時筆畫會糊 |
| 標籤底色 | 區域外的標籤底色用 `#f7f8f8`，區域內用 `#f3f4f4` | 區域有 2% 的底色，用 `#f7f8f8` 會露出淺色方塊 |
| 補充說明 | 圖內不放註解。圖後最多一句手冊內文，只補圖沒畫的事 | skill 的註解標示規定用斜體襯線字，與產品的字型規則衝突。用文字重講圖，代表圖不夠清楚 |
| 圖的文字版 | 手冊頁不寫「圖的文字版」，也不在圖後逐點重講圖 | 使用者 2026-12-01 的意見：圖說不清楚時要改圖 |
| 替代文字 | 手冊引用圖時，替代文字寫一句，不超過 40 個字，說明圖表達的結果 | 替代文字給看不到圖的讀者。過長的替代文字等於把圖重講一次 |
| 圖的規格 | 寫手先寫圖的規格：泳道、節點、箭頭與交付物。規格放在 PR 說明或票上，不放進手冊頁。畫圖的人照規格畫 | 規格取代原本放在手冊頁裡的文字版，讓畫圖的人有依據，手冊頁保持乾淨 |
| 用詞 | 用 `GLOSSARY.md` 定義欄的詞。業者寫法定稱謂，例如代管業者、包租業者 | 手冊是對外文件 |

## 檢查與匯出

匯出環境（外掛的來源、專用的 python 環境、安裝瀏覽器前的注意事項）寫在環境文件 `docs/agents/environment.md` 的「圖的匯出環境」一節，這裡不重複。環境文件的那一節也指回這一節的檢查與匯出步驟。

這台開發機的 `python3` 是 3.9，沒有 Playwright。skill 的腳本一律用 `python` 執行。

`<skill 目錄>` 是載入 skill 時顯示的 Base directory。

1. 執行自我檢查。

   ```bash
   python <skill 目錄>/scripts/self_check.py --offline docs/manual/assets/diagrams/<slug>.html
   ```

2. 執行幾何檢查。

   ```bash
   python <skill 目錄>/scripts/verify_geometry.py docs/manual/assets/diagrams/<slug>.html
   ```

3. 產生預覽圖到暫存目錄。

   ```bash
   python <skill 目錄>/scripts/export_png.py docs/manual/assets/diagrams/<slug>.html <暫存目錄>/preview.png 1
   ```

4. 讀預覽圖，照 skill 第 10 節的缺陷清單檢查。
5. 蓋住預覽圖以外的所有文字，只看圖。
6. 寫下你讀到的角色、節點與先後。與圖的規格不同時，改圖。
7. 匯出 SVG。

   ```bash
   python <skill 目錄>/scripts/export_svg.py docs/manual/assets/diagrams/<slug>.html --system-fonts
   ```

8. 檢查 SVG 的 XML 格式。

   ```bash
   xmllint --noout docs/manual/assets/diagrams/<slug>.svg
   ```

完成條件：兩支檢查腳本都回報 0 個問題，預覽圖沒有缺陷，而且 `<slug>.svg` 已由腳本重新匯出。另外，只看預覽圖、不看圖外的文字，必須說得出每個角色、每個節點與先後。說不出來時改圖，不補文字。

## 品牌設定檔

品牌設定檔是 `docs/agents/diagram-design/rent-cloud-admin.md`。它的色彩取自舊主題（現在在 `src/lib/legacy-antd-theme.yaml`），字型來源（Font source）是 `system`。

檔案的前半是 skill 的樣式指南原文，所以是英文。專案只改了 Semantic roles 表格、Typography 表格與 Font source。最後一節「品牌來源」列出每個值的來源，以及與主題檔不同的原因。

決定讓手冊的圖改用 `DESIGN.md` 現行的色彩時，照下列順序處理：

1. 修改 `docs/agents/diagram-design/rent-cloud-admin.md` 的 Semantic roles 表格與「品牌來源」一節。
2. 照「開始前」的第 2 步重新安裝品牌設定檔。
3. 更新每一張圖的來源 HTML。
4. 照「檢查與匯出」重新匯出每一張 SVG。
