// 印出前台匿名使用紀錄的每週數字（#824）。用法與判讀規則在 docs/front-usage.md。
// DATABASE_URL 的身分必須是資料表的擁有者（app_owner，和 npm run db:migrate 相同）。app_rw 讀不到紀錄。
import pg from 'pg';
import { registerTsHooks } from './ts-hooks.mjs';

if (!process.env.DATABASE_URL) {
  console.error('缺少環境變數 DATABASE_URL');
  process.exit(1);
}
registerTsHooks();
const { formatWeeklyUsage, weeklyUsage } = await import('../src/lib/front-usage/report.ts');
const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
try {
  await client.connect();
  console.log(formatWeeklyUsage(await weeklyUsage((sql) => client.query(sql))));
} catch (error) {
  console.error('讀取失敗：', error instanceof Error ? error.message : error);
  process.exitCode = 1;
} finally {
  await client.end().catch(() => undefined);
}
