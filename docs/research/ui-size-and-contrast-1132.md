# #1132 後台字級、尺寸與黑白：目標值查證

查證日：2026-12-21。工人：research。範圍：5 組目標值，逐項對一手來源。

判定用詞：符合、不符、來源沒有規定。來源類型：原文（讀到來源原句）、CSS 原始檔（讀到 CSS 規則）、摘要（只讀到抓取工具的摘要，未見原句）、推算（由讀到的值算出）。

## 結論

- 5 組目標值裡，沒有任何一條是「標準規定的下限」。WCAG 2.2 只規定 AA 的 24px 點擊目標與 4.5:1 對比；字級、行高、按鈕高度、字重、純黑純白，標準都沒有規定。
- 最大的不符有 3 處：
  1. 行高 1.6 高於所有一手來源的實際值（shadcn 1.43、Apple 網頁 1.47、WCAG AAA 1.5）。W3C clreq 的區間換算是 1.5 到 2.0，所以 1.6 在中文排版建議範圍內，但不是 shadcn 與 Apple 的做法。
  2. repo 目前 ReUI 的 nova 樣式，按鈕預設高 32px、輸入框 32px，不是目標的 36px。目標的 36／40px 等於 shadcn 官方 new-york-v4 註冊表的 default／lg。
  3. 字重：目標只用 400 與 600 有依據，但 repo 現在大量用 500（Button fontWeight 500、`font-medium`、`--type-title-weight: 500`）。500 在 Windows 的微軟正黑體會落到 400，沒有效果。
- 「純黑字配純白底造成眼睛不適」沒有一手研究或標準支持。能查到的一手研究方向相反：深字淺底（正極性）的視力與校對表現較好。
- Apple 官網淺色頁的做法：頁面底純白 `#fff`，主要文字 `#1d1d1f`（不是純黑），次要底 `#f5f5f7`。repo 現有的 `ink #1b1b1b`、`surface #ffffff`、`canvas #f9f9fa` 已經和 Apple 做法同型，不用改。

## 1. 內文 14px、行高約 1.6、輔助說明最小 13px

| 項目 | 一手來源讀到什麼 | 類型 | 判定 |
| -- | -- | -- | -- |
| shadcn 內文 14px | 表格 `w-full caption-bottom text-sm`；Tailwind `text-sm` = 0.875rem (14px)，行高 calc(1.25 / 0.875) = 1.43（20px） | CSS 與原始碼 | 內文 14px 符合；行高 1.43，不是 1.6 |
| shadcn 輔助說明 | `text-xs` = 12px，行高 calc(1 / 0.75) = 1.33（16px）；ReUI 的 `cn-card-description` 是 `text-sm` | CSS 與原始碼 | 最小 13px 不符：shadcn 的最小是 12px |
| ReUI 預設（repo） | `theme-reui.css` 第 27 到 39 行：12／14／16／20／24px，行高 16／20／24／28／32px；第 74 行輔助說明 `--type-hint-size: var(--text-sm)` 即 14px | CSS 原始檔 | 內文 14px 符合；行高 1.43；輔助說明 14px（比目標 13px 大） |
| 目前後台主題 theme-linear | `theme-linear.css` 第 78、86 行：`--text-sm: 13px`、`--ui-font-size: 13px`，行高 20px（1.54） | CSS 原始檔 | 現況內文是 13px，不是 14px |
| DESIGN.md 現況 | 第 44 到 52 行：body 14px／400／行高 1.5；caption 12px／行高 1.5 | 原始檔 | 行高 1.5 與 WCAG AAA 值相同 |
| WCAG 1.4.12 文字間距 | 原文：「Line height (line spacing) to at least 1.5 times the font size」「Spacing following paragraphs to at least 2 times the font size」「Letter spacing … 0.12 times」「Word spacing … 0.16 times」。這是「使用者把間距調到這些值時內容不得遺失」的容錯測試，不是作者必須採用的行高 | 原文 | 來源沒有規定作者的行高；只要求版面撐得住 1.5 倍 |
| WCAG 1.4.4 | 原文：「text can be resized without assistive technology up to 200 percent without loss of content or functionality」 | 原文 | 來源沒有規定字級；要求放大到 200% 不壞版 |
| WCAG 1.4.8（AAA） | 摘要：「Line spacing (leading) is at least space-and-a-half within paragraphs」 | 摘要（Understanding 頁） | 行高 1.5 只在 AAA 出現，AA 沒有 |
| W3C clreq 行距 | 7.1.1.5 節第 4 項註記：「The line gap for the type area is commonly set to a value between 50% and 100% of the height of the character frame」，另說行距通常不超過字級，超過也不會更好讀。行距是「行與行的空隙」，加上字面框 1 倍，行高約 1.5 到 2.0 倍 | 原文（引句 1 句，其餘為摘要）；行高換算為推算 | 1.6 落在 1.5 到 2.0 之內，符合；clreq 沒有給單一建議值 |
| Apple 網頁 | `main.built.css`：`body{font-size:17px;line-height:1.47059;font-weight:400;...}` | CSS 原始檔 | 行高 1.47 |
| Apple HIG macOS Body | 表格：Body 13pt、行高 16pt（1.23）；Callout 12pt／15pt；預設 13pt、最小 10pt | 原文（JSON） | 原生 App 行高偏緊，不適合當網頁後台的依據 |

差異：
- 行高 1.6 不是任何來源的實際值。建議：內文與表單 1.5（DESIGN.md 現值、Apple 網頁 1.47、WCAG AAA、clreq 區間下緣都對得上）；多行說明文字段落可到 1.6。
- 最小 13px：shadcn 與 DESIGN.md 的最小是 12px。13px 是 theme-linear 的內文字級。中文 12px 的筆畫密度高，目標 13px 沒有一手來源禁止 12px；本檔沒有查到「中文最小字級」的標準，寫「來源沒有規定」。

## 2. 字重只用 400 與 600

### repo 實際載入的字型

| 範圍 | 讀到什麼 | 來源 |
| -- | -- | -- |
| 後台 | `design-system.css` 第 12 行 `font-family: var(--font-family)`；變數值來自 DESIGN.md 第 45 行：`-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, 'Noto Sans', sans-serif, 'Apple Color Emoji', ...`。堆疊內沒有任何 CJK 字型名稱，也沒有載入網頁字型（`src/app` 只有 `rent/layout.tsx` 用 `next/font`） | `/Users/miles_jian/Side-project/GitHub/rent-poc-wt-1132/src/app/design-system.css`、`DESIGN.md` |
| 後台中文 | `src/app/layout.tsx` 第 50 行 `<html lang="zh-Hant-TW">`；中文字由瀏覽器依 lang 做字型後備。實際落到哪一款，本次沒有在 macOS 與 Windows 實機驗證 | repo 檔案；實機：未驗證 |
| 前台 `/rent` | `rent.css` 第 83 行：`-apple-system, BlinkMacSystemFont, 'PingFang TC', 'Noto Sans TC', 'Microsoft JhengHei', sans-serif`；標題用 Huninn（只載入 weight 400） | `src/app/rent/rent.css`、`src/app/rent/layout.tsx` 第 8 行 |
| PDF | 內嵌 `assets/fonts/NotoSansTC-Regular.ttf`（僅 Regular） | `src/lib/pdf.ts` 第 48 行 |

### 各平台中文字型提供的字重

| 字型 | 字重 | 來源 |
| -- | -- | -- |
| PingFang TC（macOS Tahoe 隨附） | 6 款：Ultralight、Thin、Light、Regular、Medium、Semibold；沒有 Bold | 摘要：<https://support.apple.com/en-al/122869>（Fonts included with macOS Tahoe 列出 6 筆 PingFang TC） |
| Microsoft JhengHei | 3 款：Light、Regular、Bold；檔案 `Msjhl.ttc`、`Msjh.ttc`、`Msjhbd.ttc`；另有 UI 版同三款 | 原文：<https://learn.microsoft.com/typography/font-list/microsoft-jhenghei>（Styles & Weights 欄）。數字字重（300／400／700）為依名稱推算，頁面沒寫數字 |
| Noto Sans TC | 未讀到（本次沒查 Google Fonts 頁面；repo 的 PDF 只用 Regular） | 未讀到 |

### CSS 缺字重的對應規則

來源：CSS Fonts 3，5.2 節 Matching font styles，原文（<https://www.w3.org/TR/css-fonts-3/#font-style-matching>）：
- 「If the desired weight is 500, 400 is checked first and then the rule for desired weights less than 400 is used.」
- 「If the desired weight is less than 400, weights below the desired weight are checked in descending order followed by weights above the desired weight in ascending order」
- 「If the desired weight is greater than 500, weights above the desired weight are checked in ascending order followed by weights below the desired weight in descending order」

CSS Fonts 4 只讀到 2.2.2 節摘要（「bold weights map to faces with heavier weights」），第 5 節演算法本文未讀到，上列規則取自 CSS Fonts 3。

套用結果（推算）：

| 要求的字重 | macOS PingFang TC | Windows 微軟正黑體（Light／Regular／Bold） |
| -- | -- | -- |
| 400 | Regular | Regular |
| 500 | Medium（有此款） | Regular（先找 400）：與 400 看起來相同 |
| 600 | Semibold（有此款） | Bold（大於 500 先往上找 700） |
| 700 | 沒有 Bold，往下找 Semibold | Bold |

### 判定

- 只用 400 與 600：有依據。500 在 Windows 沒有效果；600 在兩個平台都有明確字面（Semibold、Bold），只是 Windows 實際是 Bold，比 Mac 粗。
- Apple HIG（Typography 頁，原文 JSON）：「In general, avoid light font weights … prefer Regular, Medium, Semibold, or Bold font weights, and avoid Ultralight, Thin, and Light」。Apple 網頁 CSS：內文 400、標題 `h1` 到 `h6` 為 600。400 與 600 的組合和 Apple 一致。
- 不符：repo 現況用 500（DESIGN.md 第 128 行 Button `fontWeight: 500`；`reui-style-nova.css` 的 `font-medium`；`theme-reui.css` 第 70 行 `--type-title-weight: 500`；`theme-linear.css` 第 88 行 `--ui-font-weight: 500`）。若採 400 與 600，這些要改。
- 附帶：tabular-nums 與字重無關，不在本題。

## 3. 按鈕 36px（最重要 40px）、輸入框同高

| 來源 | 讀到什麼 | 類型 |
| -- | -- | -- |
| shadcn new-york-v4 Button（GitHub main） | default `h-9`（36px）、sm `h-8`（32px）、lg `h-10`（40px）、xs `h-6`（24px）；icon `size-9`、`size-8`、`size-10` | 原始碼：<https://raw.githubusercontent.com/shadcn-ui/ui/main/apps/v4/registry/new-york-v4/ui/button.tsx>（抓取工具列出各 size 的類別） |
| shadcn new-york-v4 Input | `h-9`（36px），`text-base`、`md:text-sm` | 原始碼：同路徑 `input.tsx` |
| shadcn new-york-v4 Select 觸發器 | default `h-9`、sm `h-8` | 原始碼：同路徑 `select.tsx` |
| ReUI nova（repo） | `reui-style-nova.css` 第 177 到 191 行：xs `h-6`、sm `h-7`（28px）、default `h-8`（32px）、lg `h-9`（36px）；第 678 行 `.cn-input` `h-8`（32px）；按鈕與輸入框同為 32px | CSS 原始檔 |
| ReUI 主題（repo） | `theme-reui.css` 第 47 行 `--control-height: 32px`；第 99 到 101 行寬鬆密度：列高 40px、按鈕 32px；緊密：列高 32px、按鈕 28px | CSS 原始檔 |
| theme-linear（repo） | 第 94、96 行：`--row-height: 44px`、`--control-height: 28px` | CSS 原始檔 |
| WCAG 2.5.8（AA） | 原文：「The size of the target for pointer inputs is at least 24 by 24 CSS pixels, except when:」例外：間距、等效控制項、行內、使用者代理控制項、必要呈現 | 原文：<https://www.w3.org/WAI/WCAG22/Understanding/target-size-minimum.html> |
| WCAG 2.5.5（AAA） | 原文：「at least 44 by 44 CSS pixels except when:」，等級 AAA | 原文：<https://www.w3.org/WAI/WCAG22/Understanding/target-size-enhanced.html> |
| Apple HIG Buttons | 原文：「a button needs a hit region of at least 44x44 pt — in visionOS, 60x60 pt」；macOS 段落沒有給按鈕高度數字；visionOS 表：Mini 28、Small 32、Regular 44、Large 52、Extra large 64pt | 原文（JSON） |
| Apple HIG macOS 一般控制項高度 | 未讀到（Buttons 頁 macOS 段沒有數字） | 未讀到 |

判定：
- 36px 預設、40px 最大：符合 shadcn 官方 new-york-v4 的 default 與 lg；輸入框同高 36px 符合。不符 repo 現在的 nova 樣式（32px）與 theme-linear（28px）。
- WCAG：36 與 40px 都過 AA 24px 下限，都不到 AAA 的 44px。AAA 不是這個專案的要求（本檔沒查專案的合規等級；AGENTS.md 接點表寫「點擊目標的下限：滑鼠 24px、觸控 44px」，與 WCAG AA 一致）。
- Apple 的 44pt 以觸控為主，HIG 文字寫「whether they use a fingertip, a pointer, ...」，但後台以滑鼠為主時，來源沒有要求 44。

## 4. 列高 40 到 44px、間距用 4 的倍數

| 項目 | 讀到什麼 | 類型 | 判定 |
| -- | -- | -- | -- |
| shadcn 表格表頭 | `TableHead`：`h-10 px-2`（高 40px） | 原始碼：`new-york-v4/ui/table.tsx` | 表頭 40px 符合 |
| shadcn 表格儲存格 | `TableCell`：`p-2`，沒設高度。內文 `text-sm`，行高 20px，所以資料列高 = 8 + 20 + 8 = 36px（推算，不含邊線 1px） | 原始碼加推算 | 資料列 36px，不到 40 |
| ReUI（repo） | `reui-style-nova.css` 第 1296、1304 行同 shadcn（`h-10`、`p-2`）；`theme-reui.css` 第 46 行 `--row-height: 40px` 與第 99 行寬鬆密度 40px、緊密 32px | CSS 原始檔 | 40px 符合；44px 在 theme-linear（`--row-height: 44px`） |
| Tailwind 間距 | `--spacing: 0.25rem`（4px）；`px-4` 等工具類別走這個命名空間。「乘數」公式本次未在頁面讀到 | 原文：<https://tailwindcss.com/docs/theme> | 基本單位 4px 符合；但 Tailwind 有半級（0.5、1.5、2.5 等）會得到 2、6、10px |
| repo 間距設定 | `reui.css` 第 35 行 `--spacing: 4px` | CSS 原始檔 | 基本單位 4px |
| nova 樣式裡的非 4 倍數 | 例如 `px-2.5`（10px）、`py-0.5`（2px）、`gap-0.5`（2px）、`gap-1.5`（6px）、`py-2.5`（10px），在 `.cn-accordion-trigger`、`.cn-badge`、`.cn-button-size-default` 等 | CSS 原始檔 | 「全部 4 的倍數」不符，ReUI 預設值含 2、6、10px |

差異：列高 40 到 44px 沒有單一來源要求，只有 shadcn 表頭 40px 與 repo 兩套主題（40、44）。若要資料列也 40px，需要在 `TableCell` 加高度或改 padding（`py-2.5` 會得到 10px，仍非 4 的倍數）。

## 5. 黑與白

### Apple HIG（原文，JSON：<https://developer.apple.com/tutorials/data/design/human-interface-guidelines/color.json> 與 `dark-mode.json`）

- Color 頁：沒有提到純黑或純白（抓取工具回報內文未出現）。
- Color 頁原文：「Make sure all your app's colors work well in light, dark, and increased contrast contexts.」「Although using high contrast can help direct people's attention to important content, it can also cause visual discomfort if people's eyes have adjusted to low light or darkness.」（這句談的是眼睛已適應暗處時，不是白底黑字）
- Dark Mode 頁原文：「At a minimum, make sure the contrast ratio between colors is no lower than 4.5:1.」「For custom foreground and background colors, strive for a contrast ratio of 7:1, especially in small text.」「Soften the color of white backgrounds.」（後者的脈絡是「內容圖片帶白底，在深色模式裡要略為調暗」，不是談淺色模式的頁面底。）深色模式用 base 與 elevated 兩組背景，「base colors are dimmer」。
- Color 頁：iOS 背景有 system 與 grouped 兩組，各有 primary、secondary、tertiary；「Primary for the overall view」「Secondary for grouping content」。
- 系統灰（表格圖的替代文字）：systemGray6 淺色 R242 G242 B247，即 `#f2f2f7`；systemGray 淺色 R142 G142 B147。同頁警告：「Avoid hard-coding system color values … actual color values may fluctuate from release to release」。

### UIKit 語意色淺色值

| 語意色 | 一手來源讀到的值 |
| -- | -- |
| label、secondaryLabel | 未讀到。Apple 文件只有文字說明（「The primary color to use for text labels」），沒有數值 |
| systemBackground | 未讀到一手數值。第三方來源（Zenn、gist、論壇回覆）寫淺色為白（255, 255, 255），屬摘要的第三方，不採為正式值 |
| secondarySystemBackground | 未讀到一手數值。第三方寫 `#f2f2f7`；與 HIG 的 systemGray6 淺色值相同（`#f2f2f7`），但 HIG 沒有寫兩者相等 |

### apple.com 與 developer.apple.com 淺色頁面的 CSS

| 用途 | 值 | 來源（CSS 原始檔） |
| -- | -- | -- |
| 頁面底 | `#fff` | `https://www.apple.com/v/accessibility/q/built/styles/main.built.css`：`body{...background-color:#fff;color:#1d1d1f;...}` |
| 主要文字、標題 | `#1d1d1f`；`h1` 到 `h6` 為 `font-weight:600;color:#1d1d1f` | 同上 |
| 內文字級、行高、字重 | 17px、行高 1.47059、400、`letter-spacing:-.022em`；字型 `"SF Pro Text",...,"Helvetica Neue",Helvetica,Arial,sans-serif` | 同上 |
| 次要文字 | `#6e6e73`（`.violator-secondary` 的文字與邊框）；`#86868b`（`.modal-close:hover`） | 同上 |
| 淺色頁頁尾（兩層） | 底 `rgb(245,245,247)`，文字 `rgba(0,0,0,0.56)`，連結 `rgba(0,0,0,0.72)`，目錄標題 `rgba(0,0,0,0.88)`，邊線 `rgba(0,0,0,0.16)` | `https://www.apple.com/ac/globalfooter/8/en_US/styles/ac-globalfooter.built.css` |
| 次要區塊底（卡片、交替區） | `#f5f5f7`（`--bg-light-override`、`.bg-alt`）；卡片 `#fff`；卡片邊線 `#d8d8d8` | `https://developer.apple.com/assets/styles/overview-global.css`（`body[data-color-scheme="light"]`）；`https://developer.apple.com/programs/styles/programs-alt.css`（`.bg-alt`、`.tile-program{background:#fff}`） |
| developer.apple.com 內文色 | 未讀到：兩份 CSS 都沒有 `body` 的文字色規則；連結用 `--bg-fill-invert`（淺色為 `#000`） | 上述兩份 CSS |
| 純黑的用法 | 全域導覽列 `rgba(0,0,0,0.92)`；深色頁底 `--bg-fill: #000`；按鈕文字 `.button-secondary{color:#000}`；深色主題文字用 `#f5f5f7`，不是 `#fff`；深色卡片底 `#1d1d1f` | `ac-globalnav.built.css`、`overview-global.css`、`programs-alt.css`、`main.built.css` |

Apple 的做法歸納：
- 淺色頁面：底純白，主要文字近黑（`#1d1d1f`），沒有用 `#000` 當正文色。
- 次要底 `#f5f5f7`；次要文字 `#6e6e73`；`#86868b` 只用在懸停或影片連結標題。
- 深色頁面：底可以是純黑 `#000`，文字用 `#f5f5f7`（近白），卡片底 `#1d1d1f`。
- 所以 Apple 的規則是「正文不用純黑與純白當文字色」，頁面底與卡片底則可以是純白或純黑。

### 「純黑字配純白底造成眼睛不適」有沒有一手支持

沒有。查到的內容：
- WCAG 2.2：Understanding 1.4.6 頁沒有提到「過高對比」「眩光」或純黑純白，也沒有對比上限（頁面只寫比值範圍 1 到 21，「這是量尺範圍，不是上限」）。1.4.8 的 Understanding 頁同樣沒有提到眩光。
- Apple HIG：沒有針對淺色頁面「純黑字配純白底」的警告（見上）。
- 一手研究方向相反：Piepenbrock、Mayr、Buchner（2013，Ergonomics 56(7)）在視力與校對測試中，深字淺底（正極性）對年輕與年長受試者都較好，建議所有年齡層用正極性。來源：<https://informahealthcare.com/doi/abs/10.1080/00140139.2013.790485>（只讀到搜尋結果摘要，未讀全文）；後續研究 PubMed 36533999 也寫負極性（淺字深底）認知負荷較高（摘要）。這些研究比的是深字淺底與淺字深底的極性，不是純黑與深灰。
- 「純黑 `#000` 比 `#1d1d1f` 之類的深灰更不舒服」：沒查到一手研究。網路上的設計文章（uxmovement 等）有此主張，屬設計建議，未讀內文，不採用。

### 對比值（依 WCAG 相對亮度公式算出，推算，四捨五入到小數 2 位）

| 文字色 | 底色 | 對比 | 備註 |
| -- | -- | -- | -- |
| `#000000` | `#ffffff` | 21.00 | 上限 |
| `#1d1d1f`（Apple 主要文字） | `#ffffff` | 16.83 | |
| `#1d1d1f` | `#f5f5f7` | 15.46 | |
| `#1b1b1b`（repo ink） | `#ffffff` | 17.23 | |
| `#1b1b1b` | `#f9f9fa`（repo canvas） | 16.37 | |
| `#59595b`（repo ink-muted） | `#ffffff` | 6.99 | 差 0.01 到 7:1 |
| `#59595b` | `#f9f9fa` | 6.64 | |
| `#69696c`（repo ink-subtle） | `#ffffff` | 5.47 | 過 4.5:1，不到 7:1 |
| `#69696c` | `#f9f9fa` | 5.20 | |
| `#6e6e73`（Apple 次要文字） | `#ffffff` | 5.07 | |
| `#6e6e73` | `#f5f5f7` | 4.66 | 過 4.5:1，餘裕小 |
| `#86868b`（Apple 懸停灰） | `#ffffff` | 3.62 | 不過 4.5:1，不能當正文 |
| `#ffffff`（底） | `#f5f5f7`（次要底） | 1.09 | 靠邊線與陰影區分，不靠色差 |

## 建議值表

| 項目 | 建議值 | 依據 | 和目標值的差異 |
| -- | -- | -- | -- |
| 內文字級 | 14px | shadcn `text-sm`、ReUI 預設、DESIGN.md | 相同 |
| 內文行高 | 1.5（表格與表單 20px，約 1.43 也可）；多行說明段落 1.6 | WCAG 1.4.8 AAA（1.5）、Apple 網頁 1.47、clreq 區間 1.5 到 2.0（推算）、shadcn 1.43 | 目標 1.6 偏高於 shadcn 與 Apple；建議把 1.6 只用在多行段落 |
| 輔助說明字級 | 12px 是 shadcn 與 DESIGN.md 的值；13px 若要採用需自訂 | shadcn `text-xs`、DESIGN.md caption | 目標 13px 沒有一手來源；中文最小字級標準未查到。待決定：用 13px 或 12px |
| 字重 | 400 與 600；移除 500 | CSS Fonts 3 5.2 節（500 在微軟正黑體落到 400）、PingFang TC 6 款、微軟正黑體 3 款、Apple HIG、apple.com 的 400／600 | 相同；但 repo 現有 500 要改 |
| 預設按鈕高 | 36px | shadcn new-york-v4 default `h-9`；過 WCAG 2.5.8 的 24px | 相同；repo 的 nova 現為 32px，要改 |
| 最重要按鈕高 | 40px | shadcn new-york-v4 lg `h-10` | 相同 |
| 輸入框與下拉選單高 | 36px | shadcn new-york-v4 Input、Select 的 `h-9` | 相同（與按鈕同高） |
| 緊密密度的按鈕 | 28 到 32px | shadcn sm `h-8`（32px）；repo 緊密密度 28px；WCAG 24px 下限 | 目標沒有列；依 WCAG 仍合格 |
| 點擊目標下限 | 24px（AA）；有觸控需求處 44px | WCAG 2.5.8、2.5.5、Apple HIG 44pt | 相同 |
| 表頭高 | 40px | shadcn `h-10` | 相同 |
| 資料列高 | 40px（須加高度設定） | shadcn 預設實算 36px；`theme-reui` `--row-height: 40px` | 目標 40 到 44；44px 只有 theme-linear 有。建議選 40px |
| 間距 | 以 4px 為基本單位，用 4、8、12、16、24、32 | Tailwind `--spacing: 0.25rem`、repo `--spacing: 4px`、DESIGN.md spacing | 「全部 4 的倍數」不成立：nova 樣式含 2、6、10px，需決定是否改寫 |
| 主要文字色 | `#1b1b1b`（現值，對白底 17.23:1） | Apple 用 `#1d1d1f` 不用 `#000`；WCAG、HIG 都沒要求避開純黑 | 目標「黑與白」：文字近黑、底純白，與 Apple 同型，不需變動 |
| 次要文字色 | `#59595b`（對白底 6.99:1） | HIG 建議小字 7:1；Apple `#6e6e73` 為 5.07:1 | 現值已優於 Apple |
| 第三級文字色 | `#69696c`（5.47:1） | 過 4.5:1；不到 HIG 的 7:1 建議 | 只用在非小字 |
| 頁面底、卡片底 | canvas `#f9f9fa`、卡片 `#ffffff` | Apple：底 `#fff`、交替區 `#f5f5f7`、卡片 `#fff` | 與 Apple 同型；`#f9f9fa` 比 Apple 的 `#f5f5f7` 更淺 |
| 邊線 | `#e2e2e2`、強邊線 `#d4d4d6` | repo DESIGN.md；Apple 卡片邊線 `#d8d8d8` | 無差異問題 |

## 所有不符與未讀到

不符：
1. 行高 1.6：沒有一手來源實際採用；來源值為 1.43（shadcn）、1.47（Apple 網頁）、1.5（WCAG AAA）。
2. 輔助說明最小 13px：shadcn 與 DESIGN.md 的最小是 12px。
3. repo nova 預設按鈕與輸入框 32px，目標 36px（只符合 shadcn new-york-v4 官方值）。
4. repo 現用字重 500，在微軟正黑體無效。
5. 資料列高：shadcn 預設實算 36px，不是 40 到 44px。
6. 間距：Tailwind 有半級，nova 樣式含 2、6、10px。
7. 「純黑字配純白底眼睛不適」：沒有一手研究或標準支持。

來源沒有規定：
- WCAG 沒有規定作者的行高、字級、按鈕高度；1.4.12 與 1.4.4 是容錯測試；AA 只有 24px 點擊目標與 4.5:1 對比。
- clreq 沒有給單一建議行高，只給行距占字面框的 50% 到 100%。

未讀到：
- CSS Fonts 4 第 5 節演算法本文（改引 CSS Fonts 3）。
- Noto Sans TC 的字重清單。
- apple.com 首頁、developer.apple.com 首頁的 CSS 檔（抓取工具只回傳轉成文字的頁面，看不到 link 標籤）；改讀 Apple 的單頁 CSS 與全域頁尾、導覽列 CSS，主要文字色與底色來自 `accessibility` 頁的 `main.built.css`，不是首頁。
- developer.apple.com 主要文字色。
- UIKit label、secondaryLabel、systemBackground、secondarySystemBackground 的一手淺色數值（Apple 文件只有文字說明）。
- Apple HIG 的 macOS 控制項高度數字。
- 微軟正黑體與 PingFang TC 在實機瀏覽器上的字型後備實測。
- Piepenbrock 2013 論文全文（只讀到摘要層級）。
- 專案的 WCAG 合規等級與 usability.md 內容（未讀）。

## 來源清單（實際讀過）

- repo：`src/components/reui/reui-style-nova.css`、`theme-reui.css`、`theme-linear.css`、`reui.css`；`src/app/design-system.css`、`layout.tsx`、`rent/rent.css`、`rent/layout.tsx`；`DESIGN.md`；`src/lib/pdf.ts`。
- shadcn：`https://raw.githubusercontent.com/shadcn-ui/ui/main/apps/v4/registry/new-york-v4/ui/{button,input,table,select}.tsx`（抓取工具摘要，非整檔）。
- WCAG：<https://www.w3.org/TR/WCAG22/#text-spacing>、<https://www.w3.org/WAI/WCAG22/Understanding/target-size-minimum.html>、`target-size-enhanced.html`、`contrast-enhanced.html`、`visual-presentation.html`。
- W3C：<https://www.w3.org/TR/clreq/>（7.1.1.5 節）、<https://www.w3.org/TR/css-fonts-3/#font-style-matching>。
- Tailwind：<https://tailwindcss.com/docs/font-size>、<https://tailwindcss.com/docs/theme>。
- Apple：HIG JSON `color.json`、`dark-mode.json`、`buttons.json`、`typography.json`（<https://developer.apple.com/tutorials/data/design/human-interface-guidelines/>）；<https://support.apple.com/en-al/122869>；CSS：`apple.com/v/accessibility/q/built/styles/main.built.css`、`apple.com/ac/globalnav/7/en_US/styles/ac-globalnav.built.css`、`apple.com/ac/globalfooter/8/en_US/styles/ac-globalfooter.built.css`、`developer.apple.com/assets/styles/overview-global.css`、`developer.apple.com/programs/styles/programs-alt.css`。
- Microsoft：<https://learn.microsoft.com/typography/font-list/microsoft-jhenghei>。
- 研究：<https://informahealthcare.com/doi/abs/10.1080/00140139.2013.790485>（搜尋摘要）。
