// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest';
import { readRepoFile } from '@/lib/ui-structure/source-scan';
import type { PropertyOwnershipRoster } from '@/lib/types';
import { rereadRoster } from './co-owner-consent-api';

// 共有人同意區的「重新讀取」（#1216）：所有權部換新、重讀又失敗後，畫面還留著舊名單，按「重新讀取」必須真的再讀一次。

const stale = { ownership_type: 'common', printed_on: '2026-11-01', recorded: true, rows: [] } as unknown as PropertyOwnershipRoster;
const fresh = { ...stale, printed_on: '2026-12-01' } as PropertyOwnershipRoster;
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

afterEach(() => vi.unstubAllGlobals());

describe('rereadRoster', () => {
  it('畫面還留著舊名單時，重新讀取仍會打所有權部 API，讀到新的就換掉並清掉錯誤', async () => {
    const fetcher = vi.fn(async () => json(200, { data: fresh }));
    vi.stubGlobal('fetch', fetcher);
    expect(await rereadRoster('P1')).toEqual({ roster: fresh, failed: false });
    expect(fetcher).toHaveBeenCalledWith('/api/properties/P1/ownership-roster');
  });

  it('讀不到時回報失敗，不回傳名單（呼叫端留著舊的，已選的檔案與種類也不動）', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => json(500, {})));
    expect(await rereadRoster('P1')).toEqual({ roster: null, failed: true });
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('fetch failed'); }));
    expect(await rereadRoster('P1')).toEqual({ roster: null, failed: true });
  });

  it('畫面的「重新讀取」按鈕與上傳被擋下後的重讀走同一個函式，不只清掉錯誤', () => {
    const src = readRepoFile('src/components/case-detail/CaseCoOwnerConsent.tsx');
    expect(src).not.toContain('onClick={() => setRosterFailed(false)}');
    expect(src).toContain('onClick={() => void reread()}');
    expect(stale).toBeDefined();
  });
});
