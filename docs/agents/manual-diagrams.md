# 操作手冊的圖

操作手冊在 `docs/manual/`，由 GitBook 發佈。手冊的圖用 `diagram-design` skill 畫。這份文件只寫與 skill 預設值不同的專案規則。

基準圖是 `docs/manual/assets/diagrams/system-overview.html`。新圖的標記寫法、字型堆疊與色碼都照基準圖。

## 開始前

1. 用 Skill tool 載入 `diagram-design:diagram-design`。
2. 確認品牌設定檔 `~/.diagram-design/profiles/rent-cloud-admin.md` 存在。
3. 如果品牌設定檔不存在，停止工作並回報主控。主控照「品牌設定檔的來源」一節重建。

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
| 補充說明 | 補充說明寫在手冊內文 | skill 的註解標示規定用斜體襯線字，與 `DESIGN.md` 的字型規則衝突 |
| 用詞 | 用 `GLOSSARY.md` 定義欄的詞。業者寫法定稱謂，例如代管業者、包租業者 | 手冊是對外文件 |

## 檢查與匯出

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
5. 匯出 SVG。

   ```bash
   python <skill 目錄>/scripts/export_svg.py docs/manual/assets/diagrams/<slug>.html --system-fonts
   ```

6. 檢查 SVG 的 XML 格式。

   ```bash
   xmllint --noout docs/manual/assets/diagrams/<slug>.svg
   ```

完成條件：兩支檢查腳本都回報 0 個問題，預覽圖沒有缺陷，而且 `<slug>.svg` 已由腳本重新匯出。

## 品牌設定檔的來源

品牌設定檔的色彩取自 `DESIGN.md`。下表的值與 `DESIGN.md` 不同時，原因在最後一欄。

| skill 的角色 | 值 | `DESIGN.md` 的來源 | 調整的原因 |
|---|---|---|---|
| `paper` | `#f7f8f8` | `colors.canvas` | 無 |
| `ink` | `#232529` | `colors.ink` | 無 |
| `muted` | `#5d606b` | `colors.ink-muted` | 無 |
| `rule-solid` | `#d0d3d8` | `colors.hairline-strong` | 無 |
| `ink-strong` | `#ffffff` | `colors.on-primary` | 無 |
| `accent` | `#5c68ce` | `colors.primary` 是 `#5e6ad2` | 原值在 `paper` 上的對比是 4.42:1，文字需要 4.5:1 |
| `soft` | `#6b6f7a` | `colors.ink-subtle` 是 `#8a8f98` | 原值在 `paper` 上的對比是 3.05:1 |
| `link` | `#414ba6` | 由 `colors.primary` 加深 | `DESIGN.md` 只有一個彩色強調，所以沿用同一個色相 |

字型來源（Font source）是 `system`。`title` 與 `node-name` 的字型堆疊見基準圖。

重建品牌設定檔的方法：照 skill 的 `references/profiles.md` 執行 `save`，slug 是 `rent-cloud-admin`，並把上表的值寫進 Semantic roles 表格。

`DESIGN.md` 的色彩改動時，同步更新品牌設定檔、這張表與所有圖的來源 HTML，再重新匯出 SVG。
