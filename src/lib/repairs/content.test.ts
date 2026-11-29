import { describe, expect, it } from 'vitest';
import { newUlid } from '../pg/ulid';
import { decideRepairTransition } from '../tenancy-records';
import { checkDetailsConsistency, parseDetailsPatch, parseForwardInput, parseNoteBody, parseReportInput, parseTransition } from './content';

// 修繕輸入的驗證（MIL-133）。純函式。平台只記錄：這裡沒有任何「期限是否相當」或「費用該由誰負擔」的判斷。

describe('parseReportInput：報修', () => {
  it('承租人報修：只收內容、部位與設備附件列序號', () => {
    const parsed = parseReportInput({ description: ' 冷氣不冷 ', location: '主臥', annexRowNo: 2 }, false);
    expect(parsed).toEqual({
      ok: true,
      value: { description: '冷氣不冷', location: '主臥', annexRowNo: 2, channel: 'platform', reportedOn: null, reporterPartyId: null },
    });
  });

  it('承租人報修不得指定管道、報修日與報修人', () => {
    for (const field of [{ channel: 'phone' }, { reportedOn: '2026-11-01' }, { reporterPartyId: newUlid() }]) {
      const parsed = parseReportInput({ description: 'x', ...field }, false);
      expect(parsed.ok, JSON.stringify(field)).toBe(false);
    }
  });

  it('出租方登錄：能指定管道、報修日與報修人', () => {
    const reporter = newUlid();
    const parsed = parseReportInput({ description: '漏水', channel: 'phone', reportedOn: '2026-11-20', reporterPartyId: reporter }, true);
    expect(parsed).toMatchObject({ ok: true, value: { channel: 'phone', reportedOn: '2026-11-20', reporterPartyId: reporter, annexRowNo: null, location: '' } });
  });

  it.each([
    ['內容空白', { description: '   ' }],
    ['內容不是文字', { description: 3 }],
    ['內容太長', { description: 'a'.repeat(2001) }],
    ['部位太長', { description: 'x', location: 'a'.repeat(101) }],
    ['列序號是負數', { description: 'x', annexRowNo: -1 }],
    ['列序號不是整數', { description: 'x', annexRowNo: 1.5 }],
    ['不認得的欄位', { description: 'x', state: 'completed' }],
  ])('拒絕：%s', (_label, body) => {
    expect(parseReportInput(body, false).ok).toBe(false);
  });

  it('出租方登錄：日期必須存在，管道必須是清單內的值，報修人必須是 ULID', () => {
    expect(parseReportInput({ description: 'x', reportedOn: '2026-02-30' }, true).ok).toBe(false);
    expect(parseReportInput({ description: 'x', channel: 'fax' }, true).ok).toBe(false);
    expect(parseReportInput({ description: 'x', reporterPartyId: 'abc' }, true).ok).toBe(false);
  });

  it('請求本文必須是物件', () => {
    for (const body of [null, 'x', 3, [], undefined]) expect(parseReportInput(body, true).ok).toBe(false);
  });
});

describe('parseForwardInput：已轉知屋主', () => {
  it('只有內容是必填，其餘用預設', () => {
    expect(parseForwardInput({ description: '房客說水龍頭漏水' })).toEqual({
      ok: true,
      value: {
        description: '房客說水龍頭漏水',
        relatedRecordId: null,
        reportedOn: null,
        reporterPartyId: null,
        channel: 'platform',
        lessorNotifiedOn: null,
        lessorNotifiedVia: null,
        lessorRespondedOn: null,
        lessorResponse: '',
      },
    });
  });

  it('收轉知日、方式、屋主回覆日與回覆內容', () => {
    const related = newUlid();
    const parsed = parseForwardInput({
      description: '漏水',
      relatedRecordId: related,
      lessorNotifiedOn: '2026-11-21',
      lessorNotifiedVia: 'phone',
      lessorRespondedOn: '2026-11-22',
      lessorResponse: '屋主說下週找師傅',
    });
    expect(parsed).toMatchObject({ ok: true, value: { relatedRecordId: related, lessorNotifiedOn: '2026-11-21', lessorNotifiedVia: 'phone', lessorRespondedOn: '2026-11-22' } });
  });

  it.each([
    ['缺內容', {}],
    ['關聯 ID 不是 ULID', { description: 'x', relatedRecordId: 'nope' }],
    ['轉知日不存在', { description: 'x', lessorNotifiedOn: '2026-13-01' }],
    ['轉知方式不在清單', { description: 'x', lessorNotifiedVia: 'pigeon' }],
    ['不認得的欄位', { description: 'x', state: 'completed' }],
  ])('拒絕：%s', (_label, body) => {
    expect(parseForwardInput(body).ok).toBe(false);
  });
});

describe('parseDetailsPatch：處理過程的欄位', () => {
  it('收日期、方式、依據與文字，null 代表清掉', () => {
    const parsed = parseDetailsPatch({
      liabilityBasis: 'annex_item',
      lessorNotifiedOn: '2026-11-20',
      lessorNotifiedVia: 'email',
      demandOn: '2026-11-22',
      demandVia: 'registered_letter',
      demandDeadline: '2026-12-06',
      lessorResponse: '已收到',
      impactScope: '浴室不能使用',
      impactFrom: '2026-11-20',
      impactTo: null,
      lesseeTerminatedOn: null,
    });
    expect(parsed).toMatchObject({ ok: true, value: { liabilityBasis: 'annex_item', demandDeadline: '2026-12-06', impactTo: null, lesseeTerminatedOn: null } });
  });

  it('報修內容、報修人、狀態、費用都不是能修改的欄位', () => {
    for (const field of ['description', 'location', 'reporterPartyId', 'annexRow', 'annexRowNo', 'state', 'cost', 'payer', 'reportedOn']) {
      expect(parseDetailsPatch({ [field]: 'x' }).ok, field).toBe(false);
    }
  });

  it('空的修改被拒絕', () => {
    expect(parseDetailsPatch({}).ok).toBe(false);
  });

  it.each([
    ['日期不存在', { demandOn: '2026-02-31' }],
    ['日期不是字串', { demandOn: 20261120 }],
    ['責任依據不在清單', { liabilityBasis: 'judge' }],
    ['管道不在清單', { demandVia: 'telepathy' }],
    ['回應太長', { lessorResponse: 'a'.repeat(1001) }],
    ['範圍太長', { impactScope: 'a'.repeat(201) }],
  ])('拒絕：%s', (_label, body) => {
    expect(parseDetailsPatch(body).ok).toBe(false);
  });
});

describe('checkDetailsConsistency：日期不得自相矛盾，不判斷期限是否相當', () => {
  const base = { demandOn: null, demandDeadline: null, impactFrom: null, impactTo: null };

  it('期限只差一天、差一年，都不由平台判斷', () => {
    expect(checkDetailsConsistency({ ...base, demandOn: '2026-11-20', demandDeadline: '2026-11-21' })).toBeNull();
    expect(checkDetailsConsistency({ ...base, demandOn: '2026-11-20', demandDeadline: '2027-11-20' })).toBeNull();
    expect(checkDetailsConsistency({ ...base, demandOn: '2026-11-20', demandDeadline: '2026-11-20' })).toBeNull();
  });

  it('期限早於催告日、迄日早於起日，會被擋下', () => {
    expect(checkDetailsConsistency({ ...base, demandOn: '2026-11-20', demandDeadline: '2026-11-19' })).toMatch(/催告/);
    expect(checkDetailsConsistency({ ...base, impactFrom: '2026-11-20', impactTo: '2026-11-19' })).toMatch(/迄日/);
  });

  it('只有一邊有值時不檢查', () => {
    expect(checkDetailsConsistency({ ...base, demandDeadline: '2026-11-19' })).toBeNull();
    expect(checkDetailsConsistency({ ...base, impactTo: '2026-11-19' })).toBeNull();
  });
});

describe('parseTransition：狀態轉移', () => {
  it('start 與 cancel', () => {
    expect(parseTransition({ type: 'start' })).toMatchObject({ ok: true, value: { input: { type: 'start' } } });
    expect(parseTransition({ type: 'cancel', reason: '房客自己修好了' })).toMatchObject({ ok: true, value: { input: { type: 'cancel' }, extras: { reason: '房客自己修好了' } } });
  });

  it('complete：費用與付款方原樣交給純函式，缺的欄位由純函式回報原因', () => {
    const parsed = parseTransition({ type: 'complete', cost: 0, payer: 'lessee', repairedBy: '水電行', advancedBy: 'lessee', settlementMethod: 'rent_deduction', settlementOn: '2026-12-05', completedOn: '2026-12-01' });
    expect(parsed).toMatchObject({
      ok: true,
      value: {
        input: { type: 'complete', cost: 0, payer: 'lessee' },
        extras: { completedOn: '2026-12-01', repairedBy: '水電行', advancedBy: 'lessee', settlementMethod: 'rent_deduction', settlementOn: '2026-12-05' },
      },
    });
    const missing = parseTransition({ type: 'complete' });
    expect(missing.ok).toBe(true);
    if (missing.ok) expect(decideRepairTransition('reported', missing.value.input)).toEqual({ ok: false, reason: 'cost_required' });
  });

  it('費用 0 是合法的，不被當成沒填', () => {
    const parsed = parseTransition({ type: 'complete', cost: 0, payer: 'lessor' });
    expect(parsed.ok).toBe(true);
    if (parsed.ok) expect(decideRepairTransition('in_progress', parsed.value.input)).toMatchObject({ ok: true, state: 'completed' });
  });

  it.each([
    ['type 不認得', { type: 'reopen' }],
    ['start 帶多餘欄位', { type: 'start', cost: 1 }],
    ['cancel 帶費用', { type: 'cancel', cost: 1 }],
    ['complete 帶取消原因', { type: 'complete', cost: 1, payer: 'lessor', reason: 'x' }],
    ['完成日不存在', { type: 'complete', cost: 1, payer: 'lessor', completedOn: '2026-02-30' }],
    ['墊付人不在清單', { type: 'complete', cost: 1, payer: 'lessor', advancedBy: 'landlord' }],
    ['償還方式不在清單', { type: 'complete', cost: 1, payer: 'lessor', settlementMethod: 'barter' }],
    ['完成人太長', { type: 'complete', cost: 1, payer: 'lessor', repairedBy: 'a'.repeat(101) }],
    ['取消原因太長', { type: 'cancel', reason: 'a'.repeat(501) }],
  ])('拒絕：%s', (_label, body) => {
    expect(parseTransition(body).ok).toBe(false);
  });
});

describe('parseNoteBody：內部備註', () => {
  it('收 1 到 1000 字', () => {
    expect(parseNoteBody({ body: ' 廠商報價 3000 ' })).toEqual({ ok: true, value: '廠商報價 3000' });
    expect(parseNoteBody({ body: '   ' }).ok).toBe(false);
    expect(parseNoteBody({ body: 'a'.repeat(1001) }).ok).toBe(false);
    expect(parseNoteBody({ body: 'x', extra: 1 }).ok).toBe(false);
  });
});
