import { readFileSync } from 'node:fs';
import path from 'node:path';
import { NextRequest } from 'next/server';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { POST as postTranscript } from '@/app/api/mandate-requests/[id]/transcript/route';
import { DEMO_TRANSCRIPT_BYTES } from '../demo-seed/mock-data/seed/properties';
import { actAsAccount, setupPracticeKit, verifiedPractice, type Account, type PracticeKit } from '../mandate-requests/test-kit';
import { advanceOwnership } from '../ownership/test-kit';
import { confirmRequest } from '../proxy-requests/proxy-management-kit';
import { createProxy, idCtx, PDF } from '../proxy-requests/test-kit';
import { withTx } from './database';

// #1286 migration 0461 的代辦帳號路徑：代辦申請的送件人是平台產生的代辦帳號（不是種子帳號），
// 所以 0461 改看「代辦申請由種子帳號建立」。這條路徑同樣要求謄本檔是種子那一份，
// 用種子帳號建的代辦申請、但業者代傳的是自己的謄本檔時，不改。

vi.mock('@/lib/current-request-context', async () => ({
  requestContext: (await import('@/lib/pg/route-test-kit')).stubRequestContext,
}));
const holder = vi.hoisted(() => ({ store: undefined as import('@/lib/file-store').FileStore | undefined }));
vi.mock('@/lib/file-store', async (importOriginal) => {
  const original = await importOriginal<typeof import('@/lib/file-store')>();
  return { ...original, getFileStore: (...args: Parameters<typeof original.getFileStore>) => holder.store ?? original.getFileStore(...args) };
});

const MIGRATION = readFileSync(path.join(process.cwd(), 'db/migrations/0461_demo_owner_full_names.sql'), 'utf8');

let pk: PracticeKit;
beforeAll(async () => {
  pk = await setupPracticeKit();
  holder.store = pk.store;
}, 60_000);
afterAll(() => pk.close());

let practice: Account;
beforeEach(async () => {
  await pk.reset();
  // 示範種子的業者帳號
  practice = await verifiedPractice(pk, 'c.admin@example.com');
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

/** 業者代傳謄本：舊種子的遮罩姓名，檔案內容由參數決定。 */
async function upload(id: string, bytes: Uint8Array): Promise<void> {
  const form = new FormData();
  form.set('claimed_owner', '林○萱');
  form.set('acquired_at', '2020-01-01');
  form.set('file', new File([bytes as BlobPart], '謄本.pdf', { type: 'application/pdf' }));
  actAsAccount(practice, 'practice');
  const res = await postTranscript(new NextRequest('http://localhost/x', { method: 'POST', body: form }), idCtx(id));
  expect(res.status).toBe(201);
}

/** 代辦申請走到屋主確認、營運者核對通過。回代辦帳號那一方與它的租賃單位。 */
async function verifiedProxyUnit(bytes: Uint8Array): Promise<{ orgId: string; partyId: string; unitId: string }> {
  const p = await createProxy(practice, { transcript: false });
  await upload(p.id, bytes);
  expect((await confirmRequest(p.code)).status).toBe(200);
  const side = (await pk.registry<{ org_id: string; party_id: string }>('SELECT org_id, party_id FROM registry.proxy_owners WHERE request_id = $1', [p.id]))[0];
  const ctx = { kind: 'org', orgId: side.org_id, partyId: side.party_id } as const;
  const property = (await withTx(ctx, (tx) => tx.query<{ id: string; rental_unit_id: string }>('SELECT id, rental_unit_id FROM org.properties'))).rows[0];
  await advanceOwnership(pk.kit, property.id, 'verified', { orgId: side.org_id, partyId: side.party_id });
  return { orgId: side.org_id, partyId: side.party_id, unitId: property.rental_unit_id };
}

const namesOf = (unit: { orgId: string; partyId: string; unitId: string }) =>
  withTx({ kind: 'org', orgId: unit.orgId, partyId: unit.partyId }, async (tx) =>
    (await tx.query<{ owner_name: string }>('SELECT owner_name FROM registry.unit_owner_names($1)', [unit.unitId])).rows.map((r) => r.owner_name),
  );
const runMigration = () => pk.kit.asOwner((db) => db.exec(MIGRATION));

describe('0461：代辦帳號的示範送件', () => {
  it('種子帳號建的代辦申請、種子的謄本檔：改成完整的假姓名', async () => {
    const unit = await verifiedProxyUnit(DEMO_TRANSCRIPT_BYTES);
    expect(await namesOf(unit)).toEqual(['林○萱']);
    await runMigration();
    expect(await namesOf(unit)).toEqual(['林雅萱']);
  });

  it('種子帳號建的代辦申請、但謄本檔不是種子那一份：不改', async () => {
    const unit = await verifiedProxyUnit(PDF);
    await runMigration();
    expect(await namesOf(unit)).toEqual(['林○萱']);
  });
});
