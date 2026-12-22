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
  return renderToStaticMarkup(createElement(PractitionerArea, { contractType, state, expected: true, assignments: [], onChange: () => undefined, mode: 'edit', assign: { kind: 'idle' }, onRetry: () => undefined, onReload: () => undefined, ...extra } as never));
}

describe('PractitionerArea', () => {
  it('不需要執業人員簽章的合約：不顯示這一區；讀取中也不佔位', () => {
    expect(render(ready(payload([])))).toBe('');
    expect(render({ status: 'loading' }, { expected: false })).toBe('');
  });

  it('讀取中：需要執業人員的合約寫出狀態，不留空白', () => {
    const html = render({ status: 'loading' });
    expect(html).toContain('id="practitioner-area"');
    expect(html).toMatch(/role="status"[^>]*>[^<]*正在讀取執業人員的候選清單/);
  });

  it('第一次讀不到、按「重新讀取」之後：即使不確定這份合約需要執業人員，也要有讀取中的回饋', () => {
    const html = render({ status: 'loading', retry: true }, { expected: false });
    expect(html).toMatch(/role="status"[^>]*>[^<]*正在讀取執業人員的候選清單/);
  });

  it('只有經紀人席位（由經紀業者指派）：只寫說明，沒有選單', () => {
    const html = render(ready(payload([seat({ external: true, partyRole: null, entities: [], notice: '仲介成交的經紀人由經紀業者自己指派，這裡不能選。' })])));
    expect(text(html)).toContain('仲介成交的經紀人由經紀業者自己指派');
    expect(html).not.toContain('<select');
    // 沒有可選的選單時，不說「選完就會儲存」，免得和「這裡不能選」同時出現
    expect(text(html)).not.toContain('就會儲存');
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

  it('常駐說明只有一句，沒有當事人簽署人的席位與多個席位也說得通', () => {
    const html = render(ready(payload([seat({ partyRole: null }), seat({ ruleId: 'seat-2', label: '第二席' })])));
    expect(text(html).match(/就會儲存/g)).toHaveLength(1);
    expect(text(html)).not.toContain('三項');
  });

  it('儲存失敗：顯示原因與「再試一次」', () => {
    const html = render(ready(payload([seat()])), { assign: { kind: 'error', message: '所選的執業人員不在這個席位的候選清單內' } });
    expect(text(html)).toContain('所選的執業人員不在這個席位的候選清單內');
    expect(text(html)).toContain('再試一次');
  });

  it('存好但重讀失敗：說已存好，提供「重新讀取」，不是再存一次', () => {
    const html = render(ready(payload([seat()])), { assign: { kind: 'reread_failed', message: '執業人員已存好，但讀不到最新的內容。請重新讀取' } });
    expect(text(html)).toContain('執業人員已存好');
    expect(text(html)).toContain('重新讀取');
    expect(text(html)).not.toContain('再試一次');
  });

  it('重新讀取中：寫讀取中的回饋，沒有按鈕', () => {
    const html = render(ready(payload([seat()])), { assign: { kind: 'loading' } });
    expect(html).toMatch(/role="status"[^>]*>[^<]*正在讀取執業人員的最新內容/);
    expect(text(html)).not.toContain('重新讀取');
  });

  it('儲存中：選單不停用（停用會讓鍵盤焦點掉出去），區塊標示忙碌', () => {
    const html = render(ready(payload([seat()])), { assign: { kind: 'saving' }, assignments: [{ slot: 'seat-1', entityId: 'E1', practitionerId: 'P1', partySignerId: 'S1' }] });
    expect(html).not.toMatch(/<select[^>]*\sdisabled(=|\s|>)/);
    expect(html).not.toContain('<fieldset');
    expect(html).toContain('aria-busy="true"');
  });

  it('兼任提示是一般資訊，不用立即播報的 alert', () => {
    const html = render(ready(payload([seat()], { evaluation: { ok: true, reasons: [], notices: [], merges: [{ practitionerRuleId: 'seat-1', partyRuleId: 'p', partyRole: 'party_b', name: '林管理' }] } })));
    expect(html).not.toContain('role="alert"');
  });

  it('候選清單讀不到：顯示原因與「重新讀取」', () => {
    expect(text(render({ status: 'unavailable', message: '網路連線失敗' }))).toContain('重新讀取');
    expect(text(render({ status: 'unavailable', message: '讀不到執業人員的候選清單' }))).toContain('讀不到執業人員的候選清單');
    const html = render(ready({ ...payload([]), options: { available: false, reason: '登錄資料來源尚未設定' } }));
    expect(text(html)).toContain('登錄資料來源尚未設定');
  });

  it('草稿以外唯讀：只列已指派的人，沒有選單', () => {
    const p = payload([seat()], { assignments: [{ slot: 'seat-1', entityId: 'E1', practitionerId: 'P1', partySignerId: 'S1' }], printed: { 'seat-1': { name: '陳管理', title: '租賃住宅管理人員', entityName: '甲管理公司' } } });
    const html = render(ready(p), { mode: 'left_draft' });
    expect(html).not.toContain('<select');
    expect(text(html)).toContain('陳管理');
    expect(text(html)).toContain('甲管理公司');
    // 離開草稿的說明頁首已經寫了，這一區不重複
    expect(text(html)).not.toContain('已離開草稿');
  });

  it('沒有指派權限（有合約編輯權、沒有管理案件成員權）：唯讀，寫原因', () => {
    const html = render(ready(payload([seat()])), { mode: 'no_permission' });
    expect(html).not.toContain('<select');
    expect(text(html)).toContain('你沒有指派執業人員的權限');
  });

  it('草稿以外沒有指派：寫尚未指派', () => {
    expect(text(render(ready(payload([seat()])), { mode: 'left_draft' }))).toContain('尚未指派');
  });
});
