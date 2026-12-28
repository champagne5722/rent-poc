import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FileStore } from '@/lib/file-store';
import { createLocalFileStore } from '@/lib/file-store/local-file-store';
import { answerConfirmation } from '@/lib/paper-signing/public';
import { revokeConfirmationLink } from '@/lib/paper-signing/repository';
import {
  ageConfirmation,
  inControl,
  inOrg,
  issue,
  newPaperTask,
  type PaperTask,
} from '@/lib/paper-signing/test-kit';
import { findPaperNoticeParagraphs, PAPER_NOTICE_VERSION, PAPER_STATEMENT_VERSION } from '@/lib/paper-signing/texts';
import { setupRouteDb, type RouteDb } from '@/lib/pg/route-test-kit';
import { GET as getView } from './[code]/route';
import { POST as postConfirm } from './[code]/confirm/route';
import { POST as postDecline } from './[code]/decline/route';
import { GET as getScan } from './[code]/scan/route';

// 紙本簽署的公開確認 API（MIL-248）：不需要登入。route handler 直接呼叫，配 PGlite 的 app_rw 連線。
// 簽署模組換成替身，只看 route 送出的事件。事件進簽署模組後的效果在 src/lib/paper-signing/flow.test.ts。

const ingest = vi.fn<(input: unknown) => Promise<{ kind: 'done' }>>(async () => ({ kind: 'done' }));
vi.mock('@/lib/signing-module', () => ({ signing: { ingestDirectEvent: (input: unknown) => ingest(input) } }));
let store: FileStore;
vi.mock('@/lib/file-store', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/file-store')>()),
  getFileStore: () => store,
}));

let kit: RouteDb;
let dataDir: string;
beforeAll(async () => {
  kit = await setupRouteDb();
}, 60_000);
afterAll(() => kit.close());
beforeEach(async () => {
  await kit.reset();
  ingest.mockClear();
  ingest.mockImplementation(async () => ({ kind: 'done' }));
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'paper-confirm-route-'));
  store = createLocalFileStore(dataDir);
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
  fs.rmSync(dataDir, { recursive: true, force: true });
  vi.restoreAllMocks();
});

const SCAN = new TextEncoder().encode('%PDF-掃描檔內容');
const ctx = (code: string) => ({ params: Promise.resolve({ code }) });
const get = (code: string) => getView(new Request(`http://localhost/api/paper-confirm/${code}`) as never, ctx(code));
const scan = (code: string) => getScan(new Request(`http://localhost/api/paper-confirm/${code}/scan`) as never, ctx(code));
const post = (handler: typeof postConfirm, code: string, body: unknown, headers: Record<string, string> = {}) =>
  handler(
    new Request(`http://localhost/api/paper-confirm/${code}/x`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'user-agent': 'route-test', ...headers },
      body: typeof body === 'string' ? body : JSON.stringify(body),
    }) as never,
    ctx(code),
  );
const CONFIRM_BODY = { noticeVersion: PAPER_NOTICE_VERSION, statementVersion: PAPER_STATEMENT_VERSION };
const DECLINE_BODY = { noticeVersion: PAPER_NOTICE_VERSION };

/** 回應的全部：狀態碼、標頭、本文。逐位元相同的比較用它。 */
async function shape(res: Response) {
  return { status: res.status, headers: [...res.headers.entries()].sort(), body: await res.text() };
}

async function paperTask(options: Parameters<typeof newPaperTask>[1] = { hostRole: 'party_a' }): Promise<PaperTask> {
  const task = await newPaperTask(kit, { ...options, scan: SCAN });
  await store.write(task.scanKey as never, SCAN, { contentType: 'application/pdf' });
  return task;
}

describe('讀確認頁資料', () => {
  it('有效的連結回 200：固定的欄位、個資告知（含業者名稱與版本）、確認文字與版本，標頭不快取', async () => {
    const task = await paperTask();
    const link = await issue(task, 'party_b');
    const res = await get(link.code);
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(res.headers.get('referrer-policy')).toBe('no-referrer');
    const { data } = await res.json();
    expect(Object.keys(data).sort()).toEqual(
      ['document_name', 'notice', 'party_a', 'party_b', 'practice_name', 'property_address', 'seat_title', 'signed_on', 'statement'],
    );
    expect(data).toMatchObject({
      practice_name: '測試業者',
      document_name: '住宅租賃契約書',
      party_a: { title: '出租人', name: '林屋主' },
      party_b: { title: '承租人', name: '王小明' },
      signed_on: '2026-11-01',
      seat_title: '承租人',
      statement: { version: PAPER_STATEMENT_VERSION },
    });
    expect(data.statement.text).toContain('本人簽署');
    expect(data.statement.text).toContain('承認');
    expect(data.notice.version).toBe(PAPER_NOTICE_VERSION);
    expect(data.notice.paragraphs.length).toBeGreaterThanOrEqual(6);
    expect(data.notice.paragraphs.join('')).toContain('測試業者');
    expect(data.notice.paragraphs.join('')).not.toContain('{業者}');
  });

  it('回應不含編號、組織、掃描檔位置、期限與別的對方的狀態', async () => {
    const task = await paperTask({ hostRole: null, seats: ['party_b', 'party_a'] });
    const link = await issue(task, 'party_b');
    await issue(task, 'party_a');
    const text = await (await get(link.code)).text();
    for (const secret of [task.orgId, task.contractId, task.taskId, task.taskRef, task.signingId, task.scanKey, link.confirmationId, 'expires', 'outcome', 'confirmed']) {
      expect(text).not.toContain(secret);
    }
  });

  it('登入的組織成員打開連結也一樣：不看登入狀態', async () => {
    const task = await paperTask();
    const link = await issue(task, 'party_b');
    const res = await getView(
      new Request(`http://localhost/x`, { headers: { cookie: 'session=anything' } }) as never,
      ctx(link.code),
    );
    expect(res.status).toBe(200);
  });
});

describe('各種無效連結回逐位元相同的 404', () => {
  async function invalidCodes() {
    const unknown = 'Z'.repeat(43);
    const expired = await paperTask();
    const expiredLink = await issue(expired, 'party_b');
    await ageConfirmation(kit, expired.orgId, expiredLink.confirmationId, 8);
    const revoked = await paperTask();
    const revokedLink = await issue(revoked, 'party_b');
    await inOrg(revoked.orgId, (tx) => revokeConfirmationLink(tx, revokedLink.confirmationId));
    const used = await paperTask();
    const usedLink = await issue(used, 'party_b');
    expect((await post(postConfirm, usedLink.code, CONFIRM_BODY)).status).toBe(200);
    const ended = await paperTask();
    const endedLink = await issue(ended, 'party_b');
    await inOrg(ended.orgId, (tx) => tx.query(`UPDATE org.sign_tasks SET status = 'voided' WHERE id = $1`, [ended.taskId]));
    return { malformed: 'short', unknown, expired: expiredLink.code, revoked: revokedLink.code, used: usedLink.code, ended: endedLink.code };
  }

  it('讀頁面、確認、否認、讀掃描檔四個入口，每種無效原因的回應都相同', async () => {
    const codes = await invalidCodes();
    // 準備「已用過」的碼時確認過一次，那次的事件不算
    ingest.mockClear();
    const calls: Array<[string, (code: string) => Promise<Response>]> = [
      ['view', get],
      ['confirm', (code) => post(postConfirm, code, CONFIRM_BODY)],
      ['decline', (code) => post(postDecline, code, DECLINE_BODY)],
      ['scan', scan],
    ];
    for (const [name, call] of calls) {
      // 已確認的碼再「確認」是冪等（回 200，讓對方重按能補送事件），所以確認入口不比這一種。
      // 已確認的碼「否認」、讀頁面與讀掃描檔仍然是同一個 404
      const tested = Object.entries(codes).filter(([reason]) => !(name === 'confirm' && reason === 'used'));
      const shapes = await Promise.all(tested.map(async ([, code]) => shape(await call(code))));
      expect(shapes[0].status, name).toBe(404);
      expect(shapes[0].body, name).toBe(JSON.stringify({ error: '連結無效或已失效，請向業者索取新的連結' }));
      for (const other of shapes) expect(other, name).toEqual(shapes[0]);
    }
    // 四個入口的 404 彼此也相同
    const a = await shape(await get(codes.unknown));
    const b = await shape(await post(postConfirm, codes.expired, CONFIRM_BODY));
    expect(b).toEqual(a);
    expect(ingest).not.toHaveBeenCalled();
  });

  // MIL-263 段一：登入閘門放行格式不合的碼之後，它們與「查無此碼」必須逐位元相同（狀態碼、標頭、本文）
  it('各種格式不合的碼：四個入口的回應與查無此碼逐位元相同', async () => {
    const malformedCodes = ['a', 'short', 'Z'.repeat(42), 'Z'.repeat(44), `${'Z'.repeat(42)}!`, '中文的碼', 'Z'.repeat(300), 'a b', '..', '%'];
    const calls: Array<[string, (code: string) => Promise<Response>]> = [
      ['view', get],
      ['confirm', (code) => post(postConfirm, code, CONFIRM_BODY)],
      ['decline', (code) => post(postDecline, code, DECLINE_BODY)],
      ['scan', scan],
    ];
    for (const [name, call] of calls) {
      const unknown = await shape(await call('Z'.repeat(43)));
      expect(unknown.status, name).toBe(404);
      for (const code of malformedCodes) expect(await shape(await call(code)), `${name} ${code}`).toEqual(unknown);
    }
    // 本文不對的請求也一樣：格式不合的碼與查無此碼得到相同的 400 或 409，不因為碼的格式而多出一種 404
    for (const body of ['not json', '[]', '{}', JSON.stringify({ ...CONFIRM_BODY, noticeVersion: 'old' }), JSON.stringify({ ...CONFIRM_BODY, statementVersion: 'old' }), 'x'.repeat(3000)]) {
      for (const [name, handler] of [['confirm', postConfirm], ['decline', postDecline]] as const) {
        const unknown = await shape(await post(handler, 'Z'.repeat(43), body));
        for (const code of malformedCodes) expect(await shape(await post(handler, code, body)), `${name} ${code} ${body.slice(0, 20)}`).toEqual(unknown);
      }
    }
    expect(ingest).not.toHaveBeenCalled();
  });

  it('請求本文的錯誤與碼是否有效無關：有效與無效的碼得到相同的 400 與 409', async () => {
    const task = await paperTask();
    const link = await issue(task, 'party_b');
    const unknown = 'Z'.repeat(43);
    for (const body of ['not json', '[]', '{}', JSON.stringify({ noticeVersion: 1 }), JSON.stringify({ noticeVersion: PAPER_NOTICE_VERSION }), JSON.stringify({ ...CONFIRM_BODY, noticeVersion: 'old' }), JSON.stringify({ ...CONFIRM_BODY, statementVersion: 'old' }), 'x'.repeat(3000)]) {
      const valid = await shape(await post(postConfirm, link.code, body));
      const invalid = await shape(await post(postConfirm, unknown, body));
      expect(valid.status).toBeGreaterThanOrEqual(400);
      expect(valid.status).toBeLessThan(500);
      expect(invalid).toEqual(valid);
    }
    // 那些請求都沒有讓連結作廢或失效
    expect((await get(link.code)).status).toBe(200);
  });
});

describe('確認與否認', () => {
  it('版本過期回 409，並說明原因代碼，什麼都不寫', async () => {
    const task = await paperTask();
    const link = await issue(task, 'party_b');
    const stale = await post(postConfirm, link.code, { ...CONFIRM_BODY, noticeVersion: 'paper-notice-v0' });
    expect(stale.status).toBe(409);
    expect(await stale.json()).toMatchObject({ code: 'notice_stale' });
    const staleStatement = await post(postConfirm, link.code, { ...CONFIRM_BODY, statementVersion: 'paper-statement-v0' });
    expect(staleStatement.status).toBe(409);
    expect(await staleStatement.json()).toMatchObject({ code: 'statement_stale' });
    expect((await get(link.code)).status).toBe(200);
    expect(ingest).not.toHaveBeenCalled();
  });

  it('升版後：帶舊版的請求回 409，升版前已確認的人不必重做，紀錄的舊版仍查得到當時的文字（MIL-262）', async () => {
    const task = await paperTask({ hostRole: null, seats: ['party_b', 'party_a'] });
    const tenant = await issue(task, 'party_b');
    const owner = await issue(task, 'party_a');
    // 升版前就已確認：紀錄的版本是 v1
    await inControl((tx) =>
      answerConfirmation(tx, tenant.code, { answer: 'confirmed', noticeVersion: 'paper-notice-v1', statementVersion: PAPER_STATEMENT_VERSION, userAgent: 'before-upgrade' }),
    );
    const row = (await inOrg(task.orgId, (tx) => tx.query<{ notice_version: string }>('SELECT notice_version FROM org.paper_confirmations WHERE id = $1', [tenant.confirmationId]))).rows[0];
    expect(row.notice_version).toBe('paper-notice-v1');
    expect(findPaperNoticeParagraphs(row.notice_version)?.join('')).toContain('資料的保存期間至少五年');
    // 已確認的人不必重做：同一個碼再按確認是冪等，紀錄的版本不被改寫，也不能改成否認
    expect((await post(postConfirm, tenant.code, CONFIRM_BODY)).status).toBe(200);
    expect((await post(postDecline, tenant.code, DECLINE_BODY)).status).toBe(404);
    const rows = (await inOrg(task.orgId, (tx) => tx.query<{ outcome: string; notice_version: string }>('SELECT outcome, notice_version FROM org.paper_confirmations WHERE outcome IS NOT NULL'))).rows;
    expect(rows).toEqual([{ outcome: 'confirmed', notice_version: 'paper-notice-v1' }]);
    // 還沒確認的人：帶舊版回 409，重新載入後讀到新版
    const stale = await post(postConfirm, owner.code, { ...CONFIRM_BODY, noticeVersion: 'paper-notice-v1' });
    expect(stale.status).toBe(409);
    expect(await stale.json()).toMatchObject({ code: 'notice_stale' });
    expect((await (await get(owner.code)).json()).data.notice.version).toBe('paper-notice-v2');
    expect(ingest).not.toHaveBeenCalled();
    expect((await post(postConfirm, owner.code, CONFIRM_BODY)).status).toBe(200);
    expect(ingest).toHaveBeenCalledTimes(1);
  });

  it('確認：回自己的結果，不說明合約是否完成。最後一位確認後才送完成事件', async () => {
    const task = await paperTask({ hostRole: null, seats: ['party_b', 'party_a'] });
    const tenant = await issue(task, 'party_b');
    const owner = await issue(task, 'party_a');

    const first = await post(postConfirm, tenant.code, CONFIRM_BODY, { 'user-agent': 'Mozilla/5.0 first' });
    expect(first.status).toBe(200);
    expect(await first.json()).toEqual({ data: { outcome: 'confirmed' } });
    expect(ingest).not.toHaveBeenCalled();

    const second = await post(postConfirm, owner.code, CONFIRM_BODY);
    expect(await second.json()).toEqual({ data: { outcome: 'confirmed' } });
    expect(ingest).toHaveBeenCalledTimes(1);
    expect(ingest).toHaveBeenCalledWith({
      provider: 'paper',
      taskRef: task.taskRef,
      event: { type: 'completed', occurredAt: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/) },
      dedupKey: `${owner.confirmationId}:completed`,
    });
    // 紀錄存的是使用者代理的雜湊，不是原文
    const rows = (await inOrg(task.orgId, (tx) => tx.query<{ request_ua_sha256: string }>('SELECT request_ua_sha256 FROM org.paper_confirmations'))).rows;
    expect(rows.every((r) => /^[0-9a-f]{64}$/.test(r.request_ua_sha256))).toBe(true);
    expect(JSON.stringify(rows)).not.toContain('Mozilla');
  });

  it('否認：原因去掉前後空白後存進紀錄，送拒簽事件，事件的原因是固定文字', async () => {
    const task = await paperTask();
    const link = await issue(task, 'party_b');
    const res = await post(postDecline, link.code, { ...DECLINE_BODY, reason: '  不是我簽的  ' });
    expect(await res.json()).toEqual({ data: { outcome: 'declined' } });
    expect(ingest).toHaveBeenCalledWith({
      provider: 'paper',
      taskRef: task.taskRef,
      event: { type: 'declined', occurredAt: expect.any(String), reason: '對方在確認連結否認' },
      dedupKey: `${link.confirmationId}:declined`,
    });
    const row = (await inOrg(task.orgId, (tx) => tx.query<{ decline_reason: string }>('SELECT decline_reason FROM org.paper_confirmations'))).rows[0];
    expect(row.decline_reason).toBe('不是我簽的');
  });

  it('否認的原因過長、型別不對回 400。原因可以不填', async () => {
    const task = await paperTask();
    const link = await issue(task, 'party_b');
    expect((await post(postDecline, link.code, { ...DECLINE_BODY, reason: 'x'.repeat(201) })).status).toBe(400);
    expect((await post(postDecline, link.code, { ...DECLINE_BODY, reason: 5 })).status).toBe(400);
    expect((await post(postDecline, link.code, DECLINE_BODY)).status).toBe(200);
  });

  it('送事件失敗回 500，對方再按一次會重送同一個事件（去重鍵相同）', async () => {
    const task = await paperTask();
    const link = await issue(task, 'party_b');
    ingest.mockRejectedValueOnce(new Error('簽署模組暫時失敗'));

    const failed = await post(postConfirm, link.code, CONFIRM_BODY);
    expect(failed.status).toBe(500);
    expect((await failed.json()).error).toContain('請稍後再按一次');

    const retried = await post(postConfirm, link.code, CONFIRM_BODY);
    expect(retried.status).toBe(200);
    expect(ingest).toHaveBeenCalledTimes(2);
    expect(ingest.mock.calls[1][0]).toEqual(ingest.mock.calls[0][0]);
  });

  it('同一個碼確認兩次是冪等，答案不同回 404', async () => {
    const task = await paperTask();
    const link = await issue(task, 'party_b');
    expect((await post(postConfirm, link.code, CONFIRM_BODY)).status).toBe(200);
    expect((await post(postConfirm, link.code, CONFIRM_BODY)).status).toBe(200);
    expect((await post(postDecline, link.code, DECLINE_BODY)).status).toBe(404);
    expect(
      (await inOrg(task.orgId, (tx) => tx.query<{ outcome: string }>('SELECT outcome FROM org.paper_confirmations'))).rows.map((r) => r.outcome),
    ).toEqual(['confirmed']);
  });

  it('逾期不視為確認：過期的連結確認回 404，沒有任何事件', async () => {
    const task = await paperTask();
    const link = await issue(task, 'party_b');
    await ageConfirmation(kit, task.orgId, link.confirmationId, 8);
    expect((await post(postConfirm, link.code, CONFIRM_BODY)).status).toBe(404);
    expect(ingest).not.toHaveBeenCalled();
  });
});

describe('讀掃描檔', () => {
  it('回 PDF 原檔，標頭不快取、不猜內容類型。每次讀取寫一筆稽核事件', async () => {
    const task = await paperTask();
    const link = await issue(task, 'party_b');
    const res = await scan(link.code);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('application/pdf');
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    expect(new TextDecoder().decode(new Uint8Array(await res.arrayBuffer()))).toBe('%PDF-掃描檔內容');
    await scan(link.code);
    const reads = (await inOrg(task.orgId, (tx) => tx.query<{ action: string }>(`SELECT action FROM audit.events WHERE action = 'vault.read'`))).rows;
    expect(reads).toHaveLength(2);
  });

  it('檔案不在或雜湊不符：回與無效連結相同的 404', async () => {
    const task = await paperTask();
    const link = await issue(task, 'party_b');
    const invalid = await shape(await scan('Z'.repeat(43)));
    const vaultReads = async () => (await inOrg(task.orgId, (tx) => tx.query<{ action: string }>(`SELECT action FROM audit.events WHERE action = 'vault.read'`))).rows.length;
    const readsBefore = await vaultReads();
    await store.delete(task.scanKey as never);
    expect(await shape(await scan(link.code))).toEqual(invalid);
    await store.write(task.scanKey as never, new TextEncoder().encode('被換掉的檔案'), { contentType: 'application/pdf' });
    expect(await shape(await scan(link.code))).toEqual(invalid);
    // 保留寫入（#1720）：兩次都回 404，讀檔的稽核事件仍然各留一筆
    expect(await vaultReads()).toBe(readsBefore + 2);
  });
});
