import { NextRequest } from 'next/server';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { GET as getContract, PUT as putContract } from '@/app/api/contracts/[id]/route';
import { GET as getMandateItems, PUT as putMandateItems } from '@/app/api/contracts/[id]/mandate-items/route';
import { GET as getPractitioners, PUT as putPractitioners } from '@/app/api/contracts/[id]/practitioners/route';
import { POST as send } from '@/app/api/contracts/[id]/send/route';
import { statusAnnexPageMap } from '@/lib/status-annex/server';
import { getContract as loadContract } from '../contracts';
import { getMandateItems as loadMandateItems } from '../mandate-schedule/repository';
import { actAsAccount, json, verifiedPractice, setupPracticeKit, type Account, type PracticeKit } from '../mandate-requests/test-kit';
import { withTx } from '../pg/database';
import { defaultManagementStatusAnnex } from '../status-annex';
import type { SignatureField } from '../types';
import { proxyManagementDraft } from './proxy-management-kit';
import { OWNER_CONTACT, idCtx } from './test-kit';

// MIL-265：代辦申請走委託管理時，合約送得出去。
// 屋主在確認頁自己填戶籍地址、通訊地址與聯絡電話。這三項沒有人能登入填寫，業者也不能代填。
// 確認時存在申請上，擬約與送簽前由平台帶入合約欄位（與本人登入填寫的同一個欄位 mandatorContact）。送簽前的檢查不變。
// 全程是真實的 route 與排程，不植入任何節點。

vi.mock('@/lib/current-request-context', async () => ({
  requestContext: (await import('@/lib/pg/route-test-kit')).stubRequestContext,
}));
const holder = vi.hoisted(() => ({ store: undefined as import('@/lib/file-store').FileStore | undefined }));
vi.mock('@/lib/file-store', async (importOriginal) => {
  const original = await importOriginal<typeof import('@/lib/file-store')>();
  return { ...original, getFileStore: (...args: Parameters<typeof original.getFileStore>) => holder.store ?? original.getFileStore(...args) };
});
let pk: PracticeKit;

beforeAll(async () => {
  vi.stubEnv('PRACTICE_REGISTRY', 'live');
  pk = await setupPracticeKit();
  holder.store = pk.store;
}, 60_000);
afterAll(async () => {
  vi.unstubAllEnvs();
  await pk.close();
});

let practice: Account;
beforeEach(async () => {
  await pk.reset();
  practice = await verifiedPractice(pk, 'practice-a@example.com');
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

const ctx = idCtx;
const req = (method: string, payload?: unknown) => new NextRequest('http://localhost/api/x', { method, body: payload === undefined ? undefined : JSON.stringify(payload) });

/** 業者擬約：指派人員、勾選委託範圍、填業者要填的欄位、補上簽署區域。委託人的三項不在這裡填。 */
async function practiceDrafts(contractId: string): Promise<void> {
  actAsAccount(practice, 'practice');
  const items = (await json(await getMandateItems(req('GET'), ctx(contractId)))).data.items as Array<{ propertyId: string }>;
  const unitId = items[0].propertyId;
  expect((await putMandateItems(req('PUT', { items: [{ propertyId: unitId, scopes: ['repair', 'handover'] }] }), ctx(contractId))).status).toBe(200);
  const preview = (await json(await getPractitioners(req('GET'), ctx(contractId)))).data;
  const seat = preview.options.seats.find((s: { ruleId: string }) => s.ruleId.endsWith('.practitioner'));
  const entity = seat.entities[0];
  const assigned = await putPractitioners(
    req('PUT', { assignments: [{ slot: seat.ruleId, entityId: entity.id, practitionerId: entity.practitioners[0].id, partySignerId: entity.partySigners[0].id }] }),
    ctx(contractId),
  );
  expect({ status: assigned.status, body: assigned.status === 200 ? null : await assigned.clone().json() }).toEqual({ status: 200, body: null });
  const fields = {
    termStart: '2026-12-01',
    termEnd: '2027-11-30',
    feeMode: 'rent_percentage',
    feeValue: 8,
    mandatary: { representative: '陳代表', registeredAddress: '台北市信義區某路 2 號', phone: '0223456789' },
    manager: { mailingAddress: '台北市信義區某路 2 號', phone: '0223456789' },
    managementTerms: { feePeriodMonths: 1, feePayDay: 5, feePayMethods: ['other'], feeOtherNote: '現金給付', dunningDays: 7, optionalItems: [], reviewDays: 3 },
    units: { [unitId]: { hasEncumbrance: false, hasSeizure: false, range: 'whole' } },
    statusAnnex: { ...defaultManagementStatusAnnex(), rows: defaultManagementStatusAnnex().rows.map((row) => ({ ...row, status: 'normal' as const })) },
  };
  expect((await putContract(req('PUT', { fields }), ctx(contractId))).status).toBe(200);
  // 簽署區域：每個席位在本文有框，專任管理人員在附件頁也有框
  const pages = await withTx({ kind: 'org', orgId: practice.orgId, partyId: practice.partyId }, async (tx) => {
    const c = await loadContract(tx, contractId);
    return statusAnnexPageMap(c!, await loadMandateItems(tx, contractId));
  });
  const box = (slot: string, signer: SignatureField['signer'], page: number, n: number): SignatureField => ({ id: `${slot}-${page}-${n}`, signer, slot, page, x: 0.1 + n * 0.2, y: 0.8, w: 0.18, h: 0.08 });
  const signatureFields: SignatureField[] = [
    box('management.managed.party_a', 'party_a', pages!.signaturePage, 0),
    box('management.managed.practitioner', 'practitioner', pages!.signaturePage, 1),
    box('management.managed.party_b', 'party_b', pages!.signaturePage, 2),
    box('management.managed.practitioner', 'practitioner', pages!.statusAnnexPage!, 1),
  ];
  expect((await putContract(req('PUT', { signature_fields: signatureFields }), ctx(contractId))).status).toBe(200);
}

describe('代辦申請走委託管理：屋主在確認頁填三項，合約送簽通過', () => {
  it('屋主確認時填了三項：擬約後紙本送簽通過（送簽前的檢查不變）', async () => {
    const { contractId } = await proxyManagementDraft(pk, practice);
    await practiceDrafts(contractId);

    actAsAccount(practice, 'practice');
    const sent = await send(req('POST', { method: 'paper' }), ctx(contractId));
    expect({ status: sent.status, body: sent.status === 200 ? null : await sent.clone().json() }).toEqual({ status: 200, body: null });
    // 與本人登入填寫相同的欄位：fields.mandatorContact
    const after = (await json(await getContract(req('GET'), ctx(contractId)))).data;
    expect(after.status).not.toBe('draft');
    expect(after.fields.mandatorContact).toEqual(OWNER_CONTACT);
  }, 60_000);
});
