// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { initialFieldsFor } from '../contract-types';
import type { Contract } from '../types';
import { buildDraftSpec, buildDraftSteps, REVIEW_ANCHOR, SIGNATURE_ANCHOR } from './spec';
import { draftBlockers, draftFacts, draftStepRows, missingCount, parsePosition, resolveLanding, STEP_NOTE } from './steps';

// 步驟引導的項目狀態：每個缺項歸到它所在的項目，右欄每一項的狀態，重開草稿時開到哪一項。

const PROPERTY = { name: '大安區兩房', address: '台北市大安區某路 1 號', type: 'apartment', size: 20, default_rent: null } as never;
const NOW = new Date('2026-12-20T02:00:00.000Z');
const PARTIES = { landlordName: '林屋主', landlordEmail: 'a@example.com', tenantName: '王小明', tenantEmail: 'b@example.com' };
const box = (signer: string) => ({ id: signer, signer, page: 0, x: 0.1, y: 0.1, w: 0.2, h: 0.05 });

function draft(type: 'lease' | 'master_lease' | 'sublease', over: Partial<Contract> = {}, fieldOver: Record<string, unknown> = {}): Contract {
  return {
    id: '01HZ0000000000000000ABCDEF',
    contract_type: type,
    status: 'draft',
    fields: { ...initialFieldsFor(type, { property: PROPERTY }), ...fieldOver },
    review_delivered_on: null,
    signature_fields: [],
    ...over,
  } as unknown as Contract;
}

function progress(contract: Contract) {
  const spec = buildDraftSpec(contract, null);
  const steps = buildDraftSteps(contract, spec);
  const blockers = draftBlockers({ contract, items: null, spec, steps, pages: null, now: NOW });
  const rows = draftStepRows({ contract, spec, steps, blockers });
  const noteOf = (title: string) => rows.find((row) => row.title === title)?.note;
  const stepOf = (text: string) => steps[blockers.find((b) => b.text.includes(text))?.step ?? -1]?.title;
  return { spec, steps, blockers, rows, noteOf, stepOf };
}

const COMPLETE = { ...PARTIES, rent: 28000, startDate: '2027-01-01', endDate: '2027-12-31' };

describe('缺項歸到它所在的項目', () => {
  it('租賃：欄位、當事人、簽名框、交付日各自歸到自己的項目', () => {
    const { stepOf, blockers, noteOf } = progress(draft('lease'));
    expect(stepOf('租金還沒填')).toBe('租金與押金');
    expect(stepOf('租期')).toBe('租賃期間');
    expect(stepOf('出租人姓名')).toBe('當事人與標的');
    expect(stepOf('還沒有簽名框')).toBe('簽署方式與簽名框');
    expect(stepOf('還沒記錄交付契約全文的日期')).toBe('審閱期');
    expect(blockers.find((b) => b.text.includes('簽名框'))?.anchor).toBe(SIGNATURE_ANCHOR);
    expect(blockers.find((b) => b.text.includes('交付契約全文'))?.anchor).toBe(REVIEW_ANCHOR);
    expect(noteOf('租金與押金')).toBe(STEP_NOTE.missing(1));
    expect(noteOf('其他約定')).toBe(STEP_NOTE.optional);
    expect(noteOf('確認送簽')).toBe(STEP_NOTE.locked);
    expect(blockers.every((b) => b.kind === 'missing')).toBe(true);
    expect(missingCount(blockers)).toBe(blockers.length);
  });

  it('包租：附件的缺項歸到合約附件，連到附件頁；審閱期不擋，所以不算缺項', () => {
    const { blockers, steps, noteOf } = progress(draft('master_lease'));
    const annex = blockers.filter((b) => b.href);
    expect(annex.length).toBeGreaterThan(0);
    for (const b of annex) {
      expect(steps[b.step].kind).toBe('annex');
      expect(b.href).toMatch(/^\/contracts\/01HZ0000000000000000ABCDEF\/attachments\/(condition|repair)$/);
    }
    expect(blockers.some((b) => b.anchor === REVIEW_ANCHOR)).toBe(false);
    expect(noteOf('審閱期')).toBe(STEP_NOTE.optional);
  });

  it('紙本：不列簽名框與交付日', () => {
    const { blockers, noteOf } = progress(draft('lease', { signing_method: 'paper' } as never));
    expect(blockers.some((b) => b.anchor === SIGNATURE_ANCHOR || b.anchor === REVIEW_ANCHOR)).toBe(false);
    expect(noteOf('簽署方式與簽名框')).toBe('紙本簽署');
  });

  it('都填好了、交付日滿三個曆日：沒有缺項，最後一項可以送簽', () => {
    const contract = draft('lease', { review_delivered_on: '2026-12-10', signature_fields: [box('party_a'), box('party_b')] } as never, COMPLETE);
    const { blockers, rows } = progress(contract);
    expect(blockers).toEqual([]);
    expect(rows.map((row) => [row.title, row.state, row.note])).toEqual([
      ['當事人與標的', 'done', STEP_NOTE.carried],
      ['租賃期間', 'done', STEP_NOTE.filled],
      ['租金與押金', 'done', STEP_NOTE.filled],
      ['其他約定', 'todo', STEP_NOTE.optional],
      ['審閱期', 'done', STEP_NOTE.filled],
      ['簽署方式與簽名框', 'done', STEP_NOTE.boxesDone],
      ['確認送簽', 'done', STEP_NOTE.ready],
    ]);
  });

  it('交付日記了但還沒滿三個曆日：不算缺項，但還不能送簽', () => {
    const contract = draft('lease', { review_delivered_on: '2026-12-19', signature_fields: [box('party_a'), box('party_b')] } as never, COMPLETE);
    const { blockers, noteOf } = progress(contract);
    expect(blockers.map((b) => b.kind)).toEqual(['wait']);
    expect(blockers[0].text).toContain('最早可簽日是 2026-12-23');
    expect(missingCount(blockers)).toBe(0);
    expect(noteOf('審閱期')).toBe(STEP_NOTE.wait);
    expect(noteOf('確認送簽')).toBe(STEP_NOTE.locked);
  });

  it('草稿以外的狀態沒有缺項，也不列狀態文字', () => {
    const { blockers, rows } = progress(draft('lease', { status: 'awaiting_tenant' } as never));
    expect(blockers).toEqual([]);
    expect(rows.every((row) => row.note === '')).toBe(true);
  });
});

describe('合約摘要', () => {
  it('列出文件名、雙方、物件、租期、月租金與簽署方式；沒有值的不列', () => {
    expect(draftFacts(draft('lease', {}, COMPLETE), '住宅租賃契約書', null)).toEqual([
      { label: '合約', value: '住宅租賃契約書' },
      { label: '出租人', value: '林屋主' },
      { label: '承租人', value: '王小明' },
      { label: '物件', value: '大安區兩房' },
      { label: '租期', value: '2027-01-01 至 2027-12-31' },
      { label: '月租金', value: 'NT$ 28,000' },
      { label: '簽署方式', value: '線上簽署' },
    ]);
    expect(draftFacts(draft('lease'), '住宅租賃契約書', null).map((f) => f.label)).toEqual(['合約', '物件', '簽署方式']);
  });
});

describe('重開草稿時開到哪一項', () => {
  const contract = draft('lease');
  const spec = buildDraftSpec(contract, null);
  const steps = buildDraftSteps(contract, spec);
  const titleOf = (index: number) => steps[index].title;

  it('本機存的位置：新的寫法記項目加欄位，舊的只有欄位的 id，都認得；壞掉的資料當作沒有', () => {
    expect(parsePosition('{"step":"money","field":"f-rent"}')).toEqual({ step: 'money', field: 'f-rent' });
    expect(parsePosition('{"step":"signature","field":null}')).toEqual({ step: 'signature', field: null });
    expect(parsePosition('f-rent')).toEqual({ step: '', field: 'f-rent' });
    expect(parsePosition(null)).toBeNull();
    expect(parsePosition('{bad')).toBeNull();
    expect(parsePosition('{"field":"f-rent"}')).toBeNull();
  });

  it('網址有錨點（缺項連結）：開到那個欄位所在的項目並聚焦', () => {
    const landing = resolveLanding(steps, spec, 'f-rent', { step: 'term', field: 'f-startDate' });
    expect([titleOf(landing.index), landing.anchor, landing.focus]).toEqual(['租金與押金', 'f-rent', true]);
    expect(titleOf(resolveLanding(steps, spec, SIGNATURE_ANCHOR, null).index)).toBe('簽署方式與簽名框');
    expect(titleOf(resolveLanding(steps, spec, REVIEW_ANCHOR, null).index)).toBe('審閱期');
  });

  it('沒有錨點：回到上次那一項，捲到上次的欄位但不搶焦點', () => {
    const landing = resolveLanding(steps, spec, '', { step: 'term', field: 'f-endDate' });
    expect([titleOf(landing.index), landing.anchor, landing.focus]).toEqual(['租賃期間', 'f-endDate', false]);
    expect(titleOf(resolveLanding(steps, spec, '', { step: 'signature', field: null }).index)).toBe('簽署方式與簽名框');
    expect(titleOf(resolveLanding(steps, spec, '', { step: '', field: 'f-rent' }).index)).toBe('租金與押金');
  });

  it('對不上的錨點或位置：用下一個依據，都沒有是第一項', () => {
    expect(titleOf(resolveLanding(steps, spec, 'f-gone', { step: 'money', field: null }).index)).toBe('租金與押金');
    expect(resolveLanding(steps, spec, 'f-gone', { step: 'gone', field: 'f-gone' })).toEqual({ index: 0, anchor: null, focus: false });
    expect(resolveLanding(steps, spec, '', null)).toEqual({ index: 0, anchor: null, focus: false });
  });
});
