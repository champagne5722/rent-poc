import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { pageMapFromTexts } from '@/lib/pdf-layout';
import { actAsContext, actAsError } from '@/lib/pg/route-test-kit';
import { Unauthenticated } from '@/lib/request-context';
import { GET } from './route';

// 展示站簽名框編輯器用的示範合約 PDF（#1536）：只給平台營運者，內容是假資料，不讀資料庫（這裡沒有準備資料庫）。

vi.mock('@/lib/current-request-context', async () => ({
  requestContext: (await import('@/lib/pg/route-test-kit')).stubRequestContext,
}));

const get = (query = '') => GET(new Request(`http://localhost/api/settings/design-system/sample-contract${query}`));
const ID = '01J00000000000000000000000';

async function textsOf(res: Response): Promise<string[]> {
  const doc = await getDocument({ data: new Uint8Array(await res.arrayBuffer()) }).promise;
  const texts: string[] = [];
  for (let i = 1; i <= doc.numPages; i++) texts.push(((await (await doc.getPage(i)).getTextContent()).items as { str?: string }[]).map((item) => item.str ?? '').join(''));
  return texts;
}

describe('權限：只有平台營運者', () => {
  it('沒登入是 401', async () => {
    actAsError(new Unauthenticated());
    expect((await get()).status).toBe(401);
  });

  it('組織的成員是 403', async () => {
    // 這個 route 不讀資料庫，不必準備成員資格
    actAsContext({ kind: 'org', orgId: ID, hasPracticeEntity: false, userId: ID, partyId: ID, role: 'admin', requestId: 'test' }, { member: false });
    const res = await get();
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: '只有平台營運者能開啟示範合約' });
  });
});

describe('示範合約', () => {
  beforeEach(() => actAsContext({ kind: 'operator', userId: ID, partyId: ID, requestId: 'test' }));

  it('是一份真的合約 PDF：有好幾頁，找得到簽名頁', async () => {
    const res = await get();
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('application/pdf');
    const texts = await textsOf(res);
    expect(texts.length).toBeGreaterThan(1);
    expect(texts[pageMapFromTexts(texts).signaturePage].replace(/\s/g, '')).toContain('立契約書人');
  });

  it('PDF 上標明是假資料，當事人是示範的名稱', async () => {
    const text = (await textsOf(await get())).join('').replace(/\s/g, '');
    expect(text).toContain('示範物件（假資料）');
    expect(text).toContain('示範出租人');
    expect(text).toContain('示範承租人');
    expect(text).toContain('這份合約是展示站的示範，內容都是假資料，不生效力');
  });

  it('資料很長的版本頁數比較多', async () => {
    const [normal, long] = [await textsOf(await get()), await textsOf(await get('?content=long'))];
    expect(long.length).toBeGreaterThan(normal.length);
  });
});
