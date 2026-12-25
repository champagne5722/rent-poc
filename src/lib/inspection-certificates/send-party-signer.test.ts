import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { withTx } from '../pg/database';
import { actAs, setupRouteDb, TEST_PARTY_ID, type RouteDb } from '../pg/route-test-kit';
import type { OrgTx } from '../pg/with-tx';
import { createSeedPracticeRegistry, type PracticeRegistryResolution } from '../practice-registry';
import { evaluateCertificateSend, loadCertificateSendFacts } from './send';
import { generateCertificate } from './service';
import { seedCertificateCase } from './test-kit';

// 已完成的轉租合約之後送點交證明時，業者那一方的當事人簽署人怎麼判定（#1287 審查的必改 3）。
// 合約是 #1287 之前完成的：甲方欄位是簽署人的名字（王建國），沒有簽署人姓名（terms.partyA.signatoryName）。
// 簽署人不要求持證（ADR-0018 決議 2），所以簽署人的證書之後過期也不影響。資料庫是 PGlite。

const SEND_AT = '2026-11-09T12:00:00+08:00';
const seedRegistry = createSeedPracticeRegistry({ today: () => '2026-11-09' });
const seed: PracticeRegistryResolution = { available: true, registry: seedRegistry };

vi.mock('@/lib/current-request-context', async () => ({
  requestContext: (await import('@/lib/pg/route-test-kit')).stubRequestContext,
}));

let kit: RouteDb;
beforeAll(async () => {
  kit = await setupRouteDb();
});
afterAll(() => kit.close());
beforeEach(async () => {
  await kit.reset();
  actAs(kit.orgA);
});

const inA = <T,>(fn: (tx: OrgTx) => Promise<T>) => withTx({ kind: 'org', orgId: kit.orgA }, fn);

async function oldSubleaseFacts() {
  const seeded = await seedCertificateCase(kit, { variant: 'sublease', landlord: { name: '王建國', email: 'wang.jianguo@beichen.example.com' } });
  const generated = await inA((tx) => generateCertificate(tx, { caseId: seeded.caseId, inspectionId: seeded.recordId, actorPartyId: TEST_PARTY_ID, now: SEND_AT }));
  if (!generated.ok) throw new Error(generated.reason);
  const loaded = await inA((tx) => loadCertificateSendFacts(tx, generated.certificate));
  if (!loaded.ok) throw new Error(loaded.reason);
  return loaded.facts;
}

const chosen = (partySignerId: string) => ({ entityId: 'org-pe-beichen', practitionerId: 'pr-chen', partySignerId });
const codesOf = (evaluation: Awaited<ReturnType<typeof evaluateCertificateSend>>) => (evaluation.ok ? [] : evaluation.reasons.map((r) => r.code));

describe('#1287 之前完成的轉租合約送點交證明', () => {
  it('選合約上的那位簽署人：可送簽，簽署人是他本人', async () => {
    const evaluation = await evaluateCertificateSend(await oldSubleaseFacts(), chosen('ps-wang'), seed, SEND_AT);
    expect(codesOf(evaluation)).toEqual([]);
    expect(evaluation.ok && evaluation.signers.map((s) => s.name)).toContain('王建國');
  });

  it('簽署人沒有任何已驗證的證書（例如證書之後過期）：照樣可送簽', async () => {
    // 登錄裡查不到王建國持證的紀錄
    const noCredential: PracticeRegistryResolution = {
      available: true,
      registry: { ...seedRegistry, listPractitioners: async (entityId, query) => (await seedRegistry.listPractitioners(entityId, query)).filter((p) => p.partyId !== 'party-ps-wang') },
    };
    expect(codesOf(await evaluateCertificateSend(await oldSubleaseFacts(), chosen('ps-wang'), noCredential, SEND_AT))).toEqual([]);
  });

  it('改選合約以外的人當簽署人：被擋下（與 #1287 之前相同，點交證明的簽署人必須是合約上的那一位）', async () => {
    expect(codesOf(await evaluateCertificateSend(await oldSubleaseFacts(), chosen('ps-li'), seed, SEND_AT))).toEqual(['party_signer_mismatch']);
  });
});
