import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createMockMailer, type MockMailer } from '../mailer/mock-mailer';
import { setupRouteDb, type RouteDb } from '../pg/route-test-kit';
import { completeLogin, requestLoginCode, type LoginDeps } from './login-flow';

// 驗證碼的上限與「正常人不會因此登不進去」（ADR-0022 決議 1 的 2026-12-28 補註）。
// 規則：猜錯只作廢那一組碼；別人的動作不得讓本人手上正確的碼失效；累計猜錯不擋人，只讓新的碼變長。

let kit: RouteDb;
let mailer: MockMailer;
beforeAll(async () => {
  kit = await setupRouteDb();
});
afterAll(() => kit.close());
beforeEach(async () => {
  await kit.reset();
  mailer = createMockMailer();
});

const EMAIL = 'a@example.com';
const T0 = Date.parse('2026-11-09T10:00:00Z');
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const deps = (ms = 0, over: Partial<LoginDeps> = {}): LoginDeps => ({ now: new Date(T0 + ms), secret: 'test-secret', mailer, env: {}, ...over });

const codeIn = (text: string) => text.match(/\d{6,}/)![0];
const codesFor = (email: string) => mailer.sent.filter((m) => m.to === email).map((m) => codeIn(m.text));

/** 寄一組碼並回傳它。 */
async function send(ms: number, email = EMAIL): Promise<string> {
  expect((await requestLoginCode(email, deps(ms))).status).toBe('sent');
  return codesFor(email).at(-1)!;
}
/** 一組和 taken 全部不同、位數相同的碼。不靠亂數，所以斷言不會被略過。 */
function wrongCode(length: number, taken: readonly string[]): string {
  for (let n = 0; ; n += 1) {
    const code = String(n).padStart(length, '0');
    if (!taken.includes(code)) return code;
  }
}
async function guessWrong(ms: number, times: number, length = 6, email = EMAIL): Promise<void> {
  const wrong = wrongCode(length, codesFor(email));
  for (let i = 0; i < times; i += 1) expect(await completeLogin(email, wrong, deps(ms + i))).toEqual({ status: 'invalid_code' });
}

describe('鎖住的只是那一組碼', () => {
  it('同一組碼錯 5 次作廢，重新要一組就能登入', async () => {
    const first = await send(0);
    await guessWrong(1_000, 5);
    expect(await completeLogin(EMAIL, first, deps(2_000))).toEqual({ status: 'invalid_code' });
    const second = await send(MINUTE);
    expect((await completeLogin(EMAIL, second, deps(MINUTE + 1_000))).status).toBe('ok');
  });

  it('連續多輪都猜滿，本人每次重新要一組仍然能登入', async () => {
    for (let round = 0; round < 6; round += 1) {
      const code = await send(round * MINUTE);
      await guessWrong(round * MINUTE + 1_000, 5, code.length);
    }
    const mine = await send(6 * MINUTE);
    expect((await completeLogin(EMAIL, mine, deps(6 * MINUTE + 1_000))).status).toBe('ok');
  });

  it('別的 email 猜錯再多次，不影響這個 email 正確的碼', async () => {
    const mine = await send(0);
    for (let i = 0; i < 12; i += 1) {
      const other = `other${i}@example.com`;
      await send(0, other);
      await guessWrong(1_000, 5, 6, other);
    }
    expect((await completeLogin(EMAIL, mine, deps(2_000))).status).toBe('ok');
  });
});

describe('別人的動作不讓手上的碼失效', () => {
  it('同一個 email 又寄出新的碼，先前那組在到期前仍能登入', async () => {
    const first = await send(0);
    await send(MINUTE);
    expect((await completeLogin(EMAIL, first, deps(MINUTE + 1_000))).status).toBe('ok');
  });

  it('新的碼寄送失敗，先前那組仍能登入，而且能馬上再要一組', async () => {
    const first = await send(0);
    mailer.failNext(new Error('smtp down'));
    await expect(requestLoginCode(EMAIL, deps(MINUTE))).rejects.toThrow('smtp down');
    await send(MINUTE + 1_000);
    expect((await completeLogin(EMAIL, first, deps(MINUTE + 2_000))).status).toBe('ok');
  });

  it('登入成功後，其他還沒用的碼一起作廢', async () => {
    const first = await send(0);
    const second = await send(MINUTE);
    expect((await completeLogin(EMAIL, second, deps(MINUTE + 1_000))).status).toBe('ok');
    expect(await completeLogin(EMAIL, first, deps(MINUTE + 2_000))).toEqual({ status: 'invalid_code' });
    expect(await completeLogin(EMAIL, second, deps(MINUTE + 3_000))).toEqual({ status: 'invalid_code' });
  });

  it('同時有兩組有效的碼時，一次猜錯兩組都計次：不因為多寄就多猜', async () => {
    const first = await send(0);
    const second = await send(MINUTE);
    await guessWrong(MINUTE + 1_000, 5);
    expect(await completeLogin(EMAIL, first, deps(MINUTE + 2_000))).toEqual({ status: 'invalid_code' });
    expect(await completeLogin(EMAIL, second, deps(MINUTE + 2_001))).toEqual({ status: 'invalid_code' });
  });
});

describe('累計猜錯只讓新的碼變長', () => {
  it('24 小時內累計猜錯 10 次之前是 6 碼，之後改 8 碼；滿 24 小時恢復 6 碼', async () => {
    expect(await send(0)).toHaveLength(6);
    await guessWrong(1_000, 5);
    expect(await send(MINUTE)).toHaveLength(6);
    await guessWrong(MINUTE + 1_000, 5);
    expect(await send(2 * MINUTE)).toHaveLength(8);
    expect(await send(DAY + 2 * MINUTE)).toHaveLength(6);
  });

  it('成功登入不清掉累計', async () => {
    await send(0);
    await guessWrong(1_000, 5);
    await send(MINUTE);
    await guessWrong(MINUTE + 1_000, 4);
    const mine = codesFor(EMAIL).at(-1)!;
    expect((await completeLogin(EMAIL, mine, deps(MINUTE + 2_000))).status).toBe('ok');
    await send(2 * MINUTE);
    await guessWrong(2 * MINUTE + 1_000, 1);
    expect(await send(3 * MINUTE)).toHaveLength(8);
  });

  it('換了雜湊金鑰，累計不變', async () => {
    await send(0);
    await guessWrong(1_000, 5);
    await send(MINUTE);
    await guessWrong(MINUTE + 1_000, 5);
    expect((await requestLoginCode(EMAIL, deps(2 * MINUTE, { secret: 'rotated-secret' }))).status).toBe('sent');
    const mine = codesFor(EMAIL).at(-1)!;
    expect(mine).toHaveLength(8);
    expect((await completeLogin(EMAIL, mine, deps(2 * MINUTE + 1_000, { secret: 'rotated-secret' }))).status).toBe('ok');
  });

  it('每次的回應都帶這次要輸入的位數；太快重寄時帶的是已寄出那一組的位數', async () => {
    expect(await requestLoginCode(EMAIL, deps(0))).toEqual({ status: 'sent', codeLength: 6 });
    expect(await requestLoginCode(EMAIL, deps(1_000))).toEqual({ status: 'rate_limited', retryAfterSec: 59, codeLength: 6 });
    await guessWrong(2_000, 5);
    await send(MINUTE);
    await guessWrong(MINUTE + 1_000, 5);
    // 累計已滿，但手上這組是 6 碼寄出的
    expect(await requestLoginCode(EMAIL, deps(MINUTE + 2_000))).toEqual({ status: 'rate_limited', retryAfterSec: 58, codeLength: 6 });
    expect(await requestLoginCode(EMAIL, deps(2 * MINUTE))).toEqual({ status: 'sent', codeLength: 8 });
  });
});
