// 上線前試跑用的檢查模組（#686）：node scripts/hooks/skill-flow/trial-run.mjs --check scripts/hooks/skill-flow/error-log-check-s2-09.mjs
// 試跑重放的是別的目錄的舊對話。出錯紀錄一律讀這個 repo 的版本，才能看出「合併之後，已經記過的回顧留言會不會被擋」。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ERROR_LOG, createErrorLogCheck } from './error-log-checks.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));

export default createErrorLogCheck({ readLog: () => fs.readFileSync(path.join(here, '../../..', ERROR_LOG), 'utf8') });
