import type { ControlTx } from '../pg/with-tx';
import { newUlid } from '../pg/ulid';
import { AUTH_CONFIG, type AuthConfig } from './config';
import { generateOtpCode, hashOtp, otpMatches } from './crypto';
import { decideOtpGuess, decideOtpIssue } from './otp-rules';

// 驗證碼的資料庫操作（control.login_otps、control.login_otp_failures）。規則在 otp-rules.ts，這裡只負責讀寫。
// 都在 control 脈絡的交易內呼叫。寄信是外部呼叫，不在這裡做（ADR-0012 決議 10）。
//
// source 是請求來源的雜湊（client-source.ts 的 clientSource）。

// 用過、作廢的列與猜錯的紀錄保留一天，供次數判斷與事後追查，之後順手清除。必須不短於累計期間
const PURGE_AFTER_MS = 24 * 60 * 60 * 1000;

/** 同一個 email、同一個來源的請求排隊，次數才不會被同時送出的請求繞過。順序固定先 email 後來源，不會互等。 */
async function serialize(tx: ControlTx, email: string, source: string): Promise<void> {
  await tx.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`login_otp:${email}`]);
  await tx.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`login_otp_source:${source}`]);
}

export type IssueOtpResult =
  | { status: 'rate_limited'; retryAfterSec: number }
  | { status: 'issued'; otpId: string; code: string };

/**
 * 寄出新的一組。間隔看同一個 email 加同一個來源，同一個來源另有累計上限。
 * 新的一組不作廢舊的：別人替同一個 email 要碼，本人手上那一組仍然有效。同時有效的組數超過上限時，最舊的作廢。
 */
export async function issueOtp(
  tx: ControlTx,
  input: { email: string; source: string; now: Date; secret: string },
  config: AuthConfig = AUTH_CONFIG,
): Promise<IssueOtpResult> {
  const { email, source, now, secret } = input;
  await serialize(tx, email, source);

  const last = await tx.query<{ created_at: Date | string }>(
    'SELECT created_at FROM control.login_otps WHERE email = $1 AND source = $2 ORDER BY created_at DESC LIMIT 1',
    [email, source],
  );
  const fromSource = await tx.query<{ created_at: Date | string }>(
    'SELECT created_at FROM control.login_otps WHERE source = $1 AND created_at > $2 ORDER BY created_at',
    [source, new Date(now.getTime() - config.otpWindowMs).toISOString()],
  );
  const decision = decideOtpIssue(
    {
      lastIssuedToAccountFromSource: last.rows[0] ? new Date(last.rows[0].created_at) : null,
      issuedFromSource: fromSource.rows.map((r) => new Date(r.created_at)),
    },
    now,
    config,
  );
  if (!decision.allowed) return { status: 'rate_limited', retryAfterSec: decision.retryAfterSec };

  const purgeBefore = new Date(now.getTime() - PURGE_AFTER_MS).toISOString();
  await tx.query('DELETE FROM control.login_otps WHERE created_at < $1', [purgeBefore]);
  await tx.query('DELETE FROM control.login_otp_failures WHERE created_at < $1', [purgeBefore]);

  const otpId = newUlid();
  const code = generateOtpCode(config.otpLength);
  await tx.query(
    `INSERT INTO control.login_otps (id, email, code_hash, attempts, created_at, expires_at, source)
     VALUES ($1, $2, $3, 0, $4, $5, $6)`,
    [otpId, email, hashOtp(secret, otpId, code), now.toISOString(), new Date(now.getTime() + config.otpTtlMs).toISOString(), source],
  );
  // 同時有效的組數上限：留最新的幾組，其餘作廢
  await tx.query(
    `UPDATE control.login_otps SET consumed_at = $2
      WHERE email = $1 AND consumed_at IS NULL AND expires_at > $2
        AND id NOT IN (SELECT id FROM control.login_otps
                        WHERE email = $1 AND consumed_at IS NULL AND expires_at > $2
                        ORDER BY created_at DESC, id DESC LIMIT $3)`,
    [email, now.toISOString(), config.otpMaxActiveCodes],
  );
  return { status: 'issued', otpId, code };
}

/** 寄信失敗時撤回剛產生的驗證碼，使用者不必白等一分鐘。 */
export async function discardOtp(tx: ControlTx, otpId: string): Promise<void> {
  await tx.query('DELETE FROM control.login_otps WHERE id = $1', [otpId]);
}

interface OtpRow {
  id: string;
  code_hash: string;
}

export type CheckOtpResult = { ok: true } | { ok: false; reason: 'none' | 'mismatch' | 'account_source_limit' | 'account_limit' | 'source_limit' };

/**
 * 驗證一次輸入。這個 email 每一組還有效的驗證碼都比對。猜錯的紀錄與用過的標記都在這個交易內寫回，
 * 所以呼叫端即使回應失敗也必須提交交易，不得丟例外回滾。
 *
 * - 累計上限滿了就不比對，輸入正確也拒絕（otp-rules 的 decideOtpGuess）。
 * - 沒有任何有效的驗證碼時不記一次猜錯：沒有東西可猜，記了只會讓別人替本人把次數用完。
 * - 通過後，這個 email 其餘有效的驗證碼一起作廢，並清掉這個來源對這個 email 的猜錯紀錄。
 */
export async function checkOtp(
  tx: ControlTx,
  input: { email: string; code: string; source: string; now: Date; secret: string },
  config: AuthConfig = AUTH_CONFIG,
): Promise<CheckOtpResult> {
  const { email, code, source, now, secret } = input;
  await serialize(tx, email, source);

  const since = new Date(now.getTime() - config.otpWindowMs).toISOString();
  const counted = await tx.query<{ account_and_source: string; account: string; source: string }>(
    `SELECT count(*) FILTER (WHERE email = $1 AND source = $2) AS account_and_source,
            count(*) FILTER (WHERE email = $1) AS account,
            count(*) FILTER (WHERE source = $2) AS source
       FROM control.login_otp_failures WHERE created_at > $3 AND (email = $1 OR source = $2)`,
    [email, source, since],
  );
  const guess = decideOtpGuess(
    { accountAndSource: Number(counted.rows[0].account_and_source), account: Number(counted.rows[0].account), source: Number(counted.rows[0].source) },
    config,
  );
  if (!guess.allowed) return { ok: false, reason: guess.reason };

  const { rows } = await tx.query<OtpRow>(
    `SELECT id, code_hash FROM control.login_otps
      WHERE email = $1 AND consumed_at IS NULL AND expires_at > $2 ORDER BY created_at DESC, id DESC FOR UPDATE`,
    [email, now.toISOString()],
  );
  if (rows.length === 0) return { ok: false, reason: 'none' };

  // 每一組都比對，不因為先對到就提早結束
  let matched = false;
  for (const row of rows) matched = otpMatches(row.code_hash, secret, row.id, code) || matched;
  if (!matched) {
    await tx.query('INSERT INTO control.login_otp_failures (id, email, source, created_at) VALUES ($1, $2, $3, $4)', [newUlid(), email, source, now.toISOString()]);
    return { ok: false, reason: 'mismatch' };
  }
  await tx.query('UPDATE control.login_otps SET consumed_at = $2 WHERE email = $1 AND consumed_at IS NULL', [email, now.toISOString()]);
  await tx.query('DELETE FROM control.login_otp_failures WHERE email = $1 AND source = $2', [email, source]);
  return { ok: true };
}
