import { NextRequest } from 'next/server';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { POST as copyRoute } from '@/app/api/contracts/[id]/copy/route';
import { PUT as putContract } from '@/app/api/contracts/[id]/route';
import { POST as createContractRoute } from '@/app/api/contracts/route';
import { POST as createProperty } from '@/app/api/properties/route';
import { GET as listInquiries } from '@/app/api/inquiries/route';
import { POST as publish } from '@/app/api/listings/[id]/publish/route';
import { POST as createListing } from '@/app/api/properties/[id]/listing/route';
import { POST as submitInquiry } from '@/app/api/rent/listings/[id]/inquiries/route';
import { INQUIRY_NOTICE_VERSION } from '@/lib/inquiries';
import { createVerifiedProperty, verifyProperty } from '@/lib/ownership/test-kit';
import { actAs, actAsContext, nextAnchorKey, setupRouteDb, TEST_PARTY_ID, TEST_USER_ID, type RouteDb } from '@/lib/pg/route-test-kit';
import { newUlid } from '@/lib/pg/ulid';
import { loadContractDoc } from './load';

vi.mock('@/lib/current-request-context', async () => ({
  requestContext: (await import('@/lib/pg/route-test-kit')).stubRequestContext,
}));

// 文件頁的資料載入（#914）：讀真實的資料庫（PGlite），看得到的範圍由授權與列層級安全決定。

let kit: RouteDb;
beforeAll(async () => {
  kit = await setupRouteDb();
});
afterAll(() => kit.close());
beforeEach(async () => {
  await kit.reset();
  actAs(kit.orgA);
});

async function newDraft(): Promise<{ contractId: string; caseId: string }> {
  const property = await createProperty(
    new NextRequest('http://localhost/api/properties', {
      method: 'POST',
      body: JSON.stringify({ name: '大安區溫馨兩房', address: '台北市大安區某路 1 號', default_rent: 20000, anchor: { key: nextAnchorKey() } }),
    }),
  );
  const propertyId = ((await property.json()) as { data: { id: string } }).data.id;
  await verifyProperty(kit, propertyId);
  const res = await createContractRoute(new NextRequest('http://localhost/api/contracts', { method: 'POST', body: JSON.stringify({ property_id: propertyId, case_kind: 'lease' }) }));
  const { data } = (await res.json()) as { data: { id: string; case_id: string } };
  return { contractId: data.id, caseId: data.case_id };
}

describe('loadContractDoc', () => {
  it('自己組織的草稿合約：網址 id 是合約的 ID，掛在所屬案件底下', async () => {
    const { contractId, caseId } = await newDraft();
    const result = await loadContractDoc(contractId);
    expect(result.kind).toBe('ok');
    if (result.kind !== 'ok') return;
    expect(result.doc).toMatchObject({
      id: contractId,
      caseId,
      caseTitle: expect.stringContaining('大安區'),
      caseKind: 'lease',
      caseName: '租賃案件',
      documentName: '住宅租賃契約書',
      statusLabel: '草稿',
      host: 'A 組織',
      signing: [],
      nextStep: { headline: '草稿，還沒送簽', owner: 'A 組織' },
    });
    expect(result.doc.parties.map((p) => p.title)).toEqual(['出租人', '承租人']);
    expect(result.doc.history.map((h) => h.label)).toEqual(['建立合約']);
    expect(result.doc.signingRecord.downloadable).toBe(false);
  });

  it('簽署之後的狀態與歷程讀得出來；文件頁沒有任何改寫入口', async () => {
    const { contractId } = await newDraft();
    // 資料庫只收目前時間前後 5 分鐘內的時間（#856），所以事件用現在的時間
    const completedAt = new Date();
    await kit.asOwner(async (db) => {
      await db.query(`SELECT set_config('app.org_id', $1, false)`, [kit.orgA]);
      await db.query(`UPDATE org.contracts SET status = 'completed' WHERE id = $1`, [contractId]);
      await db.query(
        `INSERT INTO org.contract_events (id, org_id, contract_id, type, actor, created_at) VALUES ($1, $2, $3, 'completed', 'system', $4)`,
        [newUlid(), kit.orgA, contractId, completedAt.toISOString()],
      );
    });
    const result = await loadContractDoc(contractId);
    if (result.kind !== 'ok') throw new Error('應該讀得到');
    expect(result.doc.statusLabel).toBe('已完成');
    expect(result.doc.nextStep.tone).toBe('success');
    expect(result.doc.signingRecord.downloadable).toBe(true);
    expect(result.doc.history.map((h) => h.label)).toEqual(['建立合約', '簽署完成']);
    expect(result.doc.history.at(-1)?.on).toBe(new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Taipei' }).format(completedAt));
  });

  it('別的組織的合約、不存在的合約、格式錯誤的 id，對外同一個結果', async () => {
    const { contractId } = await newDraft();
    actAs(kit.orgB);
    expect(await loadContractDoc(contractId)).toEqual({ kind: 'not_found' });
    expect(await loadContractDoc(newUlid())).toEqual({ kind: 'not_found' });
    expect(await loadContractDoc('L-05b')).toEqual({ kind: 'not_found' });
  });

  it('不是組織身分的使用者讀不到', async () => {
    const { contractId } = await newDraft();
    actAsContext({ kind: 'tenant', requestId: 'test', userId: TEST_USER_ID, partyId: TEST_PARTY_ID } as never);
    expect(await loadContractDoc(contractId)).toEqual({ kind: 'forbidden' });
  });

  it('沒有案件的舊合約回 no_case，由頁面改用舊版', async () => {
    const { contractId } = await newDraft();
    await kit.asOwner(async (db) => {
      await db.query(`SELECT set_config('app.org_id', $1, false)`, [kit.orgA]);
      await db.query(`UPDATE org.contracts SET case_id = NULL WHERE id = $1`, [contractId]);
    });
    expect(await loadContractDoc(contractId)).toEqual({ kind: 'no_case' });
  });

  it('從刊登的詢問擬出來的合約，連到那筆刊登', async () => {
    const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
    const req = (payload?: unknown) => new NextRequest('http://localhost/x', { method: 'POST', body: payload === undefined ? undefined : JSON.stringify(payload) });
    const propertyId = await createVerifiedProperty(kit);
    const listingId = ((await (await createListing(req({ title: '大安區套房', rent: 18000, deposit: 36000, marked_lat: 25.0337, marked_lng: 121.5434 }), ctx(propertyId))).json()) as { data: { id: string } }).data.id;
    await publish(req(), ctx(listingId));
    await submitInquiry(
      req({ name: '小林', phone: '0912-345-678', email: 'lin@example.com', viewing_note: '平日晚上', message: '可以養貓嗎', consent: true, notice_version: INQUIRY_NOTICE_VERSION }),
      ctx(listingId),
    );
    const inquiryId = ((await (await listInquiries()).json()) as { data: { id: string }[] }).data[0].id;
    const res = await createContractRoute(new NextRequest('http://localhost/api/contracts', { method: 'POST', body: JSON.stringify({ property_id: propertyId, case_kind: 'lease', inquiry_id: inquiryId }) }));
    const contractId = ((await res.json()) as { data: { id: string } }).data.id;
    const result = await loadContractDoc(contractId);
    if (result.kind !== 'ok') throw new Error('應該讀得到');
    expect(result.doc.listingId).toBe(listingId);
    expect(result.doc.listing).toBe('刊登中');
    // 沒有從詢問擬出來的合約沒有刊登
    const other = await newDraft();
    const plain = await loadContractDoc(other.contractId);
    expect(plain.kind === 'ok' && plain.doc.listingId).toBeNull();
  });

  it('操作區：草稿有繼續編輯與預覽 PDF；唯讀的只有預覽（#941、#949）', async () => {
    const { contractId } = await newDraft();
    const admin = await loadContractDoc(contractId);
    expect(admin.kind === 'ok' && admin.doc.actions).toEqual(['edit', 'preview_pdf']);
    actAsContext({ kind: 'org', orgId: kit.orgA, hasPracticeEntity: false, userId: TEST_USER_ID, partyId: TEST_PARTY_ID, role: 'viewer', requestId: 'test' });
    const viewer = await loadContractDoc(contractId);
    expect(viewer.kind === 'ok' && viewer.doc.actions).toEqual(['preview_pdf']);
  });

  describe('送簽前還差：還沒選、線上、紙本（#1137）', () => {
    const planOf = async (method: 'online' | 'paper' | null) => {
      const { contractId } = await newDraft();
      if (method) {
        const saved = await putContract(new NextRequest('http://localhost/x', { method: 'PUT', body: JSON.stringify({ signing_method: method }) }), { params: Promise.resolve({ id: contractId }) });
        expect(saved.status).toBe(200);
      }
      const result = await loadContractDoc(contractId);
      if (result.kind !== 'ok') throw new Error('應該讀得到');
      return { contractId, actions: result.doc.actions, plan: result.doc.sendPlan! };
    };
    const ONLINE_ONLY = /簽署區域|交付|審閱/;

    it('還沒選：第一項是選簽署方式，連到續編頁的簽署區；不列簽名框與交付日；沒有送簽', async () => {
      const { contractId, actions, plan } = await planOf(null);
      expect(actions).not.toContain('send');
      expect(plan.method).toBeNull();
      expect(plan.blockers[0]).toBe('選簽署方式');
      expect(plan.links?.[0]).toBe(`/contracts/${contractId}/edit#signature-area`);
      expect(plan.blockers.length).toBeGreaterThan(1);
      expect(plan.blockers.join('|')).not.toMatch(ONLINE_ONLY);
    });

    it('選了線上：沒有選簽署方式，列出簽名框與交付日', async () => {
      const { plan } = await planOf('online');
      expect(plan.method).toBe('online');
      expect(plan.blockers).not.toContain('選簽署方式');
      expect(plan.blockers.join('|')).toMatch(/簽署區域/);
      expect(plan.blockers.join('|')).toMatch(/交付/);
    });

    it('選了紙本：沒有選簽署方式，也不列簽名框與交付日', async () => {
      const { plan } = await planOf('paper');
      expect(plan.method).toBe('paper');
      expect(plan.blockers).not.toContain('選簽署方式');
      expect(plan.blockers.join('|')).not.toMatch(ONLINE_ONLY);
    });
  });

  it('操作區：已完成的合約出現下載已簽 PDF，不出現繼續編輯（案件狀態不影響寫入權限的判斷）', async () => {
    const { contractId } = await newDraft();
    await kit.asOwner(async (db) => {
      await db.query(`SELECT set_config('app.org_id', $1, false)`, [kit.orgA]);
      await db.query(`UPDATE org.contracts SET status = 'completed' WHERE id = $1`, [contractId]);
    });
    const result = await loadContractDoc(contractId);
    if (result.kind !== 'ok') throw new Error('應該讀得到');
    expect(result.doc.actions).toContain('signed_pdf');
    expect(result.doc.actions).toContain('preview_pdf');
    expect(result.doc.actions).not.toContain('edit');
  });
  describe('衍生鏈與操作區（#943，ADR-0006）', () => {
    const setStatus = (contractId: string, status: string) =>
      kit.asOwner(async (db) => {
        await db.query(`SELECT set_config('app.org_id', $1, false)`, [kit.orgA]);
        await db.query(`UPDATE org.contracts SET status = $2 WHERE id = $1`, [contractId, status]);
      });
    const copyOf = async (id: string) => ((await (await copyRoute(new NextRequest('http://localhost/x', { method: 'POST' }), { params: Promise.resolve({ id }) })).json()) as { data: { id: string } }).data.id;
    const docOf = async (id: string) => {
      const r = await loadContractDoc(id);
      if (r.kind !== 'ok') throw new Error('應該讀得到');
      return r.doc;
    };

    it('撤回後複製：來源頁連到新草稿，新草稿頁連回來源；兩頁都有各自的操作', async () => {
      const { contractId } = await newDraft();
      await setStatus(contractId, 'voided');
      const newId = await copyOf(contractId);
      const source = await docOf(contractId);
      const draft = await docOf(newId);
      expect(source.derivedContracts).toEqual([{ id: newId, statusLabel: '草稿' }]);
      expect(source.derivedFromId).toBeNull();
      expect(source.actions).toEqual(['copy', 'preview_pdf']);
      expect(draft.derivedFromId).toBe(contractId);
      expect(draft.derivedContracts).toEqual([]);
      expect(draft.actions).toEqual(['edit', 'preview_pdf']);
    });

    it('拒簽後複製：兩頁都不顯示衍生關聯', async () => {
      const { contractId } = await newDraft();
      await setStatus(contractId, 'declined');
      const newId = await copyOf(contractId);
      const source = await docOf(contractId);
      const draft = await docOf(newId);
      expect(source.derivedContracts).toEqual([]);
      expect(source.derivedFromId).toBeNull();
      expect(draft.derivedFromId).toBeNull();
      expect(draft.derivedFrom).toBeNull();
      expect(source.actions).toContain('copy');
    });

    it('簽署中有撤回；案件成員與 viewer 看不到撤回與複製', async () => {
      const { contractId } = await newDraft();
      await setStatus(contractId, 'awaiting_tenant');
      expect((await docOf(contractId)).actions).toContain('void');
      await setStatus(contractId, 'voided');
      actAsContext({ kind: 'org', orgId: kit.orgA, hasPracticeEntity: false, userId: TEST_USER_ID, partyId: TEST_PARTY_ID, role: 'viewer', requestId: 'test' });
      expect((await docOf(contractId)).actions).toEqual(['preview_pdf']);
      await setStatus(contractId, 'awaiting_tenant');
      expect((await docOf(contractId)).actions).toEqual(['preview_pdf']);
    });
  });
});
