// @vitest-environment node
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { INSPECTION_TEXT, inspectionErrorText, createBlockedCode, MOVE_OUT_TEXT, moveOutActionErrorText, REEVALUATE_MISSING_TEXT } from '@/lib/labels/inspection-labels';
import type { SettlingPrerequisite } from '@/lib/tenancy-records';
import { addDemandNotice, cancelMoveOut, createInspection, deemComplete, listInspections, reevaluateMoveOut, startMoveOut } from './inspection-api';

// 退租點交的 API 呼叫、錯誤碼對照，與畫面文字的守門測試（MIL-136 畫面段）。

const CASE_ID = '01HZ0000000000000000000001';
const REC_ID = '01HZ0000000000000000000020';

function mockFetch(status: number, body: unknown) {
  const fn = vi.fn(async () => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } }));
  vi.stubGlobal('fetch', fn);
  return fn;
}

afterEach(() => vi.unstubAllGlobals());

describe('API 呼叫', () => {
  it('列出：回 data 與 meta.canWrite', async () => {
    mockFetch(200, { data: [], meta: { canWrite: false } });
    expect(await listInspections(CASE_ID)).toEqual({ ok: true, data: [], meta: { canWrite: false } });
  });

  it('建立退租點交：POST，body 是 { kind: move_out }', async () => {
    const fn = mockFetch(201, { data: { record: { id: REC_ID } } });
    await createInspection(CASE_ID, 'move_out');
    const [url, init] = fn.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(`/api/cases/${CASE_ID}/inspections`);
    expect(JSON.parse(init.body as string)).toEqual({ kind: 'move_out' });
  });

  it('建立退租點交失敗：already_exists 用退租點交的說法', async () => {
    mockFetch(409, { error: '伺服器訊息', code: 'already_exists' });
    const result = await createInspection(CASE_ID, 'move_out');
    expect(result).toMatchObject({ ok: false, status: 409, code: 'already_exists', message: '這個案件已經有退租點交了。' });
  });

  it('發起退租：POST /move-out', async () => {
    const fn = mockFetch(200, { data: { state: 'move_out' } });
    expect(await startMoveOut(CASE_ID)).toEqual({ ok: true, data: { state: 'move_out' } });
    const [url, init] = fn.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(`/api/cases/${CASE_ID}/move-out`);
    expect(init.method).toBe('POST');
  });

  it('發起退租帶結束原因：本文是 JSON，回應帶 subleaseNotice（#1038）', async () => {
    const notice = { deadline: '2026-12-25', subleaseCaseIds: ['S1'], total: 1 };
    const fn = mockFetch(200, { data: { state: 'move_out', subleaseNotice: notice } });
    const body = { endReason: 'early_termination' as const, terminationDate: '2026-12-31', reason: '屋主收回', terminatedByLessor: true, knownOn: '2026-12-20' };
    expect(await startMoveOut(CASE_ID, body)).toEqual({ ok: true, data: { state: 'move_out', subleaseNotice: notice } });
    const [, init] = fn.mock.calls[0] as unknown as [string, RequestInit];
    expect(init.method).toBe('POST');
    expect(JSON.parse(init.body as string)).toEqual(body);
    expect((init.headers as Record<string, string>)['Content-Type']).toBe('application/json');
  });

  it('發起退租：終止日不在租期內時用伺服器的訊息', async () => {
    mockFetch(400, { error: '終止日不得早於租期開始，也不得晚於租期結束', code: 'out_of_term' });
    expect(await startMoveOut(CASE_ID, { endReason: 'early_termination', terminationDate: '2030-01-01', reason: 'x' })).toMatchObject({
      ok: false,
      status: 400,
      code: 'out_of_term',
      message: '終止日不得早於租期開始，也不得晚於租期結束',
    });
  });

  it('取消退租：POST /move-out/cancel；已確認或視為完成時回 inspection_submitted，顯示伺服器訊息（R10）', async () => {
    const fn = mockFetch(409, { error: '伺服器訊息', code: 'inspection_submitted' });
    const result = await cancelMoveOut(CASE_ID);
    expect((fn.mock.calls[0] as unknown as [string])[0]).toBe(`/api/cases/${CASE_ID}/move-out/cancel`);
    expect(result).toMatchObject({ ok: false, code: 'inspection_submitted', message: '伺服器訊息' });
  });

  it('重新檢查（#1720）：POST /move-out/reevaluate；成立時回 settling 與走哪一條路', async () => {
    const fn = mockFetch(200, { data: { state: 'settling', via: 'both_confirmed' } });
    const result = await reevaluateMoveOut(CASE_ID);
    const [url, init] = fn.mock.calls[0] as unknown as [string, RequestInit];
    expect([url, init.method]).toEqual([`/api/cases/${CASE_ID}/move-out/reevaluate`, 'POST']);
    expect(result).toEqual({ ok: true, data: { state: 'settling', via: 'both_confirmed' } });
  });

  it('重新檢查前提不足：訊息寫明缺什麼、誰要做什麼，不只說「不能」', async () => {
    mockFetch(409, { error: '退租點交還沒完成，案件還不能進結算中', code: 'prerequisites_missing', missing: 'certificate_incomplete' });
    const cert = await reevaluateMoveOut(CASE_ID);
    expect(cert).toMatchObject({ ok: false, status: 409, code: 'prerequisites_missing' });
    if (!cert.ok) expect(cert.message).toBe(`${MOVE_OUT_TEXT.reevaluateMissingLead}${REEVALUATE_MISSING_TEXT.certificate_incomplete}`);

    mockFetch(409, { error: 'x', code: 'prerequisites_missing', missing: 'lessor_unconfirmed,lessee_unconfirmed' });
    const both = await reevaluateMoveOut(CASE_ID);
    if (both.ok) throw new Error('預期被擋下');
    expect(both.message).toContain('請先送出');
    expect(both.message).toContain('承租人還沒有全部確認');
  });

  it('重新檢查：認不得的缺項代碼用伺服器的訊息；網路失敗回通用文字；案件已不在退租中回 404', async () => {
    mockFetch(409, { error: '伺服器訊息', code: 'prerequisites_missing', missing: 'something_new' });
    expect(await reevaluateMoveOut(CASE_ID)).toMatchObject({ ok: false, message: '伺服器訊息' });
    vi.stubGlobal('fetch', vi.fn(async () => Promise.reject(new Error('offline'))));
    expect(await reevaluateMoveOut(CASE_ID)).toMatchObject({ ok: false, status: 0, message: INSPECTION_TEXT.genericError });
    mockFetch(404, { error: '案件不存在' });
    expect(await reevaluateMoveOut(CASE_ID)).toMatchObject({ ok: false, status: 404, message: '案件不存在' });
  });

  it('每一種缺項都有說明文字（和伺服器的 SettlingPrerequisite 逐一對上）', () => {
    const codes: SettlingPrerequisite[] = ['move_out_record_missing', 'lessor_unconfirmed', 'lessee_unconfirmed', 'certificate_incomplete'];
    expect(Object.keys(REEVALUATE_MISSING_TEXT).sort()).toEqual([...codes].sort());
  });

  it('發起退租失敗：wrong_state 說案件必須在生效中，不寫成建立入住點交', async () => {
    mockFetch(409, { error: 'x', code: 'wrong_state' });
    const result = await startMoveOut(CASE_ID);
    expect(result).toMatchObject({ ok: false });
    if (!result.ok) {
      expect(result.message).toContain('才能發起退租');
      expect(result.message).not.toContain('入住點交');
    }
  });

  it('記催告：POST /demand-notices，body 照原樣，回 view 與 noticeId', async () => {
    const fn = mockFetch(201, { data: { view: { record: { id: REC_ID } }, noticeId: 'N1' } });
    const body = { noticedOn: '2026-11-28', deadlineOn: '2026-12-10', method: 'email' as const, content: '請會同點交' };
    const result = await addDemandNotice(CASE_ID, REC_ID, body);
    const [url, init] = fn.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(`/api/cases/${CASE_ID}/inspections/${REC_ID}/demand-notices`);
    expect(init.method).toBe('POST');
    expect(JSON.parse(init.body as string)).toEqual(body);
    expect(result).toMatchObject({ ok: true, data: { noticeId: 'N1' } });
  });

  it('標記視為完成：POST /deem-complete，沒有 body', async () => {
    const fn = mockFetch(200, { data: { view: {}, noticeId: 'N1', caseAdvanced: true } });
    await deemComplete(CASE_ID, REC_ID);
    const [url, init] = fn.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(`/api/cases/${CASE_ID}/inspections/${REC_ID}/deem-complete`);
    expect(init.method).toBe('POST');
    expect(init.body).toBeUndefined();
  });

  it('標記視為完成失敗：deadline_not_passed 帶伺服器回的所定期限日期', async () => {
    mockFetch(409, { error: '催告的所定期限（2026-12-05）還沒屆至，期限過了之後才能標記視為完成', code: 'deadline_not_passed' });
    const result = await deemComplete(CASE_ID, REC_ID);
    expect(result).toMatchObject({ ok: false, code: 'deadline_not_passed' });
    if (!result.ok) expect(result.message).toContain('2026-12-05');
  });

  it('網路失敗：status 是 0，用通用文字', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Promise.reject(new Error('offline'))));
    expect(await startMoveOut(CASE_ID)).toEqual({ ok: false, status: 0, code: null, message: INSPECTION_TEXT.genericError });
  });
});

describe('錯誤碼對照', () => {
  it.each([
    ['not_in_move_out', '案件必須在退租中'],
    ['not_move_out', '只有退租點交'],
    ['noticed_in_future', '催告日不得晚於今天'],
    ['deadline_not_in_future', '所定期限必須在今天之後'],
    ['no_demand_notice', '還沒有催告'],
    ['already_confirmed', '全部承租人已經確認'],
    ['invalid_transition', '必須已經送出'],
  ])('%s 有對照文字', (code, fragment) => {
    expect(inspectionErrorText(code, null, 'move_out')).toContain(fragment);
  });

  it('deadline_not_passed：有伺服器訊息時帶日期，沒有時用通用說明', () => {
    expect(inspectionErrorText('deadline_not_passed', '催告的所定期限（2026-12-05）還沒屆至')).toContain('2026-12-05');
    expect(inspectionErrorText('deadline_not_passed', null)).toContain('還沒屆至');
  });

  it('代管業者被擋時沿用「目前無法操作」', () => {
    expect(INSPECTION_TEXT.unavailable).toBe('目前無法操作');
  });

  it('kind_not_supported 的文字不再寫「目前只能建立入住點交」', () => {
    expect(inspectionErrorText('kind_not_supported')).not.toContain('目前只能建立入住點交');
  });

  it('同一個碼，入住與退租各用自己的說法', () => {
    expect(inspectionErrorText('already_exists', null, 'move_in')).toContain('入住點交');
    expect(inspectionErrorText('already_exists', null, 'move_out')).toContain('退租點交');
  });

  it('不認得的碼：用伺服器訊息，沒有訊息用通用文字', () => {
    expect(inspectionErrorText('weird', '伺服器訊息')).toBe('伺服器訊息');
    expect(inspectionErrorText('weird')).toBe(INSPECTION_TEXT.genericError);
    expect(moveOutActionErrorText('cancel', 'weird')).toBe(INSPECTION_TEXT.genericError);
  });

  it('退租點交要案件在退租中才能建立', () => {
    expect(createBlockedCode('lease', 'move_out', 'move_out')).toBeNull();
    expect(createBlockedCode('lease', 'active', 'move_out')).toBe('not_in_move_out');
    expect(createBlockedCode('management', 'move_out', 'move_out')).toBe('not_applicable');
    expect(createBlockedCode('lease', 'active')).toBeNull();
  });
});

// 守門：這一段的畫面字串不得有自動確認或自動視為完成的說法（條例第 12 條第 1 項只寫「相當期限」，平台不判斷）。
// 照 inspection-records/reminders.test.ts 的做法：掃文字來源。
describe('畫面字串守門', () => {
  const FORBIDDEN = /天後視為|自動視為|逾期視為|自動確認|逾期確認|幾天後/;
  const root = join(__dirname, '..', '..', '..');
  const files = [
    ...readdirSync(__dirname)
      .filter((name) => /\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name))
      .map((name) => join(__dirname, name)),
    join(root, 'src/lib/labels/inspection-labels.ts'),
  ];

  it('有掃到畫面檔', () => {
    expect(files.length).toBeGreaterThan(10);
  });

  it.each(files.map((f) => [f.slice(root.length + 1), f] as const))('%s 沒有自動確認或自動視為完成的說法', (_name, file) => {
    // 註解與守門文字不算畫面字串：只看含中文的字串與 JSX 文字，略過整行註解
    const offending = readFileSync(file, 'utf8')
      .split('\n')
      .filter((line) => !/^\s*(\/\/|\*|\/\*)/.test(line))
      .filter((line) => FORBIDDEN.test(line));
    expect(offending).toEqual([]);
  });

  it('文字常數沒有天數加視為', () => {
    const all = JSON.stringify([INSPECTION_TEXT, MOVE_OUT_TEXT.deemConfirmBody, MOVE_OUT_TEXT.deemedTitle, MOVE_OUT_TEXT.deemedDetail, MOVE_OUT_TEXT.demandDeadlineHint]);
    expect(all).not.toMatch(/\d+\s*(天|日)[^。]{0,8}視為/);
    expect(all).not.toMatch(FORBIDDEN);
  });

  it('確認文字寫明平台不判斷期限是否相當、標記後不能撤銷', () => {
    expect(MOVE_OUT_TEXT.deemConfirmBody).toContain('平台不判斷所定期限是否相當');
    expect(MOVE_OUT_TEXT.deemConfirmBody).toContain('標記後不能撤銷');
  });
});
