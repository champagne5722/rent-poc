// 對 DATABASE_URL 指向的 PostgreSQL 執行 db/migrations（MIL-79）。
// 第一次必須用管理者身分連線（建立角色與 schema），之後由 CI 以 app_owner 連線。
// 資料庫的 NOTICE 與 WARNING 印到標準輸出，格式是 `[檔名] NOTICE: 文字`（MIL-234）。
// 部署紀錄是公開的，所以 migration 的 RAISE NOTICE 只得印筆數與類別（docs/agents/implementing.md）。
// 用法：DATABASE_URL=postgres://... npm run db:migrate
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { fromPgClient } from '../src/lib/pg/executor.ts';
import { migrate } from '../src/lib/pg/migrate.ts';
import { createNoticePrinter } from '../src/lib/pg/migrate-notice.ts';

const url = process.env.DATABASE_URL;
if (!url) {
  console.error('缺少環境變數 DATABASE_URL');
  process.exit(1);
}

const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), '../db/migrations');
const client = new pg.Client({ connectionString: url });
await client.connect();
const notices = createNoticePrinter((line) => console.log(line));
client.on('notice', notices.onNotice);
try {
  const applied = await migrate(fromPgClient(client), { dir, runAs: 'app_owner', onStart: notices.onStart });
  console.log(applied.length === 0 ? '沒有待執行的 migration' : `已執行：\n${applied.join('\n')}`);
} finally {
  await client.end();
}
