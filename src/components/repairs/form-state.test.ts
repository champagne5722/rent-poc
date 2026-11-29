// @vitest-environment node
import { describe, expect, it } from 'vitest';
import type { RepairRecord } from '@/lib/repairs/types';
import {
  emptyCompleteForm,
  emptyForwardForm,
  emptyReportForm,
  firstErrorField,
  parseCost,
  processFormFromRecord,
  REPORT_FIELD_ORDER,
  toCancelBody,
  toCompleteBody,
  toForwardBody,
  toProcessPatch,
  toReportBody,
  validateCancelReason,
  validateComplete,
  validateForward,
  validateNote,
  validateProcess,
  validateReport,
} from './form-state';

// 修繕各表單的狀態與驗證（MIL-133 畫面段）。純函式。規則與伺服器的 src/lib/repairs/content.ts 一致。

const record = (extra: Partial<RepairRecord> = {}): RepairRecord =>
  ({
    id: 'R1',
    reportedOn: '2026-11-20',
    liabilityBasis: null,
    lessorNotifiedOn: null,
    lessorNotifiedVia: null,
    demandOn: null,
    demandVia: null,
    demandDeadline: null,
    lessorRespondedOn: null,
    lessorResponse: '',
    entryNoticeOn: null,
    impactScope: '',
    impactFrom: null,
    impactTo: null,
    lesseeTerminatedOn: null,
    ...extra,
  }) as RepairRecord;

describe('登錄表單', () => {
  it('報修內容與報修管道必填', () => {
    const errors = validateReport(emptyReportForm());
    expect(errors.description).toBe('請填報修內容');
    expect(errors.channel).toBe('請選報修管道');
    expect(Object.keys(errors)).toEqual(['description', 'channel']);
  });

  it('內容太長、部位太長、日期不存在：各自報錯', () => {
    const errors = validateReport({ ...emptyReportForm(), description: '漏'.repeat(2001), location: '部'.repeat(101), channel: 'phone', reportedOn: '2026-02-30' });
    expect(errors.description).toContain('2000');
    expect(errors.location).toContain('100');
    expect(errors.reportedOn).toContain('存在的日期');
  });

  it('通過驗證時轉成 body：選填欄位沒填就不送，設備序號轉成數字，報修人空白代表主辦組織代為登錄', () => {
    const form = { ...emptyReportForm(), description: ' 水龍頭漏水 ', channel: 'phone' };
    expect(validateReport(form)).toEqual({});
    expect(toReportBody(form)).toEqual({ description: '水龍頭漏水', channel: 'phone' });
    expect(toReportBody({ ...form, location: '浴室', annexRowNo: '1', reportedOn: '2026-11-20', reporterPartyId: 'P1' })).toEqual({
      description: '水龍頭漏水',
      channel: 'phone',
      location: '浴室',
      annexRowNo: 1,
      reportedOn: '2026-11-20',
      reporterPartyId: 'P1',
    });
  });

  it('送出失敗時焦點移到第一個錯誤欄位，順序照表單', () => {
    expect(firstErrorField({ channel: 'x', description: 'y' }, REPORT_FIELD_ORDER)).toBe('description');
    expect(firstErrorField({}, REPORT_FIELD_ORDER)).toBeNull();
  });
});

describe('處理過程', () => {
  it('沒有改動時不產生 patch', () => {
    const r = record({ demandOn: '2026-11-21' });
    expect(toProcessPatch(processFormFromRecord(r), r)).toBeNull();
  });

  it('只送有改的欄位，清掉的日期與選項送 null，文字欄位送空字串', () => {
    const r = record({ demandOn: '2026-11-21', demandVia: 'phone', lessorResponse: '舊回應', impactScope: '浴室' });
    const form = { ...processFormFromRecord(r), demandOn: '', demandVia: '', lessorResponse: '', demandDeadline: '2026-11-28', liabilityBasis: 'annex_item' };
    expect(toProcessPatch(form, r)).toEqual({ demandOn: null, demandVia: null, lessorResponse: '', demandDeadline: '2026-11-28', liabilityBasis: 'annex_item' });
  });

  it('只擋資料自相矛盾：所定期限早於催告日、迄日早於起日。不擋期限長短，也沒有預設天數', () => {
    const form = { ...processFormFromRecord(record()), demandOn: '2026-11-21', demandDeadline: '2026-11-20', impactFrom: '2026-12-02', impactTo: '2026-12-01' };
    const errors = validateProcess(form);
    expect(errors.demandDeadline).toBe('催告所定期限不能早於催告日');
    expect(errors.impactTo).toBe('影響居住的迄日不能早於起日');
    // 期限只有一天、或幾年，都不判斷
    expect(validateProcess({ ...processFormFromRecord(record()), demandOn: '2026-11-21', demandDeadline: '2026-11-22' })).toEqual({});
    expect(validateProcess({ ...processFormFromRecord(record()), demandOn: '2026-11-21', demandDeadline: '2030-11-22' })).toEqual({});
  });

  it('日期不存在、文字太長都報錯', () => {
    const errors = validateProcess({ ...processFormFromRecord(record()), entryNoticeOn: '2026-13-01', lessorResponse: '回'.repeat(1001), impactScope: '範'.repeat(201) });
    expect(errors.entryNoticeOn).toContain('存在的日期');
    expect(errors.lessorResponse).toContain('1000');
    expect(errors.impactScope).toContain('200');
  });
});

describe('完成', () => {
  const r = { reportedOn: '2026-11-20' };

  it('費用與付款方必填。費用得為 0', () => {
    const errors = validateComplete(emptyCompleteForm(), r);
    expect(errors.cost).toBe('請填費用，沒有費用請填 0');
    expect(errors.payer).toBe('請選付款方');
    expect(validateComplete({ ...emptyCompleteForm(), cost: '0', payer: 'owner' }, r)).toEqual({});
  });

  it('費用必須是 0 以上的整數：小數、負數、文字都不行', () => {
    for (const bad of ['12.5', '-3', '一千', '1,000', '１２']) {
      expect(parseCost(bad).ok, bad).toBe(false);
    }
    expect(parseCost(' 1500 ')).toEqual({ ok: true, value: 1500 });
    expect(parseCost('0')).toEqual({ ok: true, value: 0 });
  });

  it('完成日不能早於報修日', () => {
    const errors = validateComplete({ ...emptyCompleteForm(), cost: '0', payer: 'lessor', completedOn: '2026-11-19' }, r);
    expect(errors.completedOn).toBe('完成日不能早於報修日');
  });

  it('轉成 body：只送有填的選填欄位，費用是數字', () => {
    expect(toCompleteBody({ ...emptyCompleteForm(), cost: '0', payer: 'lessee' })).toEqual({ type: 'complete', cost: 0, payer: 'lessee' });
    expect(
      toCompleteBody({ cost: '3200', payer: 'lessor', completedOn: '2026-11-25', repairedBy: ' 王師傅 ', advancedBy: 'lessee', settlementMethod: 'rent_deduction', settlementOn: '2026-12-05' }),
    ).toEqual({ type: 'complete', cost: 3200, payer: 'lessor', completedOn: '2026-11-25', repairedBy: '王師傅', advancedBy: 'lessee', settlementMethod: 'rent_deduction', settlementOn: '2026-12-05' });
  });

  it('付款方、墊付人、償還方式不在選項內時報錯', () => {
    const errors = validateComplete({ ...emptyCompleteForm(), cost: '1', payer: 'x', advancedBy: 'y', settlementMethod: 'z' }, r);
    expect(Object.keys(errors).sort()).toEqual(['advancedBy', 'payer', 'settlementMethod']);
  });
});

describe('取消與備註', () => {
  it('取消原因選填，最長 500 字', () => {
    expect(validateCancelReason('')).toEqual({});
    expect(validateCancelReason('原'.repeat(501)).reason).toContain('500');
    expect(toCancelBody('  ')).toEqual({ type: 'cancel' });
    expect(toCancelBody(' 承租人自行修好 ')).toEqual({ type: 'cancel', reason: '承租人自行修好' });
  });

  it('內部備註必填，最長 1000 字', () => {
    expect(validateNote(' ').body).toBe('請填備註內容');
    expect(validateNote('備'.repeat(1001)).body).toContain('1000');
    expect(validateNote('先估價')).toEqual({});
  });
});

describe('已轉知屋主', () => {
  it('轉知的報修內容必填，其他選填', () => {
    expect(validateForward(emptyForwardForm()).description).toBe('請填轉知的報修內容');
    expect(validateForward({ ...emptyForwardForm(), description: '電梯故障' })).toEqual({});
    expect(toForwardBody({ ...emptyForwardForm(), description: '電梯故障' })).toEqual({ description: '電梯故障' });
  });

  it('帶出填寫的欄位', () => {
    expect(toForwardBody({ ...emptyForwardForm(), description: '電梯故障', lessorNotifiedOn: '2026-11-22', lessorNotifiedVia: 'email', lessorResponse: '屋主已知悉', relatedRecordId: 'R9' })).toEqual({
      description: '電梯故障',
      lessorNotifiedOn: '2026-11-22',
      lessorNotifiedVia: 'email',
      lessorResponse: '屋主已知悉',
      relatedRecordId: 'R9',
    });
  });

  it('日期不存在、方式不在選項內時報錯', () => {
    const errors = validateForward({ ...emptyForwardForm(), description: 'x', lessorNotifiedOn: '2026-02-31', lessorNotifiedVia: 'pigeon' });
    expect(errors.lessorNotifiedOn).toContain('存在的日期');
    expect(errors.lessorNotifiedVia).toBeTruthy();
  });
});
