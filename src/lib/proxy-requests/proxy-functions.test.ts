import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { withTx } from '../pg/database';
import { newUlid } from '../pg/ulid';
import { ownerAccount, setupPracticeKit, verifiedPractice, type Account, type PracticeKit } from '../mandate-requests/test-kit';
import { POST as postConfirm } from '@/app/api/proxy-confirm/[code]/confirm/route';
import { codeCtx, confirmBody, createProxy, ownerSideCounts, requestRow } from './test-kit';
import { hashProxyCode } from './code';

// 代辦申請的資料庫函式（MIL-258，migration 0090_proxy_requests）：脈絡守門、輸入檢查、資料表的約束。
// 流程與回應的測試在 src/app/api/proxy-confirm 與 src/app/api/proxy-requests。

vi.mock('@/lib/current-request-context', async () => ({
  requestContext: (await import('@/lib/pg/route-test-kit')).stubRequestContext,
}));
let pk: PracticeKit;
vi.mock('@/lib/file-store', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/file-store')>()),
  getFileStore: () => pk.store,
}));

beforeAll(async () => {
  pk = await setupPracticeKit();
}, 60_000);
afterAll(() => pk.close());

let practice: Account;
beforeEach(async () => {
  await pk.reset();
  practice = await verifiedPractice(pk, 'practice-a@example.com');
});

const control = <T>(sql: string, params: unknown[] = []) => withTx({ kind: 'control' }, (tx) => tx.query<T>(sql, params)).then((r) => r.rows);
const FORBIDDEN = /42501|必須在|必須由/;
const hash = hashProxyCode('x'.repeat(43));

describe('公開函式的脈絡守門', () => {
  it('讀確認頁與否認必須是 control 脈絡：組織脈絡呼叫丟 42501', async () => {
    await expect(withTx({ kind: 'org', orgId: practice.orgId, partyId: practice.partyId }, (tx) => tx.query('SELECT * FROM registry.proxy_link_view($1, now())', [hash]))).rejects.toThrow(
      /沒有組織脈絡的 control 交易/,
    );
    await expect(withTx({ kind: 'org', orgId: practice.orgId }, (tx) => tx.query('SELECT * FROM registry.proxy_decline($1, now())', [hash]))).rejects.toThrow(
      /沒有組織脈絡的 control 交易/,
    );
  });

  it('確認必須在新屋主組織的脈絡：control 脈絡、與傳入 ID 不一致的脈絡都丟 42501', async () => {
    const args = (org: string, party: string) => [hash, org, party, newUlid(), newUlid(), 'proxy-notice-v1', 'proxy-statement-v1', 'a'.repeat(64)];
    const sql = 'SELECT * FROM registry.proxy_confirm_begin($1, $2, $3, $4, $5, $6, $7, $8, now())';
    await expect(control(sql, args(newUlid(), newUlid()))).rejects.toThrow(/新屋主組織的脈絡/);
    const org = newUlid();
    const party = newUlid();
    await expect(withTx({ kind: 'org', orgId: org, partyId: party, membership: 'joining' }, (tx) => tx.query(sql, args(newUlid(), party)))).rejects.toThrow(/新屋主組織的脈絡/);
    await expect(withTx({ kind: 'org', orgId: org, partyId: party, membership: 'joining' }, (tx) => tx.query(sql, args(org, newUlid())))).rejects.toThrow(/新屋主組織的脈絡/);
    await expect(withTx({ kind: 'org', orgId: org }, (tx) => tx.query(sql, args(org, party)))).rejects.toThrow(/新屋主組織的脈絡/);
  });

  it('確認的輸入形狀不對丟 22023，與碼是否有效無關', async () => {
    const org = newUlid();
    const party = newUlid();
    const call = (version: string, ua: string, code: string | null = hash) =>
      withTx({ kind: 'org', orgId: org, partyId: party, membership: 'joining' }, (tx) =>
        tx.query('SELECT * FROM registry.proxy_confirm_begin($1, $2, $3, $4, $5, $6, $7, $8, now())', [code, org, party, newUlid(), newUlid(), version, 'proxy-statement-v1', ua]),
      );
    await expect(call('bad version!', 'a'.repeat(64))).rejects.toThrow(/輸入格式不對/);
    await expect(call('proxy-notice-v1', 'A'.repeat(64))).rejects.toThrow(/輸入格式不對/);
    // 格式正確但碼無效：零列，什麼都不寫
    expect((await call('proxy-notice-v1', 'a'.repeat(64))).rows).toEqual([]);
    expect((await call('proxy-notice-v1', 'a'.repeat(64), 'not-a-hash')).rows).toEqual([]);
    expect(await ownerSideCounts(pk)).toMatchObject({ proxy_owners: 0 });
  });

  it('時間與資料庫時間相差超過 5 分鐘丟 22023：不能靠傳過去的時間讓失效的連結復活', async () => {
    await expect(control(`SELECT * FROM registry.proxy_link_view($1, now() - interval '10 minutes')`, [hash])).rejects.toThrow(/5 分鐘/);
    await expect(control(`SELECT * FROM registry.proxy_link_view($1, now() + interval '10 minutes')`, [hash])).rejects.toThrow(/5 分鐘/);
    await expect(control(`SELECT * FROM registry.proxy_decline($1, now() - interval '10 minutes')`, [hash])).rejects.toThrow(/5 分鐘/);
    expect(await control('SELECT * FROM registry.proxy_link_view($1, now())', [hash])).toEqual([]);
  });

  it('已存在的組織 ID 不能當成新屋主組織：屋主拿自己的脈絡呼叫確認，唯一鍵擋下，申請沒有被綁定', async () => {
    const p = await createProxy(practice);
    const owner = await ownerAccount(pk, 'wang@example.com');
    await expect(
      withTx({ kind: 'org', orgId: owner.orgId, partyId: owner.partyId }, (tx) =>
        tx.query('SELECT * FROM registry.proxy_confirm_begin($1, $2, $3, $4, $5, $6, $7, $8, now())', [
          hashProxyCode(p.code),
          owner.orgId,
          owner.partyId,
          newUlid(),
          newUlid(),
          'proxy-notice-v1',
          'proxy-statement-v1',
          'a'.repeat(64),
        ]),
      ),
    ).rejects.toThrow();
    const row = await requestRow(pk, p.id);
    expect(row.owner_org_id).toBeNull();
    expect(row.proxy_confirmed_at).toBeNull();
    expect(await ownerSideCounts(pk)).toMatchObject({ proxy_owners: 0 });
  });
});

describe('確認前讀謄本與記錄轉不成', () => {
  it('讀謄本位置必須是 control 脈絡；無效的碼零列；有效的碼回 key 與雜湊', async () => {
    const p = await createProxy(practice);
    await expect(withTx({ kind: 'org', orgId: practice.orgId, partyId: practice.partyId }, (tx) => tx.query('SELECT * FROM registry.proxy_confirm_peek($1, now())', [hash]))).rejects.toThrow(/control 交易/);
    expect(await control('SELECT * FROM registry.proxy_confirm_peek($1, now())', [hash])).toEqual([]);
    const rows = await control<{ object_key: string; sha256: string }>('SELECT * FROM registry.proxy_confirm_peek($1, now())', [hashProxyCode(p.code)]);
    expect(rows).toHaveLength(1);
    expect(rows[0].object_key).toContain(`registry-requests/${p.id}/`);
  });

  it('記錄轉不成只能在該代辦帳號的組織脈絡呼叫，寫一次，其餘情況丟 42501', async () => {
    const p = await createProxy(practice);
    const res = await postConfirm(
      new Request('http://localhost/x', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(confirmBody()) }) as never,
      codeCtx(p.code),
    );
    expect(res.status).toBe(200);
    const side = (await pk.registry<{ org_id: string; party_id: string }>('SELECT org_id, party_id FROM registry.proxy_owners'))[0];
    const sql = 'SELECT * FROM registry.proxy_record_forward_failure($1, now())';
    await expect(control(sql, [p.id])).rejects.toThrow(/代辦帳號的組織脈絡/);
    await expect(withTx({ kind: 'org', orgId: practice.orgId, partyId: practice.partyId }, (tx) => tx.query(sql, [p.id]))).rejects.toThrow(/代辦帳號的組織脈絡/);
    const owner = await ownerAccount(pk, 'wang@example.com');
    await expect(withTx({ kind: 'org', orgId: owner.orgId, partyId: owner.partyId }, (tx) => tx.query(sql, [p.id]))).rejects.toThrow(/代辦帳號的組織脈絡/);
    expect((await requestRow(pk, p.id)).proxy_forward_failed_at).toBeNull();
    const own = { kind: 'org' as const, orgId: side.org_id, partyId: side.party_id };
    expect((await withTx(own, (tx) => tx.query(sql, [p.id]))).rows).toHaveLength(1);
    expect((await withTx(own, (tx) => tx.query(sql, [p.id]))).rows).toHaveLength(0);
    expect((await requestRow(pk, p.id)).proxy_forward_failed_at).not.toBeNull();
  });
});

describe('業者端函式的脈絡守門', () => {
  it('建立函式：屋主組織與沒有組織脈絡都丟 42501', async () => {
    const owner = await ownerAccount(pk, 'wang@example.com');
    const sql = `SELECT * FROM registry.create_proxy_request($1, 'management', repeat('a', 64), '{"address":"x","anchor":{"key":{}}}'::jsonb, '王', now())`;
    await expect(withTx({ kind: 'org', orgId: owner.orgId, partyId: owner.partyId }, (tx) => tx.query(sql, [newUlid()]))).rejects.toThrow(FORBIDDEN);
    await expect(control(sql, [newUlid()])).rejects.toThrow(FORBIDDEN);
  });

  it('作廢、重發與讀進度：沒有組織脈絡與屋主組織都丟 42501', async () => {
    const owner = await ownerAccount(pk, 'wang@example.com');
    await expect(control('SELECT * FROM registry.revoke_proxy_link($1, now())', [newUlid()])).rejects.toThrow(FORBIDDEN);
    await expect(control('SELECT * FROM registry.reissue_proxy_link($1, repeat($2, 64), now())', [newUlid(), 'a'])).rejects.toThrow(FORBIDDEN);
    await expect(control('SELECT * FROM registry.proxy_requests_for_practice(NULL, now())')).rejects.toThrow(FORBIDDEN);
    await createProxy(practice);
    const asOwnerOrg = <T>(sql: string, params: unknown[] = []) => withTx({ kind: 'org', orgId: owner.orgId, partyId: owner.partyId }, (tx) => tx.query<T>(sql, params));
    await expect(asOwnerOrg('SELECT * FROM registry.proxy_requests_for_practice(NULL, now())')).rejects.toThrow(FORBIDDEN);
    await expect(asOwnerOrg('SELECT * FROM registry.revoke_proxy_link($1, now())', [newUlid()])).rejects.toThrow(FORBIDDEN);
    await expect(asOwnerOrg('SELECT * FROM registry.reissue_proxy_link($1, repeat($2, 64), now())', [newUlid(), 'a'])).rejects.toThrow(FORBIDDEN);
  });
});

// #1521 第 4 項：直接呼叫資料庫函式，不經 API，也擋下沒有謄本的重發與作廢。
describe('重發與作廢要先代傳謄本', () => {
  const asPracticeOrg = <T>(sql: string, params: unknown[] = []) =>
    withTx({ kind: 'org', orgId: practice.orgId, partyId: practice.partyId }, (tx) => tx.query<T>(sql, params)).then((r) => r.rows);

  it('沒有謄本：兩個函式都回 no_transcript，碼與作廢記號不變', async () => {
    const p = await createProxy(practice, { transcript: false });
    const before = await requestRow(pk, p.id);
    expect(await asPracticeOrg('SELECT outcome FROM registry.reissue_proxy_link($1, $2, now())', [p.id, hash])).toEqual([{ outcome: 'no_transcript' }]);
    expect(await asPracticeOrg('SELECT outcome FROM registry.revoke_proxy_link($1, now())', [p.id])).toEqual([{ outcome: 'no_transcript' }]);
    const after = await requestRow(pk, p.id);
    expect([after.code_hash, after.link_revoked_at]).toEqual([before.code_hash, before.link_revoked_at]);
  });

  it('有謄本：作廢一次回 revoked，再作廢回 already_revoked；重發回 reissued', async () => {
    const p = await createProxy(practice);
    expect(await asPracticeOrg('SELECT outcome FROM registry.revoke_proxy_link($1, now())', [p.id])).toEqual([{ outcome: 'revoked' }]);
    expect(await asPracticeOrg('SELECT outcome FROM registry.revoke_proxy_link($1, now())', [p.id])).toEqual([{ outcome: 'already_revoked' }]);
    expect(await asPracticeOrg('SELECT outcome FROM registry.reissue_proxy_link($1, $2, now())', [p.id, hash])).toEqual([{ outcome: 'reissued' }]);
  });
});

describe('資料表的約束', () => {
  it('一般申請不能有任何代辦欄位', async () => {
    const id = newUlid();
    await createProxy(practice); // 確保業別與實體存在
    const entity = (await pk.registry<{ id: string }>('SELECT id FROM registry.practice_entities LIMIT 1'))[0].id;
    await pk.kit.asOwner((db) =>
      db.query(
        `INSERT INTO registry.mandate_requests (id, kind, practice_org_id, entity_id, created_by_party_id, code_hash, created_at, link_expires_at)
         VALUES ($1, 'management', $2, $3, $4, repeat('b', 64), now(), now() + interval '7 days')`,
        [id, practice.orgId, entity, practice.partyId],
      ),
    );
    await expect(pk.kit.asOwner((db) => db.query(`UPDATE registry.mandate_requests SET link_revoked_at = now() WHERE id = $1`, [id]))).rejects.toThrow(/proxy_columns_only_for_proxy/);
  });

  it('屋主姓名只有一個鍵 name，不收別的欄位', async () => {
    const p = await createProxy(practice);
    for (const bad of [`'{"name":"王","email":"a@b.c"}'`, `'{"name":""}'`, `'{"name":1}'`, `'{}'`, `'[]'`]) {
      await expect(pk.kit.asOwner((db) => db.query(`UPDATE registry.mandate_requests SET proxy_owner = ${bad}::jsonb WHERE id = $1`, [p.id]))).rejects.toThrow(/proxy_owner_shape/);
    }
  });

  it('確認與否認不能並存，確認的四個欄位同有同無', async () => {
    const p = await createProxy(practice);
    await expect(pk.kit.asOwner((db) => db.query(`UPDATE registry.mandate_requests SET proxy_confirmed_at = now() WHERE id = $1`, [p.id]))).rejects.toThrow(/proxy_confirm_complete/);
    await expect(
      pk.kit.asOwner((db) =>
        db.query(
          `UPDATE registry.mandate_requests SET proxy_declined_at = now(), proxy_confirmed_at = now(), proxy_notice_version = 'v1', proxy_statement_version = 'v1', proxy_ua_sha256 = repeat('a', 64) WHERE id = $1`,
          [p.id],
        ),
      ),
    ).rejects.toThrow(/proxy_outcome_exclusive/);
  });

  it('app_rw 對代辦帳號對照表與申請表沒有任何權限', async () => {
    await expect(control('SELECT * FROM registry.proxy_owners')).rejects.toThrow(/permission denied/);
    await expect(control('SELECT proxy_owner FROM registry.mandate_requests')).rejects.toThrow(/permission denied/);
    await expect(control('INSERT INTO registry.proxy_owners (org_id, user_id, party_id, request_id) VALUES ($1, $1, $1, $1)', [newUlid()])).rejects.toThrow(/permission denied/);
  });
});
