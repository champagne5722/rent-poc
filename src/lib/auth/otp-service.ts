import type { ControlTx } from '../pg/with-tx';
import { newUlid } from '../pg/ulid';
import { AUTH_CONFIG, type AuthConfig } from './config';
import { generateOtpCode, hashOtp, otpMatches } from './crypto';
import { countOtpFailure, decideOtpIssue, decideOtpLength, isOtpLive } from './otp-rules';

// 驗證碼的資料庫操作（control.login_otps）。規則在 otp-rules.ts，這裡只負責讀寫。
// 都在 control 脈絡的交易內呼叫。寄信是外部呼叫，不在這裡做（ADR-0012 決議 10）。
//
// 上限跟著每一組碼走（ADR-0022 決議 1 的 2026-12-28 補註）：
// - 每一組碼一生最多被猜錯 otpMaxAttempts 次。寄出新的碼不讓先前的碼失效，所以別人替同一個 email 要碼不影響本人。
// - 一次猜錯，記在同一個 email 所有位數相同、還有效的碼上。每一組的次數各自封頂，同時有幾組有效都不會多出猜測的次數。
// - 累計猜錯不擋人，只讓之後寄出的碼變長。累計就是 attempts 的加總，和雜湊金鑰無關，成功登入也不清掉。

export type IssueOtpResult =
  | { status: 'rate_limited'; retryAfterSec: number; codeLength: number }
  | { status: 'issued'; otpId: string; code: string };

/** 同一個 email 的發碼與驗證排隊執行：頻率限制、猜錯次數與「只成功一次」才不會被同時送出的請求繞過。 */
async function lockEmail(tx: ControlTx, email: string): Promise<void> {
  await tx.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`login_otp:${email}`]);
}

/** 同一 email 每分鐘 1 次。先前還有效的碼不動。 */
export async function issueOtp(
  tx: ControlTx,
  input: { email: string; now: Date; secret: string },
  config: AuthConfig = AUTH_CONFIG,
): Promise<IssueOtpResult> {
  const { email, now, secret } = input;
  await lockEmail(tx, email);

  const last = await tx.query<{ created_at: Date | string; code_length: number }>(
    'SELECT created_at, code_length FROM control.login_otps WHERE email = $1 ORDER BY created_at DESC, id DESC LIMIT 1',
    [email],
  );
  const decision = decideOtpIssue(last.rows[0] ? new Date(last.rows[0].created_at) : null, now, config);
  if (!decision.allowed) return { status: 'rate_limited', retryAfterSec: decision.retryAfterSec, codeLength: last.rows[0].code_length };

  // 用過、作廢的列保留到累計期間結束，供頻率與累計判斷，之後順手清除
  const windowStart = new Date(now.getTime() - config.otpFailureWindowMs).toISOString();
  await tx.query('DELETE FROM control.login_otps WHERE created_at < $1', [windowStart]);
  const failed = await tx.query<{ failures: number }>(
    'SELECT coalesce(sum(attempts), 0)::int AS failures FROM control.login_otps WHERE email = $1 AND created_at >= $2',
    [email, windowStart],
  );

  const otpId = newUlid();
  const code = generateOtpCode(decideOtpLength(failed.rows[0].failures, config));
  await tx.query(
    `INSERT INTO control.login_otps (id, email, code_hash, code_length, attempts, created_at, expires_at)
     VALUES ($1, $2, $3, $4, 0, $5, $6)`,
    [otpId, email, hashOtp(secret, otpId, code), code.length, now.toISOString(), new Date(now.getTime() + config.otpTtlMs).toISOString()],
  );
  return { status: 'issued', otpId, code };
}

/**
 * 寄信失敗時撤回剛產生的驗證碼，使用者不必白等一分鐘。先前的碼不受影響。
 * 撤回之前已經有人猜過這一組時不刪列，只作廢：猜錯的次數要留在累計裡。
 */
export async function discardOtp(tx: ControlTx, otpId: string, now: Date): Promise<void> {
  await tx.query('DELETE FROM control.login_otps WHERE id = $1 AND attempts = 0', [otpId]);
  await tx.query('UPDATE control.login_otps SET consumed_at = $2 WHERE id = $1 AND consumed_at IS NULL', [otpId, now.toISOString()]);
}

interface OtpRow {
  id: string;
  code_hash: string;
  code_length: number;
  attempts: number;
  created_at: Date | string;
  expires_at: Date | string;
}

/**
 * 驗證一次輸入：和這個 email 所有還有效的碼比對。結果（錯誤次數、作廢、用過）都在這個交易內寫回，
 * 所以呼叫端即使回應失敗也必須提交交易，不得丟例外回滾。
 */
export async function checkOtp(
  tx: ControlTx,
  input: { email: string; code: string; now: Date; secret: string },
  config: AuthConfig = AUTH_CONFIG,
): Promise<{ ok: boolean }> {
  const { email, code, now, secret } = input;
  await lockEmail(tx, email);
  const { rows } = await tx.query<OtpRow>(
    `SELECT id, code_hash, code_length, attempts, created_at, expires_at
       FROM control.login_otps WHERE email = $1 AND consumed_at IS NULL ORDER BY id FOR UPDATE`,
    [email],
  );
  const live = rows.filter((row) =>
    isOtpLive({ attempts: row.attempts, createdAt: new Date(row.created_at), expiresAt: new Date(row.expires_at), consumedAt: null }, now, config),
  );

  if (live.some((row) => otpMatches(row.code_hash, secret, row.id, code))) {
    // 用過即作廢，其他還沒用的碼也一起作廢
    await tx.query('UPDATE control.login_otps SET consumed_at = $2 WHERE email = $1 AND consumed_at IS NULL', [email, now.toISOString()]);
    return { ok: true };
  }
  for (const row of live) {
    // 位數不同就不可能猜中這一組，不算在它的次數裡
    if (row.code_length !== code.length) continue;
    const next = countOtpFailure(row.attempts, config);
    await tx.query(
      'UPDATE control.login_otps SET attempts = $2, consumed_at = CASE WHEN $3::boolean THEN $4::timestamptz ELSE consumed_at END WHERE id = $1',
      [row.id, next.attempts, next.invalidate, now.toISOString()],
    );
  }
  return { ok: false };
}
