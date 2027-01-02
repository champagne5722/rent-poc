import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { newUlid } from '../pg/ulid';
import { pgDriver } from '../pg/drivers';
import { createPgTestDatabase, type PgTestDatabase } from '../pg/pg-database-kit';
import { createWithTx, type ControlTx } from '../pg/with-tx';
import { hashOtp } from './crypto';
import { checkOtp, discardOtp, issueOtp } from './otp-service';

// 驗證碼上限在真實 PostgreSQL 的並行驗證：不同連線同時猜、同時重寄、同時登入，以及與前一版程式的語句並存。
// 只在有 TEST_DATABASE_URL 時執行。

const adminUrl = process.env.TEST_DATABASE_URL;
const SECRET = 'test-secret';
const EMAIL = 'a@example.com';
const T0 = Date.parse('2026-11-09T10:00:00Z');
const at = (ms: number) => new Date(T0 + ms);

describe.skipIf(!adminUrl)('驗證碼上限：真實 PostgreSQL 並行', () => {
  let db: PgTestDatabase;
  let control: <R>(fn: (tx: ControlTx) => Promise<R>) => Promise<R>;
  beforeAll(async () => {
    db = await createPgTestDatabase(adminUrl!, 20);
    const withTx = createWithTx(pgDriver(db.pool));
    control = (fn) => withTx({ kind: 'control' }, fn);
  }, 120_000);
  afterAll(() => db.close());
  beforeEach(async () => {
    await db.owner.query('DELETE FROM control.login_otps');
  });

  async function issue(ms: number, email = EMAIL) {
    const r = await control((tx) => issueOtp(tx, { email, now: at(ms), secret: SECRET }));
    if (r.status !== 'issued') throw new Error('沒有發出驗證碼');
    return r;
  }
  const check = (code: string, ms: number, email = EMAIL) => control((tx) => checkOtp(tx, { email, code, now: at(ms), secret: SECRET }));
  const wrongFor = (...codes: string[]) => {
    for (let n = 0; ; n += 1) {
      const code = String(n).padStart(codes[0].length, '0');
      if (!codes.includes(code)) return code;
    }
  };
  const attempts = async () =>
    (await db.owner.query<{ attempts: number }>('SELECT attempts FROM control.login_otps WHERE email = $1 ORDER BY created_at', [EMAIL])).rows.map((r) => r.attempts);

  it('20 條連線同時猜錯：只計 5 次就作廢，不會多猜', async () => {
    const { code } = await issue(0);
    const results = await Promise.all(Array.from({ length: 20 }, () => check(wrongFor(code), 1_000)));
    expect(results.every((r) => !r.ok)).toBe(true);
    expect(await attempts()).toEqual([5]);
    expect((await check(code, 2_000)).ok).toBe(false);
  });

  it('大量別的 email 同時猜錯，正確的碼照樣通過', async () => {
    const mine = await issue(0);
    const others = await Promise.all(Array.from({ length: 10 }, async (_, i) => ({ email: `o${i}@example.com`, ...(await issue(0, `o${i}@example.com`)) })));
    const [ok] = await Promise.all([check(mine.code, 1_000), ...others.flatMap((o) => Array.from({ length: 5 }, () => check(wrongFor(o.code), 1_000, o.email)))]);
    expect(ok.ok).toBe(true);
  });

  it('同一組正確的碼同時送兩次：只有一次成功', async () => {
    const { code } = await issue(0);
    const results = await Promise.all(Array.from({ length: 8 }, () => check(code, 1_000)));
    expect(results.filter((r) => r.ok)).toHaveLength(1);
  });

  it('兩組有效的碼各自同時送出：只有一次成功', async () => {
    const first = await issue(0);
    const second = await issue(60_000);
    const results = await Promise.all([check(first.code, 61_000), check(second.code, 61_000)]);
    expect(results.filter((r) => r.ok)).toHaveLength(1);
  });

  it('同時要碼：一分鐘內只發一組；發碼、撤回與登入交錯時，本人手上的碼仍然有效', async () => {
    const mine = await issue(0);
    const issued = await Promise.all(Array.from({ length: 8 }, () => control((tx) => issueOtp(tx, { email: EMAIL, now: at(60_000), secret: SECRET }))));
    const fresh = issued.filter((r) => r.status === 'issued');
    expect(fresh).toHaveLength(1);
    const otpId = fresh[0].status === 'issued' ? fresh[0].otpId : '';
    const [ok] = await Promise.all([check(mine.code, 61_000), control((tx) => discardOtp(tx, otpId, at(61_000)))]);
    expect(ok.ok).toBe(true);
  });

  it('重寄與猜錯同時進行：每一組碼最多被猜 5 次，累計一次都不少', async () => {
    const codes = [(await issue(0)).code];
    for (let minute = 1; minute <= 3; minute += 1) {
      const wrong = '000000';
      const [next] = await Promise.all([issue(minute * 60_000), ...Array.from({ length: 4 }, () => check(wrong, minute * 60_000))]);
      codes.push(next.code);
    }
    const counted = await attempts();
    expect(counted).toHaveLength(4);
    expect(counted.every((n) => n <= 5)).toBe(true);
    expect(counted[0]).toBe(5);
  });

  describe('與前一版程式並存', () => {
    // 前一版程式的語句原樣寫在這裡：發碼時把先前的碼全部作廢，再寫入一組；驗證時只看最新一組
    const legacyIssue = (ms: number, code: string) =>
      control(async (tx) => {
        await tx.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`login_otp:${EMAIL}`]);
        await tx.query('UPDATE control.login_otps SET consumed_at = $2 WHERE email = $1 AND consumed_at IS NULL', [EMAIL, at(ms).toISOString()]);
        const id = newUlid();
        await tx.query(
          `INSERT INTO control.login_otps (id, email, code_hash, attempts, created_at, expires_at) VALUES ($1, $2, $3, 0, $4, $5)`,
          [id, EMAIL, hashOtp(SECRET, id, code), at(ms).toISOString(), at(ms + 600_000).toISOString()],
        );
      });
    const legacyWrongGuess = (ms: number) =>
      control(async (tx) => {
        const { rows } = await tx.query<{ id: string; attempts: number }>(
          `SELECT id, code_hash, attempts, created_at, expires_at, consumed_at
             FROM control.login_otps WHERE email = $1 ORDER BY created_at DESC LIMIT 1 FOR UPDATE`,
          [EMAIL],
        );
        await tx.query(
          'UPDATE control.login_otps SET attempts = $2, consumed_at = CASE WHEN $3::boolean THEN $4::timestamptz ELSE consumed_at END WHERE id = $1',
          [rows[0].id, rows[0].attempts + 1, rows[0].attempts + 1 >= 5, at(ms).toISOString()],
        );
      });

    it('前一版發的碼，這一版能驗證；前一版記的猜錯次數，這一版接著算', async () => {
      await legacyIssue(0, '123456');
      for (let i = 0; i < 4; i += 1) await legacyWrongGuess(1_000 + i);
      expect((await check('123456', 2_000)).ok).toBe(true);
      await legacyIssue(60_000, '123456');
      for (let i = 0; i < 4; i += 1) await legacyWrongGuess(61_000 + i);
      expect((await check('000000', 62_000)).ok).toBe(false);
      expect((await check('123456', 63_000)).ok).toBe(false);
    });

    it('前一版累計的猜錯，讓這一版發的碼變長；這一版猜滿的碼，前一版看到的是已作廢', async () => {
      for (const minute of [0, 1]) {
        await legacyIssue(minute * 60_000, '123456');
        for (let i = 0; i < 5; i += 1) await legacyWrongGuess(minute * 60_000 + 1_000 + i);
      }
      const mine = await issue(120_000);
      expect(mine.code).toHaveLength(8);
      for (let i = 0; i < 5; i += 1) await check(wrongFor(mine.code), 121_000);
      const { rows } = await db.owner.query<{ consumed_at: Date | null }>('SELECT consumed_at FROM control.login_otps ORDER BY created_at DESC LIMIT 1');
      expect(rows[0].consumed_at).not.toBeNull();
    });
  });
});
