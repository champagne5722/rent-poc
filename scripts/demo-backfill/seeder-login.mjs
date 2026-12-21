// 種子的登入：補資料開始時開門，結束時關門（#1252）。資料庫端是開關種子登入的兩個函式（db/demo-backfill-gate.sql），下面稱「閘門」。
// 密碼只在這個行程的記憶體：不印出、不寫檔、不放進別的步驟的環境變數。
// 直接執行這個檔案等於關門，給 workflow 的收尾步驟用：補資料的行程被強制結束時，它自己來不及關。
import { fileURLToPath } from 'node:url';
import pg from 'pg';

/** @param {string} gateUrl @param {string} sql */
async function callGate(gateUrl, sql) {
  const client = new pg.Client({ connectionString: gateUrl, connectionTimeoutMillis: 30_000 });
  try {
    await client.connect();
    return (await client.query(sql)).rows;
  } finally {
    await client.end().catch(() => {});
  }
}

/**
 * 開放種子登入，回傳連到業務資料庫的連線字串。密碼 3 小時後失效。
 * @param {string} gateUrl 專用身分連到閘門所在資料庫的連線字串
 * @param {string} target 業務資料庫，格式「主機:port/資料庫名稱」
 * @returns {Promise<string>}
 */
export async function openSeederLogin(gateUrl, target) {
  const [{ password }] = await callGate(gateUrl, 'SELECT demo_backfill.open_seeder_login() AS password');
  return `postgres://demo_seeder:${password}@${target}`;
}

/** 收回種子的登入。沒開過門也能呼叫。 @param {string} gateUrl */
export async function closeSeederLogin(gateUrl) {
  await callGate(gateUrl, 'SELECT demo_backfill.close_seeder_login()');
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    if (!process.env.BACKFILL_GATE_URL) throw Object.assign(new Error(), { code: '缺少 BACKFILL_GATE_URL' });
    await closeSeederLogin(process.env.BACKFILL_GATE_URL);
    console.log('種子的登入已收回');
  } catch (error) {
    // Actions 的紀錄是公開的，例外訊息可能含登入名稱，只印錯誤碼
    console.error(`種子的登入收不回（錯誤碼 ${/** @type {{ code?: string }} */ (error)?.code ?? '未知'}）。密碼最晚在開門後 3 小時失效`);
    process.exitCode = 1;
  }
}
