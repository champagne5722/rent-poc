import { describe, expect, it } from 'vitest';
import { compareWithKnown, verdictOf, walkToEnd, type ExitOp } from './exit-walk-test-kit';

// 出口守門的走法本身的測試（#1720）：它不能把「狀態有變」當成出口。

interface Box {
  state: string;
}
const ok = () => new Response(null, { status: 200 });
const refused = (code: string) => new Response(JSON.stringify({ code }), { status: 409, headers: { 'content-type': 'application/json' } });
const move = (name: string, from: string, to: string, actor: ExitOp<Box>['actor'] = 'operator'): ExitOp<Box> => ({
  name,
  actor,
  run: async (b) => {
    if (b.state !== from) return refused('wrong_state');
    b.state = to;
    return ok();
  },
});
const walk = (state: string, ops: ExitOp<Box>[]) => walkToEnd({ subject: { state }, ops, snapshot: async (b) => b.state, endOf: (s) => (s === 'closed' ? '已結案' : null) });

describe('walkToEnd', () => {
  it('走到終態才算：一路走到已結案', async () => {
    const result = await walk('a', [move('甲', 'a', 'b'), move('乙', 'b', 'closed')]);
    expect(result).toMatchObject({ end: '已結案', path: [{ op: '甲' }, { op: '乙' }] });
    expect(verdictOf(result)).toBe('業者自己走到已結案');
  });

  it('兩格互跳不算出口：a 與 b 來回，報死路', async () => {
    const result = await walk('a', [move('去 b', 'a', 'b'), move('回 a', 'b', 'a')]);
    expect(result.end).toBeNull();
    expect(result.path.map((p) => p.op)).toEqual(['去 b']);
    expect(result.blocked).toContain('業者・回 a：200，回到走過的狀態');
    expect(verdictOf(result)).toBe('死路');
  });

  it('成功但狀態沒變不算一步', async () => {
    const result = await walk('a', [{ name: '空轉', actor: 'operator', run: async () => ok() }]);
    expect(result).toMatchObject({ end: null, path: [], blocked: ['業者・空轉：200，狀態沒有改變'] });
  });

  it('全部被擋：列出每個操作的狀態碼與代碼', async () => {
    const result = await walk('a', [move('只在 b 能做', 'b', 'closed')]);
    expect(result).toMatchObject({ end: null, blocked: ['業者・只在 b 能做：409 wrong_state'] });
  });

  it('業者的操作排前面：業者走得動時不換別人，走不動才換，路徑寫得出在等誰', async () => {
    const alone = await walk('a', [move('承租人確認', 'a', 'closed', 'tenant'), move('業者結案', 'a', 'closed')]);
    expect(verdictOf(alone)).toBe('業者自己走到已結案');
    const waiting = await walk('a', [move('承租人確認', 'a', 'b', 'tenant'), move('業者結案', 'b', 'closed')]);
    expect(waiting.path).toEqual([{ op: '承租人確認', actor: 'tenant' }, { op: '業者結案', actor: 'operator' }]);
    expect(verdictOf(waiting)).toBe('等承租人之後走到已結案');
  });

  it('最後手段排在所有人的一般操作之後：一般的路走得通就不用它，走不通才用，結論寫明用了它', async () => {
    const resort: ExitOp<Box> = { ...move('終止委託', 'a', 'closed'), lastResort: true };
    const normal = await walk('a', [resort, move('承租人確認', 'a', 'closed', 'tenant')]);
    expect(normal.path).toEqual([{ op: '承租人確認', actor: 'tenant' }]);
    expect(verdictOf(normal)).toBe('等承租人之後走到已結案');
    const forced = await walk('a', [resort, move('只在 b 能做', 'b', 'closed', 'tenant')]);
    expect(forced.path).toEqual([{ op: '終止委託', actor: 'operator', lastResort: true }]);
    expect(verdictOf(forced)).toBe('業者自己走到已結案（一般的流程走不動，靠最後手段：終止委託）');
  });

  it('不適用的操作（回 null）不列入被擋的清單', async () => {
    const result = await walk('a', [{ name: '不適用', actor: 'operator', run: async () => null }]);
    expect(result).toMatchObject({ end: null, blocked: [] });
  });

  it('一直有新狀態卻到不了終態：超過步數上限就停，報死路', async () => {
    let n = 0;
    const result = await walkToEnd({ subject: {}, ops: [{ name: '加一', actor: 'operator', run: async () => (n++, ok()) }], snapshot: async () => String(n), endOf: () => null, maxSteps: 5 });
    expect(result).toMatchObject({ end: null, blocked: ['超過 5 步還沒到終態'] });
  });
});

describe('compareWithKnown', () => {
  const dead = { end: null, path: [], blocked: ['業者・甲：409'], last: 'a' };
  const fine = { end: '已結案', path: [{ op: '甲', actor: 'operator' as const }], blocked: [], last: 'closed' };
  const known = [{ issue: 1594, why: '委託結束後沒有人能經手', match: (c: string) => c === 'x' }];

  it('沒登記的死路要報出來；登記過的不報', () => {
    const result = compareWithKnown([{ cell: 'x', label: 'x 格', walk: dead }, { cell: 'y', label: 'y 格', walk: dead }], known);
    expect(result.stale).toEqual([]);
    expect(result.unlisted).toHaveLength(1);
    expect(result.unlisted[0]).toContain('y 格');
  });

  it('登記了卻走得通：要求把它從清單拿掉', () => {
    const result = compareWithKnown([{ cell: 'x', label: 'x 格', walk: fine }], known);
    expect(result).toEqual({ unlisted: [], stale: ['x 格：登記為 #1594 的死路，現在業者自己走到已結案'] });
  });
});
