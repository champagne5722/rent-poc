# `db/staged/`：等下一次部署才能加的資料庫規則

這裡的 SQL 還不是 migration，部署不會執行。放在這裡的原因只有一種：規則會讓還在服務的舊版程式正常操作失敗或互等，所以必須等新版程式全面上線，在下一次部署才加（`docs/deployment.md`：migration 先於流量切換，新 migration 必須讓舊版本能繼續運作）。

| 檔 | 內容 | 什麼時候搬成 migration | 測試 |
| --- | --- | --- | --- |
| `ledger_guards_phase2.sql` | 帳務防線第二階段（#1721）：分錄寫入前鎖住案件列；期別還有有效配置時不得取消 | #1721 的程式部署到示範站之後 | `src/lib/pg/ledger-guards-phase2.test.ts`、`src/lib/pg/ledger-guards.pg.test.ts` |

搬的步驟：

1. 確認前一階段的程式已經部署，而且沒有舊版的實例還在服務。
2. 把檔原樣搬到 `db/migrations/`，照 `docs/agents/implementing.md` 的編號規則領號。
3. 測試裡「跑完 migration 之後再套暫存檔」的那一步拿掉，並刪掉這裡的檔與表格的那一列。

測試現在就跑：先跑完 `db/migrations/`，再套這裡的檔，所以搬之前規則就有人守著，不會放到過期。
