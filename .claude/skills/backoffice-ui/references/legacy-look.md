# 舊頁的外觀

只在修還沒刪的舊頁時讀。新畫面照 `DESIGN.md`。這份檔隨舊頁一起刪除（ADR-0121）。

還沒刪的 antd 頁只修錯，修的時候維持它現在的樣子：

- 值取自 `src/lib/legacy-antd-theme.yaml`，寫成 antd token 或 `var(--...)`。這份檔隨舊頁一起刪除（ADR-0121）。
- 內容放在卡片或表格容器裡，不直接放在頁面背景上。卡片不巢狀，不寫 `boxShadow`。
- 頁首用 `PageHeader`，空狀態用 `EmptyState`，操作結果用 `message`，就地確認用 Popconfirm，要填原因用 `Modal.confirm`。長頁的錯誤訊息用 `FocusOnShow` 包住。
- 間距用 spacing 的名稱：卡片之間 `lg`，卡片內的小組 `md`，欄位之間 `sm`，按鈕之間 `xs`。
- 主模型與元件的紀錄在 `docs/ui/backoffice-framework.md` 與 `docs/ui/composite-components.md`。
