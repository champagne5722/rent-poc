// @vitest-environment node
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { PractitionerPayload } from '@/lib/practitioner-assignment/payload';
import type { SeatOption } from '@/lib/practitioner-assignment/service';
import PractitionerArea, { type PractitionerAreaState } from './PractitionerArea';

// 草稿的執業人員簽章區（#1282）。專案沒有 DOM 測試環境，用 react-dom/server 輸出標記檢查畫面文字。

const seat = (over: Partial<SeatOption> = {}): SeatOption => ({
  ruleId: 'seat-1',
  label: '執業人員（租賃住宅管理人員）',
  partyRole: 'party_b',
  licenseKind: 'management',
  entities: [{ id: 'E1', name: '甲管理公司', partySigners: [{ id: 'S1', name: '林負責' }], practitioners: [{ id: 'P1', name: '陳管理', title: '租賃住宅管理人員', renewalWindow: null }] }],
  ...over,
});
const payload = (seats: SeatOption[], over: Partial<PractitionerPayload> = {}): PractitionerPayload => ({
  options: { available: true, registryKind: 'live', seats },
  assignments: [],
  printed: {},
  evaluation: { ok: false, reasons: [], notices: [], merges: [] },
  ...over,
});
const ready = (p: PractitionerPayload): PractitionerAreaState => ({ status: 'ready', payload: p });
const text = (html: string) => html.replace(/<[^>]+>/g, '|');

function render(state: PractitionerAreaState, extra: Record<string, unknown> = {}, contractType = 'master_lease'): string {
  return renderToStaticMarkup(createElement(PractitionerArea, { contractType, state, assignments: [], onChange: () => undefined, readOnly: false, ...extra } as never));
}

describe('PractitionerArea', () => {
  it('不需要執業人員簽章的合約：不顯示這一區；讀取中也不佔位', () => {
    expect(render(ready(payload([])))).toBe('');
    expect(render({ status: 'loading' })).toBe('');
  });

  it('只有經紀人席位（由經紀業者指派）：只寫說明，沒有選單', () => {
    const html = render(ready(payload([seat({ external: true, partyRole: null, entities: [], notice: '仲介成交的經紀人由經紀業者自己指派，這裡不能選。' })])));
    expect(text(html)).toContain('仲介成交的經紀人由經紀業者自己指派');
    expect(html).not.toContain('<select');
  });

  it('有席位：顯示錨點、執業主體、法定稱謂的當事人簽署人與執業人員三個選單，人選只有姓名', () => {
    const html = render(ready(payload([seat()])));
    expect(html).toContain('id="practitioner-area"');
    for (const label of ['執業主體', '包租業的當事人簽署人', '執業人員']) expect(text(html)).toContain(label);
    expect(html.match(/<select/g)).toHaveLength(3);
    expect(html).toContain('甲管理公司');
    expect(html).not.toMatch(/@/);
  });

  it('已選的人帶入選單的值', () => {
    const html = render(ready(payload([seat()])), { assignments: [{ slot: 'seat-1', entityId: 'E1', practitionerId: 'P1', partySignerId: 'S1' }] });
    expect(html).toMatch(/<option[^>]*value="P1"[^>]*selected|<option[^>]*selected[^>]*value="P1"/);
    expect(html).toMatch(/<option[^>]*value="S1"[^>]*selected|<option[^>]*selected[^>]*value="S1"/);
  });

  it('沒有可選的人：寫原因與去哪裡加入人員', () => {
    const html = render(ready(payload([seat({ entities: [] })])));
    expect(text(html)).toContain('自家組織還沒有可以擔任這個席位的執業主體或執業人員');
    expect(html).toContain('href="/practice"');
  });

  it('選了執業主體卻沒有可簽章的人：寫原因與去哪裡補', () => {
    const empty = seat({ entities: [{ id: 'E1', name: '甲管理公司', partySigners: [], practitioners: [] }] });
    const html = render(ready(payload([empty])), { assignments: [{ slot: 'seat-1', entityId: 'E1', practitionerId: '', partySignerId: null }] });
    expect(text(html)).toContain('這個執業主體目前沒有可簽章的執業人員');
    expect(html).toContain('href="/practice"');
  });

  it('同一人兼任：說明送簽時合併為一位簽署人，用法定稱謂', () => {
    const html = render(ready(payload([seat()], { evaluation: { ok: true, reasons: [], notices: [], merges: [{ practitionerRuleId: 'seat-1', partyRuleId: 'p', partyRole: 'party_b', name: '林管理' }] } })));
    expect(text(html)).toContain('林管理同時是包租業的當事人簽署人與執業人員');
    expect(text(html)).not.toMatch(/甲方|乙方/);
  });

  it('還沒選完：說明選完才會儲存', () => {
    expect(text(render(ready(payload([seat()]))))).toContain('三項都選完才會儲存');
  });

  it('儲存失敗：顯示原因，role=alert', () => {
    const html = render(ready(payload([seat()])), { error: '所選的執業人員不在這個席位的候選清單內' });
    expect(html).toMatch(/role="alert"[^>]*>[^<]*所選的執業人員不在這個席位的候選清單內/);
  });

  it('候選清單讀不到：顯示原因', () => {
    expect(text(render({ status: 'unavailable', message: '讀不到執業人員的候選清單' }))).toContain('讀不到執業人員的候選清單');
    const html = render(ready({ ...payload([]), options: { available: false, reason: '登錄資料來源尚未設定' } }));
    expect(text(html)).toContain('登錄資料來源尚未設定');
  });

  it('草稿以外唯讀：只列已指派的人，沒有選單', () => {
    const p = payload([seat()], { assignments: [{ slot: 'seat-1', entityId: 'E1', practitionerId: 'P1', partySignerId: 'S1' }], printed: { 'seat-1': { name: '陳管理', title: '租賃住宅管理人員', entityName: '甲管理公司' } } });
    const html = render(ready(p), { readOnly: true });
    expect(html).not.toContain('<select');
    expect(text(html)).toContain('陳管理');
    expect(text(html)).toContain('甲管理公司');
    expect(text(html)).toContain('已離開草稿，執業人員不能再修改');
  });

  it('草稿以外沒有指派：寫尚未指派', () => {
    expect(text(render(ready(payload([seat()])), { readOnly: true }))).toContain('尚未指派');
  });
});
