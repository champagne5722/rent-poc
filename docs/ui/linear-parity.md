# 後台對齊 Linear 的規格

> **歷史文件（2026-12-28 標記）：以 Linear 為目標的部分已經失效。** 使用者 2026-12-27 決定不再要求像 Linear，改為「第一次用就知道怎麼操作」（PRODUCT.md 目標 3）。現行的外觀與版型看 `DESIGN.md` 與 `backoffice-ui` skill。以下原文保留。

適用範圍：只適用還沒刪的舊後台頁。現行的外觀是官方元件（ADR-0119），舊後台頁整套刪除（ADR-0121）；新畫面用什麼，以 `docs/agents/ui.md` 的「現行與舊的」為準，不照這份規格做新頁。

使用者的目標（2026-12-17）：後台的操作與 Linear 一致。這份規格把 Linear 的行為寫成量得到的數字與可執行的檢查，不靠看截圖判斷。

資料來源的限制：[Linear 服務條款](https://linear.app/terms) 第 2.2 條禁止反向工程與試圖找出服務的原始碼、非公開 API 或底層演算法。之後只用 Linear 公開的文件、文章、更新紀錄與一般使用時看得到的畫面，不跑腳本讀它的程式或樣式，不拆它的桌面 App。第 1 節的數值是 2026-12-17 一次量測留下的常見數值（留白、圓角、捲動容器的分工），不含 Linear 的程式碼或素材。

每一節寫明 Linear 的做法、我們的對應規則、由哪個檢查判定。

## 1. 捲動結構（已落地）

| 編號 | Linear 的量測值 | 我們的規則 | 判定 |
| -- | -- | -- | -- |
| L1 | `html`、`body` 都是 `overflow: hidden`，文件高度等於視窗高度 | 後台頁面的視窗不捲動 | `frame:document-scrolls` |
| L2 | 工作區是 `<main>`，距視窗四邊 8px，圓角 12px | 桌機寬度（768px 以上）的 `<main>` 上下緣在捲動前後都距視窗 8px | `frame:card-edge-hidden` |
| L3 | 卡片內只有一個寬的捲動容器；左側欄與右側窄欄各自捲動 | 卡片內寬度過半、內容超出的捲動元素只有一個 | `frame:multiple-scroll-regions` |
| L4 | 頁首在捲動容器外；詳情頁右欄 sticky，捲動時不動 | 頁首與動作在捲動區外，捲到底時位置不變（還沒換的 `WorkspaceFrame` 頁含右欄） | `frame:chrome-moved` |
| L5 | 捲動容器 `scrollbar-gutter: stable`、`scrollbar-width: thin` | 主要捲動區 `scrollbar-gutter: stable` | `frame:scrollbar-gutter` |

檢查在 `e2e/helpers/frame.ts`，量 L4 時在捲動區尾端暫時放一塊 2000px 的空白，內容短的頁面也捲得動；捲動區裡靠 sticky 固定的頁首或按鈕列算違規（`frame:sticky-chrome`）；找不到 `<main>` 或捲動區也算違規（`frame:no-main`、`frame:no-scroll-region`）。由可用性渲染檢查 `e2e/flows/usability.e2e.ts` 對每個後台頁執行，基準是 0。實作在 `src/components/AppShell.tsx`（外框）、`src/components/workspace/WorkspaceFrame.tsx`（詳情與建立的共用版型）。

## 2. 版面（#877）

| 編號 | Linear 的量測值 | 我們的值 | 差異的原因 |
| -- | -- | -- | -- |
| P1 | 側欄項目高 28px，字 13px／500 | 高 28px，字 14px | `src/lib/legacy-antd-theme.yaml` 的內文是 14px，中文 13px 筆畫太密 |
| P2 | 詳情標題 24px／600 | 24px／600 | 相同 |
| P3 | 內文欄寬 644px，置中 | 最寬 760px，置中 | 表單與表格比純文字寬 |
| P4 | 頁首一列，左麵包屑、右換一筆 | 一列，高 48px | 相同 |

## 3. 還沒量的部分

下一輪從 Linear 的公開資料與一般使用的畫面整理，補進這份規格，每條附判定的檢查：

- 數值：字級、行高、列高、間距、圓角、邊框、陰影（已量到的：列表列高 44px，其餘見第 2 節）。
- 鍵盤：快捷鍵、焦點移動、Esc 與 Enter 的行為。
- 轉場：側欄收合、面板開關、頁面切換的時間與曲線。
- 列表的分組標題 sticky（高 36px，`top: 0`）。

和既有規則的關係：`PRODUCT.md` 寫「不做鍵盤操作」，`backoffice-ui` 寫「佈局邏輯以 Ant Design 設計準則為準，Linear 只當視覺參考」。使用者 2026-12-17 要求所有操作與 Linear 一致，第二輪動到鍵盤與版面邏輯之前，先修訂這兩處。
