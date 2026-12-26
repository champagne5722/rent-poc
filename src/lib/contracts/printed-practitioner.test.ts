import { NextRequest } from 'next/server';
import fs from 'node:fs';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { GET as getPdf } from '@/app/api/contracts/[id]/pdf/route';
import { GET as getPractitioners, PUT as putPractitioners } from '@/app/api/contracts/[id]/practitioners/route';
import { GET as getRecords } from '@/app/api/contracts/[id]/signature-records/route';
import { seedAnotherPractitioner } from '@/lib/case-store/entry-test-kit';
import { DATA_DIR } from '@/lib/db';
import { pageText, readPdfItems, squash } from '@/lib/pdf-text-kit';
import { callAs } from '@/lib/pg/concurrent-route-test-kit';
import { pgliteDriver } from '@/lib/pg/drivers';
import { setupRouteDb, type RouteDb } from '@/lib/pg/route-test-kit';
import type { SignatureRecordDetail } from '@/lib/signature-records/types';
import { useAbandonKit, type Draft, type DraftKind } from './abandon-sending-suite';

// 送簽後席位換人，合約 PDF 的簽署欄印誰（#1679）。席位屬於案件：簽署中的那一份不能改派，但是能在同一件案件較早的草稿改派。
// 建立、送簽、改派與產生 PDF 都從使用者的入口（route）走。

vi.mock('@/lib/db', async (importOriginal) => {
  const os = await import('node:os');
  const fsMod = await import('node:fs');
  const pathMod = await import('node:path');
  return { ...(await importOriginal<typeof import('@/lib/db')>()), DATA_DIR: fsMod.mkdtempSync(pathMod.join(os.tmpdir(), 'printed-practitioner-')) };
});
vi.mock('@/lib/current-request-context', async () => ({
  requestContext: (await import('@/lib/pg/concurrent-route-test-kit')).callerRequestContext,
}));
vi.mock('@/lib/signing-module/mock-adapter', async (importOriginal) =>
  (await import('@/app/api/contracts/create-task-hook-test-kit')).withCreateTaskHook(await importOriginal<typeof import('@/lib/signing-module/mock-adapter')>()),
);
vi.mock('@/lib/signing-module/paper-adapter', async (importOriginal) =>
  (await import('@/app/api/contracts/create-task-hook-test-kit')).withPaperCreateTaskHook(await importOriginal<typeof import('@/lib/signing-module/paper-adapter')>()),
);

afterAll(() => fs.rmSync(DATA_DIR, { recursive: true, force: true }));

const MANAGER = { first: '路由測試帳號', second: '第二位經理' };
const BROKER = { first: '周經紀', second: '第二位經紀' };
const KINDS: readonly { name: string; kind: DraftKind; people: typeof MANAGER }[] = [
  { name: '委託管理', kind: 'management', people: MANAGER },
  { name: '委託租賃', kind: 'letting_mandate', people: BROKER },
  { name: '包租', kind: 'master_lease', people: MANAGER },
  { name: '轉租', kind: 'sublease', people: MANAGER },
];

const params = (d: Draft) => ({ params: Promise.resolve({ id: d.contractId }) });
const req = (method: string, payload?: unknown, query = '') => new NextRequest(`http://localhost/api/x${query}`, { method, body: payload === undefined ? undefined : JSON.stringify(payload) });
async function ok<T>(d: Draft, call: () => Promise<Response>): Promise<T> {
  const res = await callAs(d.host, call);
  expect(res.status, await res.clone().text()).toBe(200);
  return ((await res.json()) as { data: T }).data;
}

/** 畫面讀到的簽署欄執業人員姓名。 */
const printedNames = async (d: Draft) =>
  Object.values((await ok<{ printed: Record<string, { name: string }> }>(d, () => getPractitioners(req('GET', undefined, '?only=printed'), params(d)))).printed).map((p) => p.name);

async function pdfText(d: Draft): Promise<string> {
  const res = await callAs(d.host, () => getPdf(req('GET'), params(d)));
  expect(res.status, res.status === 200 ? '' : await res.clone().text()).toBe(200);
  return squash((await readPdfItems(new Uint8Array(await res.arrayBuffer()))).map(pageText).join(''));
}

async function reassign(d: Draft, name: string): Promise<void> {
  type Seat = { ruleId: string; entities: { id: string; practitioners: { id: string; name: string }[]; partySigners: { id: string }[] }[] };
  const { options } = await ok<{ options: { seats: Seat[] } }>(d, () => getPractitioners(req('GET'), params(d)));
  const seat = options.seats[0];
  const entity = seat.entities[0];
  const assignments = [{ slot: seat.ruleId, entityId: entity.id, practitionerId: entity.practitioners.find((p) => p.name === name)!.id, partySignerId: entity.partySigners[0].id }];
  await ok(d, () => putPractitioners(req('PUT', { assignments }), params(d)));
}

const signerOf = async (d: Draft) => (await ok<SignatureRecordDetail[]>(d, () => getRecords(req('GET'), params(d)))).map(({ signer }) => ({ name: signer.name, status: signer.status }));

describe('送簽後席位換人，簽署欄印送簽當時的人', () => {
  const s = useAbandonKit(async () => {
    const kit = await setupRouteDb();
    await kit.reset();
    return { kit, driver: await kit.asOwner(async (db) => pgliteDriver(db)), close: () => kit.close() };
  });
  beforeAll(async () => {
    const kit = s.db.kit as RouteDb;
    await seedAnotherPractitioner(kit, { orgId: kit.orgA, kind: 'rental_housing_manager', name: MANAGER.second, email: 'second-manager@example.com', serial: '000002' });
    await seedAnotherPractitioner(kit, { orgId: kit.orgA, kind: 'real_estate_broker', name: BROKER.second, email: 'second-broker@example.com', serial: '000002' });
  });

  describe.each(KINDS)('$name', ({ kind, people }) => {
    it.each(['online', 'paper'] as const)('%s：簽署中的 PDF 和送簽時相同，草稿印席位上的新的人，任務仍由送簽當時的人簽', async (method) => {
      const source = await s.d.withdrawn(kind, 'online');
      const [older, current] = [await s.d.copy(source), await s.d.copy(source)];
      const draftText = await pdfText(current);
      expect(draftText).toContain(people.first);
      expect(await s.d.send(current, { method })).toMatchObject({ status: 200 });
      const atSend = await pdfText(current);

      await reassign(older, people.second);
      expect(await printedNames(older)).toEqual([people.second]);
      expect(await pdfText(older)).toContain(people.second);

      expect(await pdfText(current)).toBe(atSend);
      expect(atSend).not.toContain(people.second);
      expect(await printedNames(current)).toEqual([people.first]);
      expect(await signerOf(current)).toEqual([{ name: people.first, status: 'pending' }]);

      if (method === 'online') {
        expect(await s.d.advance(current, 'completed')).toMatchObject({ status: 200 });
        expect(await signerOf(current)).toEqual([{ name: people.first, status: 'signed' }]);
      } else {
        expect(await s.d.withdraw(current)).toMatchObject({ status: 200 });
      }
      // 簽完與撤回之後也一樣
      expect(await pdfText(current)).toContain(people.first);
      expect(await pdfText(current)).not.toContain(people.second);
    }, 60_000);
  });
});
