# Rent PoC — 電子簽約物業管理系統

屋主與業者登入後台管理資產、建立案件與合約並完成簽署；承租人在租屋前台（`/rent`）找房源與詢問。專案已從 PoC 進入產品階段，範圍與現況見 [PRODUCT.md](./PRODUCT.md)。

- 領域詞彙表：[GLOSSARY.md](./GLOSSARY.md)
- 狀態機與資料模型：[docs/domain-model.md](./docs/domain-model.md)
- 架構決策：[docs/adr/](./docs/adr/)
- 點點簽整合筆記（含踩坑與真接檢查清單）：[docs/dottedsign-integration.md](./docs/dottedsign-integration.md)
- 已知簡化清單：[docs/known-simplifications.md](./docs/known-simplifications.md)
- demo 環境部署：[docs/deployment.md](./docs/deployment.md)

## 技術棧

Next.js（App Router）＋ React ＋ shadcn/ui（官方元件）＋ Tailwind ＋ PostgreSQL（組織隔離用 RLS，測試用 PGlite）＋ pdf-lib（合約 PDF 產生）＋ pdf.js（預覽與簽署區域拖放）。還沒刪的舊後台頁仍用 Ant Design（ADR-0121，#1142）。

## 啟動

需 Node.js ≥ 20（建議 26）與 Docker（跑本機 PostgreSQL）。

```bash
npm install
# 本機 PostgreSQL。版本與 CI、Cloud SQL 相同
docker run --name rentpoc-pg -d -p 5432:5432 -e POSTGRES_PASSWORD=pw postgres:18
# 第一次 migration 必須用管理者，它建立 app_owner 與 app_rw 兩個角色
DATABASE_URL=postgres://postgres:pw@localhost:5432/postgres npm run db:migrate
docker exec rentpoc-pg psql -U postgres -c "ALTER ROLE app_rw PASSWORD 'pw'"
# 種子角色 demo_seeder：示範資料有過去的時間，只有這個角色能寫（ADR-0115）
ADMIN_DATABASE_URL=postgres://postgres:pw@localhost:5432/postgres DEMO_SEEDER_PASSWORD=pw node scripts/db/create-demo-seeder.mjs
# 示範資料（27 個帳號、11 個組織與各狀態的案件），能重複執行
DATABASE_URL=postgres://demo_seeder:pw@localhost:5432/postgres npm run db:seed
# 應用程式用 app_rw 連線
echo 'DATABASE_URL=postgres://app_rw:pw@localhost:5432/postgres' >> .env.local
npm run dev
# 打開 http://localhost:3000
```

登入用 email 驗證碼，驗證碼顯示在 http://localhost:3000/demo/otp。示範帳號的 email 與環境變數見 [docs/deployment.md](./docs/deployment.md) 的「示範資料」。

未設定點點簽金鑰時以 **mock 模式**運作：送簽不會真的呼叫點點簽，畫面沒有模擬簽署按鈕；要推進狀態，用 `POST /api/mock/advance`（合約）或 `POST /api/cases/[id]/documents/[documentId]/advance`（附件二、不動產說明書），可完整走過流程。

## 真接點點簽 sandbox

1. 到[點點簽開發者後台](https://developer.dottedsign.com/)建立 Application，取得 client id/secret。
2. `cp .env.example .env.local` 並填入金鑰。
3. Webhook 需要公開 URL：`cloudflared tunnel --url http://localhost:3000`，把 `https://<tunnel>/api/webhooks/dottedsign` 填到 Application 設定。
4. 重啟 dev server；詳細驗證步驟見[整合筆記](./docs/dottedsign-integration.md)的檢查清單。

## Demo 流程

示範資料已含各狀態的案件，登入示範帳號就能看。從頭走一次屋主自租：

1. 屋主登錄不動產並上傳謄本，平台營運者核對通過後物件成立。
2. 屋主建立租賃案件與合約草稿，填欄位並記錄合約全文的交付日。
3. 在合約文件上放簽署區域，審閱期滿後送簽（或改用紙本簽署）。
4. 承租人先簽、屋主後簽，合約生效。
5. 屋主送出入住點交，承租人確認（目前要用合約上的 email 登入；已定改用免登入連結，還沒做）。

各角色的操作步驟見 [操作手冊](./docs/manual/README.md)。

資料在 PostgreSQL。要重置，刪掉容器重建，再重跑 `db:migrate` 與 `db:seed`。文件檔案存在 `data/files/`（已 gitignore）。
