import { describe, expect, it } from 'vitest';
import type { AnchorRekeyReview } from '../types';
import { HELD_MESSAGE } from './messages';
import { ownershipNextStep, ownershipReviewBlocks } from './review-view';

// 審核台出租權源與修正建號項目的核對頁：下一步與要顯示的區塊（MIL-201、MIL-219、MIL-225）。純函式，沒有 I/O。

const HOUR = 60 * 60 * 1000;

const item = (extra: Partial<Parameters<typeof ownershipNextStep>[0]['item']> = {}) => ({
  type: 'leasing_authority' as const,
  status: 'open' as const,
  resolution: null,
  waitingBusinessMs: 5 * HOUR,
  overdue: false,
  held: false,
  ...extra,
});
const leasingStep = (extra: Parameters<typeof item>[0] = {}, hasSubmission = true) => ownershipNextStep({ item: item(extra), hasSubmission, rekey: null });

describe('出租權源項目的下一步', () => {
  const WAITING = '等待時間：5 小時（只算週一到週五）。目標是 1 個工作日內完成核對。';

  it('待核對與逾時：核對謄本，寫出等待時間與目標時限', () => {
    expect(leasingStep()).toMatchObject({ headline: '核對謄本與登錄資料', owner: '平台營運者', detail: WAITING });
    expect(leasingStep({ overdue: true })).toEqual({ headline: '核對謄本與登錄資料', owner: '平台營運者', detail: WAITING, tone: 'warning' });
  });

  it('待處理：個別聯絡雙方', () => {
    expect(leasingStep({ held: true })).toEqual({ headline: '個別聯絡雙方後處理', owner: '平台營運者', detail: HELD_MESSAGE, tone: 'warning' });
  });

  it('已結案依結果：通過、未通過、被取代', () => {
    expect(leasingStep({ status: 'resolved', resolution: 'match' })).toEqual({
      headline: '已通過核對',
      owner: '平台營運者',
      detail: '物件對外狀態是「已核對」，登錄的一方已收到站內通知。',
      tone: 'success',
    });
    expect(leasingStep({ status: 'resolved', resolution: 'mismatch' })).toEqual({
      headline: '核對未通過，等待登錄的一方補件',
      owner: '登錄的一方',
      detail: '登錄的一方已收到站內通知，補件後會有新的項目。',
      tone: 'error',
    });
    expect(leasingStep({ status: 'resolved', resolution: 'superseded' })).toEqual({ headline: '項目已被新的項目取代', owner: '平台營運者', detail: '不需要處理。', tone: 'neutral' });
  });

  it('沒有謄本送件時，不論狀態都說明無法在這裡核對', () => {
    for (const extra of [{}, { held: true }, { status: 'resolved' as const, resolution: 'match' }]) {
      expect(leasingStep(extra, false)).toMatchObject({ headline: '這個項目沒有謄本送件', detail: '項目沒有送件資料，無法在這裡核對。' });
    }
  });
});

describe('修正建號項目的下一步', () => {
  const rekey = (extra: Partial<AnchorRekeyReview> = {}) => ({ has_transcript: true, blocker: null, blocker_message: null, ...extra }) as AnchorRekeyReview;
  const step = (extra: Parameters<typeof item>[0], review: AnchorRekeyReview | null) => ownershipNextStep({ item: { ...item(extra), type: 'anchor_rekey' }, hasSubmission: false, rekey: review });

  it('能核准：核對新謄本，寫出等待時間', () => {
    expect(step({}, rekey())).toMatchObject({ headline: '核對新謄本與申請的建號', owner: '平台營運者', detail: '等待時間：5 小時（只算週一到週五）。目標是 1 個工作日內完成核對。' });
  });

  it('還沒補傳新謄本：等申請人。這一項排在核准被擋下之前', () => {
    expect(step({}, rekey({ has_transcript: false, blocker: 'key_in_use' }))).toMatchObject({ headline: '等待申請人補傳新謄本', owner: '申請人', detail: '補傳之前只能駁回。' });
  });

  it('核准被擋下：只能駁回，用伺服器的原因，沒有原因時用固定文字', () => {
    expect(step({}, rekey({ blocker: 'key_in_use', blocker_message: '固定的原因' }))).toMatchObject({ headline: '這個項目只能駁回', detail: '固定的原因' });
    expect(step({}, rekey({ blocker: 'key_in_use' })).detail).toBe('核准被擋下，只能駁回。');
  });

  it('讀不到內容：請重新整理', () => {
    expect(step({}, null)).toMatchObject({ headline: '核對新謄本與申請的建號', detail: '讀不到這個項目的內容。請重新整理頁面。' });
  });

  it('已結案依結果，不看讀不讀得到內容', () => {
    expect(step({ status: 'resolved', resolution: 'match' }, null).headline).toBe('已核准');
    expect(step({ status: 'resolved', resolution: 'mismatch' }, null)).toMatchObject({ headline: '已駁回', owner: '申請人' });
    expect(step({ status: 'resolved', resolution: 'superseded' }, null).headline).toBe('項目已被新的項目取代');
  });
});

describe('核對頁要顯示的區塊', () => {
  const blocks = (extra: Partial<Parameters<typeof ownershipReviewBlocks>[0]> = {}) =>
    ownershipReviewBlocks({ status: 'open', held: false, conflictStatus: null, hasRoster: false, ...extra });

  it('待核對、沒有個案、沒有停住：只有判定表單', () => {
    expect(blocks()).toEqual({ decisionForm: true, result: false, roster: false });
  });

  it('停在待處理：沒有判定表單，唯讀顯示暫存的所有權部', () => {
    expect(blocks({ held: true, hasRoster: true })).toEqual({ decisionForm: false, result: false, roster: true });
  });

  it('有矛盾個案：個案取代判定表單。個案開著時，所有權部在個案裡，不另外顯示', () => {
    expect(blocks({ held: true, hasRoster: true, conflictStatus: 'open' })).toEqual({ decisionForm: false, result: false, roster: false });
    expect(blocks({ conflictStatus: 'open' }).decisionForm).toBe(false);
    expect(blocks({ conflictStatus: 'decided' }).decisionForm).toBe(false);
  });

  it('已結案：顯示判定結果，有所有權部時一起顯示', () => {
    expect(blocks({ status: 'resolved', hasRoster: true })).toEqual({ decisionForm: false, result: true, roster: true });
    expect(blocks({ status: 'resolved', hasRoster: true, conflictStatus: 'decided' })).toEqual({ decisionForm: false, result: true, roster: true });
    expect(blocks({ status: 'resolved' })).toEqual({ decisionForm: false, result: true, roster: false });
  });

  it('待核對而且有草稿，但沒有停住：不顯示草稿', () => {
    expect(blocks({ hasRoster: true })).toEqual({ decisionForm: true, result: false, roster: false });
  });
});
