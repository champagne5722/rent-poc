// 把操作手冊「示範帳號與角色」頁的帳號表，從示範資料的帳號定義重新產生（#1088）。
// 用法：npm run manual:accounts。手冊與示範資料不一致時，src/lib/demo-seed/manual-accounts.test.ts 會失敗，執行這個指令修正。
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { registerTsHooks } from '../ts-hooks.mjs';

registerTsHooks();
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const { withManualAccountsTable } = await import(pathToFileURL(path.join(root, 'src/lib/demo-seed/login-accounts.ts')).href);
const file = path.join(root, 'docs/manual/getting-started/accounts.md');
writeFileSync(file, withManualAccountsTable(readFileSync(file, 'utf8')));
