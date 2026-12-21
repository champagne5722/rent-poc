// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import { addCoLessee, correctMemberEmail } from './members-api';

// 加入共同承租人的請求與回饋（#966）。打的是既有的 POST /api/cases/[id]/members，權限與檢查都在 API。

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

describe('addCoLessee', () => {
  it('送姓名與 email 到案件成員 API，成功時回報已加入', async () => {
    const fetcher = vi.fn(async () => json(201, { data: { partyId: 'P1' } }));
    const result = await addCoLessee('C1', { name: ' 張共同 ', email: 'co@example.com' }, fetcher);
    expect(fetcher).toHaveBeenCalledWith('/api/cases/C1/members', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: '張共同', email: 'co@example.com' }) });
    expect(result).toEqual({ ok: true, message: '已加入共同承租人' });
  });

  it('API 擋下時（例如已經在案件中），原文交給畫面', async () => {
    expect(await addCoLessee('C1', { name: '張', email: 'a@b.co' }, async () => json(409, { error: '這位共同承租人已經在案件中' }))).toEqual({ ok: false, message: '這位共同承租人已經在案件中' });
  });

  it('沒有原因時寫通用說明；網路中斷時寫連線失敗', async () => {
    expect(await addCoLessee('C1', { name: '張', email: 'a@b.co' }, async () => new Response('x', { status: 500 }))).toEqual({ ok: false, message: '加入失敗，請再試一次' });
    expect(
      await addCoLessee('C1', { name: '張', email: 'a@b.co' }, async () => {
        throw new TypeError('fetch failed');
      }),
    ).toEqual({ ok: false, message: '網路連線失敗，請檢查連線後再試' });
  });
});

describe('correctMemberEmail（#1051）', () => {
  it('送新的 email 到成員的 PATCH，成功時回報已更正', async () => {
    const fetcher = vi.fn(async () => json(200, { data: { partyId: 'P2' } }));
    const result = await correctMemberEmail('C1', 'M1', ' new@example.com ', fetcher);
    expect(fetcher).toHaveBeenCalledWith('/api/cases/C1/members/M1', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: 'new@example.com' }) });
    expect(result).toEqual({ ok: true, message: '已更正 Email' });
  });

  it('API 擋下時（與目前相同、已是成員），原文交給畫面', async () => {
    expect(await correctMemberEmail('C1', 'M1', 'a@b.co', async () => json(409, { error: '新的 email 與目前相同' }))).toEqual({ ok: false, message: '新的 email 與目前相同' });
  });

  it('沒有原因或網路中斷：寫通用說明', async () => {
    expect(await correctMemberEmail('C1', 'M1', 'a@b.co', async () => new Response('x', { status: 500 }))).toEqual({ ok: false, message: '更正失敗，請再試一次' });
    expect(
      await correctMemberEmail('C1', 'M1', 'a@b.co', async () => {
        throw new TypeError('fetch failed');
      }),
    ).toEqual({ ok: false, message: '網路連線失敗，請檢查連線後再試' });
  });
});
