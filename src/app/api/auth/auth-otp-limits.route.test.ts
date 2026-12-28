import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { AUTH_CONFIG } from '@/lib/auth/config';
import { createMockMailer, type MockMailer } from '@/lib/mailer/mock-mailer';
import { setMailer } from '@/lib/mailer';
import { setupRouteDb, type RouteDb } from '@/lib/pg/route-test-kit';
import { POST as otpRoute } from './otp/route';
import { POST as verifyRoute } from './verify/route';

// 登入驗證碼的累計上限與「別人要碼不影響本人」。連線是 PGlite 的 app_rw。
// 來源取自 X-Forwarded-For 的最後一段（src/lib/auth/client-source.ts）。

let kit: RouteDb;
let mailer: MockMailer;
let clock: number;
beforeAll(async () => {
  kit = await setupRouteDb();
});
afterAll(() => kit.close());
beforeEach(async () => {
  await kit.reset();
  mailer = createMockMailer();
  setMailer(mailer);
  clock = Date.now();
});
afterEach(() => {
  setMailer(undefined);
  vi.useRealTimers();
});

const OWNER = 'victim@example.com';
const HOME = '198.51.100.7';
const STRANGER = '203.0.113.9';

const post = (route: (r: Request) => Promise<Response>, url: string, body: unknown, source: string) =>
  route(new Request(`http://localhost${url}`, { method: 'POST', body: JSON.stringify(body), headers: { 'x-forwarded-for': source } }));
const otp = (email: string, source: string) => post(otpRoute, '/api/auth/otp', { email }, source);
const verify = (email: string, code: string, source: string) => post(verifyRoute, '/api/auth/verify', { email, code }, source);
const codeSentTo = (email: string) => mailer.sent.filter((m) => m.to === email).at(-1)!.text.match(/\d{6}/)![0];
const wrong = (...codes: string[]) => ['000000', '111111', '222222', '333333', '444444', '555555', '666666'].find((c) => !codes.includes(c))!;
/** 往後撥時間。只換 Date，資料庫的時間不動（驗證碼的時間都由應用程式帶入）。 */
function advance(ms: number): void {
  clock += ms;
  vi.useFakeTimers({ now: clock, toFake: ['Date'] });
}
const MINUTE = 60_000;

async function guessWrong(email: string, source: string, times: number, ...known: string[]): Promise<void> {
  for (let i = 0; i < times; i += 1) expect((await verify(email, wrong(...known), source)).status).toBe(400);
}

describe('別人替同一個 email 要碼，不影響本人', () => {
  it('別人之後要了新的一組，本人手上那一組仍然能登入', async () => {
    expect((await otp(OWNER, HOME)).status).toBe(200);
    const mine = codeSentTo(OWNER);
    advance(MINUTE + 1000);
    expect((await otp(OWNER, STRANGER)).status).toBe(200);
    expect((await verify(OWNER, mine, HOME)).status).toBe(200);
  });

  it('別人剛替這個 email 要過碼，本人馬上要也拿得到，不必等一分鐘', async () => {
    expect((await otp(OWNER, STRANGER)).status).toBe(200);
    expect((await otp(OWNER, HOME)).status).toBe(200);
    expect((await verify(OWNER, codeSentTo(OWNER), HOME)).status).toBe(200);
  });

  it('同一個來源對同一個 email，一分鐘內再要仍然回 429', async () => {
    expect((await otp(OWNER, HOME)).status).toBe(200);
    const res = await otp(OWNER, HOME);
    expect(res.status).toBe(429);
    expect(Number(res.headers.get('retry-after'))).toBeGreaterThan(0);
  });

  it('別人從別的來源猜錯到上限，本人從自己的來源用正確的碼仍然能登入', async () => {
    await otp(OWNER, HOME);
    const mine = codeSentTo(OWNER);
    await guessWrong(OWNER, STRANGER, AUTH_CONFIG.otpMaxFailuresPerAccountSource + 3, mine);
    expect((await verify(OWNER, mine, HOME)).status).toBe(200);
  });

  it('登入成功後，這個 email 其餘還有效的驗證碼全部作廢', async () => {
    await otp(OWNER, HOME);
    const first = codeSentTo(OWNER);
    await otp(OWNER, STRANGER);
    const second = codeSentTo(OWNER);
    expect((await verify(OWNER, second, HOME)).status).toBe(200);
    // 兩組剛好相同時（百萬分之一）這個斷言沒有意義
    if (first !== second) expect((await verify(OWNER, first, HOME)).status).toBe(400);
  });

  it('同一個 email 同時有效的驗證碼有上限，超過時最舊的作廢', async () => {
    await otp(OWNER, HOME);
    const oldest = codeSentTo(OWNER);
    const codes = [oldest];
    for (let i = 0; i < AUTH_CONFIG.otpMaxActiveCodes; i += 1) {
      await otp(OWNER, `203.0.113.${20 + i}`);
      codes.push(codeSentTo(OWNER));
    }
    if (new Set(codes).size === codes.length) expect((await verify(OWNER, oldest, HOME)).status).toBe(400);
    expect((await verify(OWNER, codes.at(-1)!, HOME)).status).toBe(200);
  });
});

describe('猜錯的次數跨驗證碼累計', () => {
  it('同一個來源對同一個 email 猜錯到上限後，重新要一組碼也不能登入', async () => {
    await otp(OWNER, STRANGER);
    await guessWrong(OWNER, STRANGER, AUTH_CONFIG.otpMaxFailuresPerAccountSource, codeSentTo(OWNER));
    advance(MINUTE + 1000);
    expect((await otp(OWNER, STRANGER)).status).toBe(200);
    expect((await verify(OWNER, codeSentTo(OWNER), STRANGER)).status).toBe(400);
  });

  it('累計期間過了之後重新計算', async () => {
    await otp(OWNER, STRANGER);
    await guessWrong(OWNER, STRANGER, AUTH_CONFIG.otpMaxFailuresPerAccountSource, codeSentTo(OWNER));
    advance(AUTH_CONFIG.otpWindowMs + MINUTE);
    expect((await otp(OWNER, STRANGER)).status).toBe(200);
    expect((await verify(OWNER, codeSentTo(OWNER), STRANGER)).status).toBe(200);
  });

  it('同一個 email 所有來源合計猜錯到上限後，正確的碼也不能登入', async () => {
    await otp(OWNER, HOME);
    const mine = codeSentTo(OWNER);
    const perSource = AUTH_CONFIG.otpMaxFailuresPerAccountSource;
    const sources = Math.ceil(AUTH_CONFIG.otpMaxFailuresPerAccount / perSource);
    for (let i = 0; i < sources; i += 1) await guessWrong(OWNER, `203.0.113.${50 + i}`, perSource, mine);
    expect((await verify(OWNER, mine, HOME)).status).toBe(400);
  });

  it('同一個來源對許多 email 合計猜錯到上限後，對下一個 email 用正確的碼也不能登入；別的來源不受影響', async () => {
    const perSource = AUTH_CONFIG.otpMaxFailuresPerAccountSource;
    const targets = Math.ceil(AUTH_CONFIG.otpMaxFailuresPerSource / perSource);
    for (let i = 0; i < targets; i += 1) {
      const email = `target${i}@example.com`;
      await otp(email, HOME);
      await guessWrong(email, STRANGER, perSource, codeSentTo(email));
    }
    await otp(OWNER, HOME);
    const mine = codeSentTo(OWNER);
    expect((await verify(OWNER, mine, STRANGER)).status).toBe(400);
    expect((await verify(OWNER, mine, HOME)).status).toBe(200);
  });

  it('沒有任何有效驗證碼的 email，亂猜不佔帳號的次數', async () => {
    await guessWrong(OWNER, STRANGER, AUTH_CONFIG.otpMaxFailuresPerAccountSource + 2);
    await otp(OWNER, STRANGER);
    expect((await verify(OWNER, codeSentTo(OWNER), STRANGER)).status).toBe(200);
  });

  it('被上限擋下時，回應和驗證碼錯誤逐位元相同', async () => {
    await otp(OWNER, STRANGER);
    const code = codeSentTo(OWNER);
    const first = await verify(OWNER, wrong(code), STRANGER);
    const firstBody = await first.text();
    await guessWrong(OWNER, STRANGER, AUTH_CONFIG.otpMaxFailuresPerAccountSource - 1, code);
    const blocked = await verify(OWNER, code, STRANGER);
    expect({ status: blocked.status, body: await blocked.text(), cookie: blocked.headers.get('set-cookie') }).toEqual({ status: first.status, body: firstBody, cookie: null });
  });
});

describe('同一個來源要碼的總數', () => {
  it('同一個來源一小時內對不同 email 要碼到上限後回 429，別的來源不受影響', async () => {
    for (let i = 0; i < AUTH_CONFIG.otpMaxIssuesPerSource; i += 1) expect((await otp(`someone${i}@example.com`, STRANGER)).status).toBe(200);
    const sentBefore = mailer.sent.length;
    const res = await otp(OWNER, STRANGER);
    expect(res.status).toBe(429);
    expect(Number(res.headers.get('retry-after'))).toBeGreaterThan(0);
    expect(mailer.sent.length).toBe(sentBefore);
    expect((await otp(OWNER, HOME)).status).toBe(200);
  });

  it('X-Forwarded-For 只認最後一段：前面自己加的值換來換去，仍然算同一個來源', async () => {
    expect((await otp(OWNER, `10.0.0.1, ${STRANGER}`)).status).toBe(200);
    expect((await otp(OWNER, `10.0.0.2, ${STRANGER}`)).status).toBe(429);
  });
});
