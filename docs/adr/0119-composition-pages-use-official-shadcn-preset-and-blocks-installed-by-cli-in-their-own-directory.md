---
status: accepted
---

# 應用組合兩頁用官方設定 b27GcrRo 與官方的 sidebar-07，元件由官方工具裝進專用目錄

設計系統展示站的「外框」與「資料列表」（ReUI 版，#1222）原本照官方範例圖手抄元件尺寸，和官方不一樣。使用者 2026-12-23 看過畫面後說「看起來後台和你的範例不一樣」。同一天使用者定了四件事：

- 「都先用預設的就好 --preset b27GcrRo」
- 「然後後台的佈局你應該也不用自己對照 npx shadcn@latest add sidebar-07」
- 「我給你文件 https://ui.shadcn.com/docs/installation 理解用法好，我不要再有第二次自己重做然後什麼都不對的狀況」
- 使用者先前已定的 2026-12-22「既然選了框架就直接用」維持有效。

## 決議內容

1. **兩頁的樣式用官方設定 b27GcrRo 的預設值**：Rhea 樣式、中性色（主色是黑色）、Inter 字型、圓角 0.625rem。外框用官方的 `sidebar-07`，只換選單、公司名稱、使用者與內容，沒有功能的項目拿掉。列表的內容照官方的 Tasks 範例。
2. **元件由官方工具安裝，不手抄、不手改。** 裝在專用目錄 `src/components/reui/official/`，它有自己的 `components.json`，不影響共用的基礎元件（`src/components/reui/ui/`）與其他頁。用法寫在 `docs/agents/ui.md` 的「使用官方元件」。
3. **顏色與字型的值抄進 `src/components/reui/theme-official.css`，只在用官方外框的頁生效。** 官方工具套用設定時一定寫進全站的樣式檔，沒有只套用部分頁面的方法。抄得對不對由測試比對官方工具產生的樣式檔。
4. **和官方不同的值只有兩個顏色**：次要文字從 0.556 加深到 0.53，紅字從 0.577 加深到 0.52。官方的值在選取列與淺紅底上的對比低於 4.5:1，不符合可用性基準，基準不放寬。
5. **外觀定案。** 使用者 2026-12-23 看過兩頁和官方原樣的並排圖後說：「可以可以，就這樣吧。你只要確定後面可以快速地組出來就好」（語音，轉成繁體）。之後做新頁不再重問外觀。
6. **新頁先做原型，使用者確認後才串接。** 使用者 2026-12-23：「你要做畫面先做 prototype 給我，我看好沒問題你再串接」。原型放在展示站的 `/settings/design-system/prototypes/`，固定標示「原型，假資料」，用同一組官方元件。ADR-0118 的強調色（靛藍）、`DESIGN.md` 與現有的後台頁面在串接之前不變。
7. **去 AI 味檢查的例外**：Inter 在 `overused-font` 規則的清單裡。依據決議 1 的使用者原話，基準檔登記 `theme-official.css` 一個檔的這一條，其他檔案照樣擋。

## 自動檢查

| 要守住的事 | 檢查 |
| -- | -- |
| 官方元件檔沒有被手改 | `src/lib/ui-structure/official-components.guard.test.ts` 比對安裝時記下的雜湊 |
| 外框的結構與樣式來自官方的 `sidebar-07` | 同一個測試：樣式類別逐檔比對官方原始碼，多的與少的都要登記 |
| 顏色、圓角、字型等於官方設定 | `src/lib/ui-structure/official-theme.guard.test.ts` 比對官方工具產生的樣式檔 |
| 畫面上的尺寸等於官方原樣 | `e2e/flows/design-system-reui.e2e.ts` 的 `officialPartProblems`。數值取自對照專案，官方原樣的截圖在 `e2e/references/shadcn-b27GcrRo/` |
| 原型用原型的版型，有「假資料」標示 | `src/lib/ui-structure/route-registry.guard.test.ts` 的 `prototype`、`e2e/flows/design-system-prototypes.e2e.ts` |

## Considered Options

- **在全站套用官方設定：** 不做。它會改掉全站的顏色與字型，包含前台。
- **把共用的基礎元件換成官方版：** 不做。46 個基礎元件用在實際的後台頁面，換掉會改變還沒確認的畫面。
- **繼續手抄尺寸：** 否決，使用者明確要求不要再自己重做。
