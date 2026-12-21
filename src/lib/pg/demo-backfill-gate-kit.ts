import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// 測試補示範資料的登入閘門（#1252，開關種子登入的兩個資料庫函式）用的常數。這個檔案沒有測試。
// PGlite 的測試（demo-backfill-gate.test.ts）用全部；真實 PostgreSQL 的測試（demo-backfill-gate.pg.test.ts）只用 GATE_LOGIN，SQL 由安裝腳本執行。
export const GATE_SQL = readFileSync(fileURLToPath(new URL('../../../db/demo-backfill-gate.sql', import.meta.url)), 'utf8');
/** 測試用的 IAM 資料庫使用者名稱。真的名稱含專案 ID，不寫進 repo。 */
export const GATE_LOGIN = 'rent-poc-backfill@example-project.iam';
export const OPEN_SQL = 'SELECT demo_backfill.open_seeder_login() AS password';
export const CLOSE_SQL = 'SELECT demo_backfill.close_seeder_login()';
