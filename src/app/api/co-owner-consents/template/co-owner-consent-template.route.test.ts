import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { CONSENT_TEMPLATE_FILE_NAME } from '@/lib/co-owner-consent/template';
import { CURRENT_CONSENT_TEMPLATE_VERSION } from '@/lib/co-owner-consent/review';
import { actAs, actAsContext, actAsError, actAsParty, setupRouteDb, TEST_PARTY_ID, TEST_USER_ID, type RouteDb } from '@/lib/pg/route-test-kit';
import { Unauthenticated, type OrgRole } from '@/lib/request-context';
import { GET } from './route';

vi.mock('@/lib/current-request-context', async () => ({
  requestContext: (await import('@/lib/pg/route-test-kit')).stubRequestContext,
}));

// MIL-269：下載共有人同意書的平台範本。權限與上傳同意書相同（組織的 admin 與 staff），沒有個人資料，所以不分案件。

let kit: RouteDb;
beforeAll(async () => {
  kit = await setupRouteDb();
});
afterAll(() => kit.close());
beforeEach(async () => {
  await kit.reset();
});

function actAsRole(role: OrgRole): void {
  actAsContext({ kind: 'org', orgId: kit.orgA, hasPracticeEntity: false, userId: TEST_USER_ID, partyId: TEST_PARTY_ID, role, requestId: 'test' });
}

describe('GET /api/co-owner-consents/template', () => {
  it('admin 與 staff 下載到 PDF，檔名帶版本，不快取', async () => {
    for (const role of ['admin', 'staff'] as const) {
      actAsRole(role);
      const res = await GET();
      expect(res.status, role).toBe(200);
      expect(res.headers.get('content-type')).toBe('application/pdf');
      expect(res.headers.get('content-disposition')).toContain(encodeURIComponent(CONSENT_TEMPLATE_FILE_NAME(CURRENT_CONSENT_TEMPLATE_VERSION)));
      expect(res.headers.get('cache-control')).toBe('private, no-store');
      expect(res.headers.get('x-content-type-options')).toBe('nosniff');
      const bytes = new Uint8Array(await res.arrayBuffer());
      expect(new TextDecoder().decode(bytes.slice(0, 5))).toBe('%PDF-');
    }
  });

  it('PDF 的內容含範本版本', async () => {
    actAsRole('admin');
    const bytes = new Uint8Array(await (await GET()).arrayBuffer());
    const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
    const doc = await pdfjs.getDocument({ data: bytes }).promise;
    const content = await (await doc.getPage(1)).getTextContent();
    const text = (content.items as { str: string }[]).map((item) => item.str).join('');
    expect(text).toContain(`範本版本：${CURRENT_CONSENT_TEMPLATE_VERSION}`);
  });

  it('viewer 被拒（403）', async () => {
    actAsRole('viewer');
    expect((await GET()).status).toBe(403);
  });

  it('沒登入回 401，不是組織身分（承租人）回 403', async () => {
    actAsError(new Unauthenticated());
    expect((await GET()).status).toBe(401);
    actAsParty();
    expect((await GET()).status).toBe(403);
  });

  it('各組織拿到同一份範本，內容不隨組織變', async () => {
    actAs(kit.orgA);
    const a = new Uint8Array(await (await GET()).arrayBuffer());
    actAs(kit.orgB);
    const b = new Uint8Array(await (await GET()).arrayBuffer());
    expect(Buffer.compare(Buffer.from(a), Buffer.from(b))).toBe(0);
  });
});
