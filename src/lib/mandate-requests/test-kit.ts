import { NextRequest } from 'next/server';
import { expect } from 'vitest';
import { SESSION_COOKIE } from '../auth/config';
import { createTestAccount } from '../auth/test-accounts';
import { completeLogin, requestLoginCode, resolveRequestContext } from '../auth/login-flow';
import { createOwnerOrg, createPracticeOrg } from '../orgs/onboarding';
import { actAsContext, nextAnchorKey } from '../pg/route-test-kit';
import { newUlid } from '../pg/ulid';
import { advanceOwnership, verifyProperty, type OwnershipStage } from '../ownership/test-kit';
import { setupPracticeKit, type Account, type PracticeKit } from '../practice-entities/test-kit';

// MIL-206 的測試工具：真的 migration、PGlite 的 app_rw 連線、本機 FileStore、真實的登入流程。
// 業者的組織用 createPracticeOrg 建，業別用 app_owner 改成已驗證（營運者核對的流程由 MIL-109 的測試涵蓋）。
// 屋主用真實的 email 驗證碼登入，再用 createOwnerOrg 建組織。

export { setupPracticeKit, type Account, type PracticeKit };

export const T_BASE = new Date();

export async function verifyLicenses(pk: PracticeKit, orgId: string, kinds: readonly string[] = ['management', 'master_lease']): Promise<void> {
  await pk.kit.asOwner((db) =>
    db.query(
      `UPDATE registry.practice_licenses SET state = 'verified', updated_at = now()
        WHERE kind = ANY ($2::text[]) AND entity_id = (SELECT id FROM registry.practice_entities WHERE org_id = $1)`,
      [orgId, kinds],
    ),
  );
}

/**
 * 業者帳號是這家業者的成員，可以當當事人簽署人。簽署人的姓名要有核對來源（#1287）：給他一筆已驗證的證書與任職。
 * 證書種類用經紀營業員：不在管理人員與經紀人席位的候選清單，不改變既有測試的席位選項。
 */
export async function verifySignerName(pk: PracticeKit, orgId: string, partyId: string): Promise<void> {
  const serial = String(300000 + taxSeqNext());
  const key = `real_estate_sales_agent:112:北市地登:${serial}`;
  await pk.kit.asOwner(async (db) => {
    const id = newUlid();
    await db.query(
      `INSERT INTO registry.practitioners (id, party_id, certificate_kind, cert_year, cert_word, cert_serial, certificate_key, issued_on, valid_until, state)
       VALUES ($1, $2, 'real_estate_sales_agent', '112', '北市地登', $3, $4, '2024-03-01', '2036-03-01', 'verified')`,
      [id, partyId, serial, key],
    );
    await db.query(
      `INSERT INTO registry.practitioner_employments (id, practitioner_id, certificate_key, certificate_kind, entity_id, state, started_on)
       VALUES ($1, $2, $3, 'real_estate_sales_agent', (SELECT id FROM registry.practice_entities WHERE org_id = $4), 'verified', '2026-01-01')`,
      [newUlid(), id, key, orgId],
    );
  });
}

let taxSeq = 0;
let signerSeq = 0;
const taxSeqNext = (): number => ++signerSeq;

/**
 * 用真的 email 驗證碼流程登入，時間用現在。route 用 new Date() 判斷 session 有沒有到期，
 * 所以 claim 這類讀 session cookie 的 route，測試的 session 必須是現在建的（PracticeKit.login 用固定的過去時間）。
 */
export async function loginNow(pk: PracticeKit, email: string): Promise<{ token: string }> {
  const deps = { now: new Date(), secret: 'test-secret', mailer: pk.mailer, env: { PLATFORM_OPERATOR_EMAILS: 'ops@example.com' } };
  await createTestAccount(email, deps);
  const sent = await requestLoginCode(email, deps);
  if (sent.status !== 'sent') throw new Error(`寄驗證碼失敗：${sent.status}`);
  const code = pk.mailer.sent.at(-1)!.text.match(/\d{6}/)![0];
  const result = await completeLogin(email, code, deps);
  if (result.status !== 'ok') throw new Error('登入失敗');
  return { token: result.token };
}

/** 業者帳號：一個執業主體組織，指定的業別已驗證。taxId 每次不同，同一個測試可建多家業者。 */
export async function verifiedPractice(
  pk: PracticeKit,
  email: string,
  options: { kinds?: readonly string[]; verified?: readonly string[]; name?: string } = {},
): Promise<Account> {
  const kinds = options.kinds ?? ['management', 'master_lease'];
  taxSeq += 1;
  const { token } = await loginNow(pk, email);
  const created = await createPracticeOrg(
    token,
    { name: options.name ?? `安心代管有限公司${taxSeq}`, taxId: String(10000000 + taxSeq), entityType: 'company', kinds },
    { now: new Date() },
  );
  if (created.status !== 'ok') throw new Error(`建執業主體組織失敗：${JSON.stringify(created)}`);
  const rc = await resolveRequestContext(token, new Date(), 'test');
  if (rc.kind !== 'org') throw new Error('建完組織後應該是組織身分');
  await verifyLicenses(pk, rc.orgId, options.verified ?? kinds);
  await verifySignerName(pk, rc.orgId, rc.partyId);
  return { token, orgId: rc.orgId, hasPracticeEntity: rc.hasPracticeEntity, role: rc.role, userId: rc.userId, partyId: rc.partyId };
}

export interface OwnerAccount {
  token: string;
  orgId: string;
  partyId: string;
  userId: string;
  email: string;
}

/** 屋主帳號：登入後建屋主的組織。 */
export async function ownerAccount(pk: PracticeKit, email: string, name = '王先生'): Promise<OwnerAccount> {
  const { token } = await loginNow(pk, email);
  const result = await createOwnerOrg(token, { name }, { now: new Date() });
  if (result.status !== 'ok') throw new Error(`建屋主組織失敗：${JSON.stringify(result)}`);
  const rc = await resolveRequestContext(token, new Date(), 'test');
  if (rc.kind !== 'org') throw new Error('建完組織後應該是組織身分');
  return { token, orgId: rc.orgId, partyId: rc.partyId, userId: rc.userId, email };
}

/**
 * 屋主登錄的物件，推到指定的核對狀態（預設已核對，也就是物件成立）。MIL-224 之後，屋主要等物件成立才能送出申請，
 * 送出的測試先用這個讓物件成立。走正式的謄本送件與營運者判定（ownership/test-kit.ts），不直接寫節點。
 */
export async function establishProperty(
  pk: PracticeKit,
  owner: { orgId: string; partyId: string },
  propertyId: string,
  stage: OwnershipStage = 'verified',
): Promise<void> {
  if (stage === 'verified') await verifyProperty(pk.kit, propertyId, { orgId: owner.orgId, partyId: owner.partyId });
  else await advanceOwnership(pk.kit, propertyId, stage, { orgId: owner.orgId, partyId: owner.partyId });
}

/** 讓 route 看到的請求脈絡是這個帳號。 */
export function actAsAccount(account: { orgId: string; partyId: string; userId: string }, orgKind: 'owner' | 'practice', role: 'admin' | 'staff' | 'viewer' = 'admin'): void {
  actAsContext({ kind: 'org', orgId: account.orgId, hasPracticeEntity: orgKind === 'practice', userId: account.userId, partyId: account.partyId, role, requestId: 'test' });
}

export const json = (res: Response) => res.json() as Promise<Record<string, any>>; // eslint-disable-line @typescript-eslint/no-explicit-any

export const jsonRequest = (url: string, method: string, body?: unknown, headers: Record<string, string> = {}) =>
  new NextRequest(`http://localhost${url}`, {
    method,
    body: body === undefined ? undefined : JSON.stringify(body),
    headers,
  });

export const cookieOf = (token: string): Record<string, string> => ({ cookie: `${SESSION_COOKIE}=${token}` });

/** 代填資料的範例：真實的縣市、鄉鎮市區、段小段（臺北市大安區 龍泉 一），建號每次不同。 */
export function sampleDraft(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    name: '大安區溫馨兩房',
    address: '台北市大安區和平東路二段 100 號 3 樓',
    anchor: { key: nextAnchorKey() },
    ...overrides,
  };
}

export function expectSameResponse(a: { status: number; text: string; headers: Record<string, string> }, b: typeof a): void {
  expect(a.status).toBe(b.status);
  expect(a.text).toBe(b.text);
  expect(a.headers).toEqual(b.headers);
}

/** 把回應壓成可逐位元比對的形狀：狀態碼、本文原文、標頭。 */
export async function snapshot(res: Response): Promise<{ status: number; text: string; headers: Record<string, string> }> {
  const headers: Record<string, string> = {};
  res.headers.forEach((value, key) => {
    headers[key] = value;
  });
  return { status: res.status, text: await res.text(), headers };
}
