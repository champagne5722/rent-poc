// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import { assignBroker, disclosureFileProblem, uploadDisclosure } from './brokering-api';

// 經紀業者指派經紀人與上傳不動產說明書的請求（#1048）。權限與檔案檢查都在 API，這裡送出並把結果換成給使用者看的一句話。

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const pdf = (size = 10, name = '說明書.pdf', type = 'application/pdf') => new File([new Uint8Array(size).fill(1)], name, { type });

describe('assignBroker', () => {
  it('PUT 經紀人到委託租賃案件的租約，成功時回報已指派', async () => {
    const fetcher = vi.fn(async () => json(200, { data: { ok: true } }));
    const result = await assignBroker('C1', 'L1', 'E1', fetcher);
    expect(fetcher).toHaveBeenCalledWith('/api/cases/C1/brokering/L1/broker', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ employment_id: 'E1' }) });
    expect(result).toEqual({ ok: true, message: '已指派經紀人' });
  });

  it('API 擋下時原文交給畫面；沒有原因與網路中斷各有說明', async () => {
    expect(await assignBroker('C1', 'L1', 'E1', async () => json(409, { error: '租約已送簽，不能改派經紀人' }))).toEqual({ ok: false, message: '租約已送簽，不能改派經紀人' });
    expect(await assignBroker('C1', 'L1', 'E1', async () => new Response('x', { status: 500 }))).toEqual({ ok: false, message: '指派失敗，請再試一次' });
    expect(
      await assignBroker('C1', 'L1', 'E1', async () => {
        throw new TypeError('fetch failed');
      }),
    ).toEqual({ ok: false, message: '網路連線失敗，請檢查連線後再試' });
  });
});

describe('disclosureFileProblem', () => {
  it('沒選檔、不是 PDF、超過 10 MB 都寫出原因；合格回 null', () => {
    expect(disclosureFileProblem(null)).toBe('請選要上傳的不動產說明書');
    expect(disclosureFileProblem(pdf(0))).toBe('請選要上傳的不動產說明書');
    expect(disclosureFileProblem(pdf(10, 'a.docx', 'application/msword'))).toBe('不動產說明書只收 PDF');
    expect(disclosureFileProblem(pdf(10 * 1024 * 1024 + 1))).toBe('不動產說明書不得超過 10 MB');
    expect(disclosureFileProblem(pdf())).toBeNull();
    // 部分系統選 PDF 時檔案類型是空的：看副檔名
    expect(disclosureFileProblem(pdf(10, '說明書.PDF', ''))).toBeNull();
    expect(disclosureFileProblem(pdf(10, '說明書.docx', ''))).toBe('不動產說明書只收 PDF');
  });
});

describe('uploadDisclosure', () => {
  it('用 multipart 的 file 欄位 POST，成功時回報已上傳', async () => {
    const fetcher = vi.fn(async (_url: string, init?: RequestInit) => {
      expect((init?.body as FormData).get('file')).toBeInstanceOf(File);
      return json(201, { data: { ok: true } });
    });
    const result = await uploadDisclosure('C1', 'L1', pdf(), fetcher as unknown as typeof fetch);
    expect(fetcher.mock.calls[0][0]).toBe('/api/cases/C1/brokering/L1/disclosure');
    expect(fetcher.mock.calls[0][1]?.method).toBe('POST');
    expect(result).toEqual({ ok: true, message: '不動產說明書已上傳' });
  });

  it('檔案不合格時不送出；伺服器說讀不了時寫出原因', async () => {
    const fetcher = vi.fn();
    expect(await uploadDisclosure('C1', 'L1', pdf(10, 'a.txt', 'text/plain'), fetcher)).toEqual({ ok: false, message: '不動產說明書只收 PDF' });
    expect(fetcher).not.toHaveBeenCalled();
    expect(await uploadDisclosure('C1', 'L1', pdf(), async () => json(400, { error: '這份 PDF 讀不了' }))).toEqual({ ok: false, message: '這份 PDF 讀不了' });
    expect(await uploadDisclosure('C1', 'L1', pdf(), async () => new Response('x', { status: 500 }))).toEqual({ ok: false, message: '上傳失敗，請再試一次' });
  });
});
