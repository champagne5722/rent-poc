import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// 補示範資料的登入閘門（#1252）的測試共用：PGlite（demo-backfill-gate.test.ts）與真實 PostgreSQL（demo-backfill-gate.pg.test.ts）都用它。
export const GATE_SQL = readFileSync(fileURLToPath(new URL('../../../db/demo-backfill-gate.sql', import.meta.url)), 'utf8');
/** 測試用的 IAM 資料庫使用者名稱。真的名稱含專案識別碼，不寫進 repo。 */
export const GATE_LOGIN = 'rent-poc-backfill@example-project.iam';
export const OPEN_SQL = 'SELECT demo_backfill.open_seeder_login() AS password';
export const CLOSE_SQL = 'SELECT demo_backfill.close_seeder_login()';
