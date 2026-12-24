# 規則來源

本 skill 的規則用自己的話改寫。來源只列出處，不複製原文。

## 目錄

- Ant Design 設計準則
- antd design.md
- 專案內文件
- 研究檔
- 本專案的操作化

## Ant Design 設計準則

網址以 `https://ant.design/docs/spec/<頁名>-cn` 組成。

| 規則 | 頁名 |
| --- | --- |
| 複雜度與關聯度、區隔手段（單卡片、多卡片、頁籤） | `detail-page`、`research-form` |
| 詳情頁平鋪、不大量摺疊 | `detail-page` |
| 列表頁順序、新建按鈕在右上、分頁、空狀態 | `data-list`、`research-list` |
| 表單單欄、卡片分組要有標題、設定項分組數量 | `research-form` |
| 標籤位置、提示位置、單選與下拉的選項數 | `data-entry` |
| 工作台與可視化頁的模組數 5 到 9 | `research-workbench`、`visualization-page` |
| 結果頁、異常頁、空狀態、五種狀態 | `research-result`、`research-exception`、`research-empty` |
| 一個按鈕區一顆主按鈕、按鈕位置與順序 | `buttons`、`contrast` |
| 側欄、麵包屑、頁籤、步驟條 | `research-navigation`、`navigation` |
| 間距分級與親密性 | `proximity` |
| 就地確認與撤銷 | `stay`、`direct` |
| 回饋元件的選擇 | `feedback`、`research-message-and-feedback` |
| 文案一致與用詞 | `copywriting` |

## antd design.md

指令：`antd design.md --format markdown`。取用的段落：

- 三層表面模型：頁面背景、容器層、浮層。
- Elevation：先靠邊線與明暗，陰影只給浮起的表面。
- Components：頁籤沒有底色、卡片是主要容器、表頭用獨立的容器色。

## 專案內文件

- `DESIGN.md`：token 的值、spacing 名稱、每畫面至多一顆 primary、表單標籤在上方。
- `GLOSSARY.md`：領域詞。
- `docs/adr/0009-design-md-single-source-driving-antd-theme.md`
- `docs/adr/0090-linear-design-language-on-antd-component-overrides.md`

## 研究檔

在 `dev` 的研究檔直接讀。標了分支的還在分支上，用 `git show` 讀。

| 內容 | 分支與路徑 |
| --- | --- |
| Ant Design 頁面佈局規則（42 頁讀取結果、判斷表、可程式檢查項） | `docs/research/antd-spec-layout-rules.md` |
| 引導式建立的 UX 模式（工作區加資訊區的依據） | `docs/research/guided-creation-ux-2026-12-12.md` |
| 側邊選單分群的參考做法 | `origin/research/sidebar-grouping`：`docs/research/sidebar-grouping-references.md` |
| 後台每一頁的佈局現況盤點 | `origin/research/backoffice-layout-inventory`：`docs/research/backoffice-layout-inventory.md` |

## 本專案的操作化

下列規則在 Ant Design 準則沒有數字，是本專案自己定的。有爭議時以產品判斷為準。

- 關聯度的三個問題與「卡片多於 5 張改頁籤」。
- 表單「多於 18 個欄位才分卡片」。一屏約 9 個欄位，兩屏約 18 個。
- 新增與編輯的容器只有對話框與獨立頁，依據是使用者 2026-12-24 認可的表單原型（ADR-0119 決議 9）。原本依欄位數選 Modal 或抽屜。
- 精靈每步至多 5 張卡片，與詳情頁同一個數字。
- 詳情頁的主要動作在頁首右端（ADR-0119 決議 9，照使用者 2026-12-24 認可的原型；原本放在「下一步」）。
- 一級頁面的頂部列不重複區域名稱。
- 官方外觀的頁沒有右欄（ADR-0119 決議 9）。還沒換的 `WorkspaceFrame` 頁的右欄寬度依據是 Linear 與 Shopify 詳情頁的右側欄寬度。
