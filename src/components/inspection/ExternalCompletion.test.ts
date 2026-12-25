// @vitest-environment node
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { App as AntApp } from 'antd';
import { describe, expect, it, vi } from 'vitest';
import type { ExternalCompletionRecord } from '@/lib/inspection-external-completion/types';
import { CERTIFICATE_TEXT } from '@/lib/labels/certificate-labels';
import { EXTERNAL_COMPLETION_TEXT } from '@/lib/labels/inspection-external-completion-labels';
import { certificate } from '@/lib/inspection-certificates/certificate-fixtures';
import {
  ExternalCompletionDialogForm,
  ExternalCompletionEntry,
  ExternalCompletionView,
  externalCompletionDone,
  externalCompletionEntryKind,
  type ExternalCompletionLoad,
  type ExternalCompletionState,
  type ExternalCompletionSubmit,
} from './ExternalCompletion';
import { InspectionCertificateSectionBody, type InspectionCertificateSectionBodyProps } from './InspectionCertificateSection';

// 點交證明在系統外完成的入口、確認視窗與唯讀顯示（MIL-254 畫面段）。
// 專案沒有 DOM 測試環境，用 react-dom/server 輸出標記來檢查畫面文字。欄位檢查在 external-completion-form.test.ts，API 在 external-completion-api.test.ts。

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: () => undefined, replace: () => undefined, refresh: () => undefined }),
}));

const CASE_ID = '01HZ0000000000000000000001';
const REC_ID = '01HZ0000000000000000000010';

const RECORD: ExternalCompletionRecord = {
  id: '01HZ0000000000000000000060',
  caseId: CASE_ID,
  inspectionId: REC_ID,
  completedOn: '2026-11-28',
  note: '承租人拒簽，專任管理人員在紙本上簽章\n第二行',
  hasScan: true,
  scanName: '證明掃描.pdf',
  scanContentType: 'application/pdf',
  recordedAt: '2026-11-29T03:00:00.000Z',
};

const noSubmit: ExternalCompletionSubmit = { busy: false, failure: null, onSubmit: async () => true, onDismissFailure: () => undefined };
const noop = () => undefined;
const actions = { onGenerate: noop, onSend: noop, onVoid: noop, onDismissFailure: noop };

const ready = (patch: { record?: ExternalCompletionRecord | null; canRecord?: boolean; blocker?: string | null } = {}): ExternalCompletionLoad => ({
  status: 'ready',
  record: null,
  canRecord: true,
  blocker: null,
  ...patch,
});

const state = (load: ExternalCompletionLoad, summary: ExternalCompletionState['summary'] = null): ExternalCompletionState => ({ load, submit: noSubmit, summary, today: '2026-11-29' });

function renderSection(external: ExternalCompletionState | undefined, props: Partial<InspectionCertificateSectionBodyProps> = {}): string {
  const base: InspectionCertificateSectionBodyProps = {
    caseId: CASE_ID,
    inspectionId: REC_ID,
    kind: 'move_out',
    caseKind: 'lease_managed',
    caseState: 'move_out',
    canWrite: true,
    load: { status: 'ready', certificates: [] },
    busy: null,
    failure: null,
    send: null,
    actions,
    external,
  };
  return renderToStaticMarkup(createElement(AntApp, null, createElement(InspectionCertificateSectionBody, { ...base, ...props })));
}

/** 標記裡的按鈕與連結文字。antd 會在兩個中文字的文字中間加空白，所以先拿掉。 */
const controls = (html: string): string[] =>
  [...html.matchAll(/<(?:button|a)\b[^>]*>(.*?)<\/(?:button|a)>/g)].map((m) => m[1].replace(/<[^>]+>/g, '').replace(/\s+/g, ''));
const has = (html: string, label: string) => controls(html).includes(label.replace(/\s+/g, ''));

describe('入口', () => {
  it('能記錄：次要按鈕「記錄證明在系統外完成」，不是主要按鈕', () => {
    const html = renderSection(state(ready()));
    expect(has(html, EXTERNAL_COMPLETION_TEXT.openButton)).toBe(true);
    expect(html).toContain(EXTERNAL_COMPLETION_TEXT.openHint);
    // 沒有證明時的主要按鈕仍是「產出點交證明」，入口不是 primary
    const entry = html.match(/<button[^>]*><span>記錄證明在系統外完成/)?.[0] ?? '';
    expect(entry).not.toBe('');
    expect(entry).not.toContain('ant-btn-primary');
    expect(has(html, CERTIFICATE_TEXT.generate)).toBe(true);
  });

  it('入口在產出按鈕之後', () => {
    const html = renderSection(state(ready()));
    expect(html.indexOf(CERTIFICATE_TEXT.generate)).toBeLessThan(html.indexOf(EXTERNAL_COMPLETION_TEXT.openButton));
  });

  it('線上的證明簽署中：不顯示按鈕，只寫要先撤回', () => {
    const html = renderSection(state(ready({ canRecord: false, blocker: 'certificate_signing' })), { load: { status: 'ready', certificates: [certificate({ state: 'signing' })] } });
    expect(html).toContain(EXTERNAL_COMPLETION_TEXT.signingBlocked);
    expect(has(html, EXTERNAL_COMPLETION_TEXT.openButton)).toBe(false);
    expect(has(html, CERTIFICATE_TEXT.withdraw)).toBe(true);
  });

  it('不能記錄（viewer、案件狀態不符、證明已簽完）：什麼都不加', () => {
    for (const blocker of [null, 'wrong_state', 'certificate_completed', 'inspection_not_confirmed', 'not_applicable']) {
      const html = renderSection(state(ready({ canRecord: false, blocker })));
      expect(html).not.toContain(EXTERNAL_COMPLETION_TEXT.openButton);
      expect(html).not.toContain(EXTERNAL_COMPLETION_TEXT.signingBlocked);
    }
  });

  it('讀不到（承租人、出租人、別的組織）或載入中：什麼都不加', () => {
    for (const load of [{ status: 'unavailable' } as const, { status: 'loading' } as const]) {
      const html = renderSection(state(load));
      expect(html).not.toContain(EXTERNAL_COMPLETION_TEXT.openButton);
    }
  });

  it('入住點交沒有入口，即使伺服器說能記錄', () => {
    const html = renderSection(state(ready()), { kind: 'move_in', caseState: 'active' });
    expect(html).not.toContain(EXTERNAL_COMPLETION_TEXT.openButton);
  });

  it('不傳 external 時與原本相同：沒有入口，也沒有說明', () => {
    const html = renderSection(undefined);
    expect(html).not.toContain(EXTERNAL_COMPLETION_TEXT.openButton);
    expect(html).toContain(CERTIFICATE_TEXT.noneDetailMoveOut);
  });

  it('入口的判斷', () => {
    expect(externalCompletionEntryKind(state(ready()))).toBe('record');
    expect(externalCompletionEntryKind(state(ready({ canRecord: false, blocker: 'certificate_signing' })))).toBe('signing');
    expect(externalCompletionEntryKind(state(ready({ canRecord: false, blocker: 'wrong_state' })))).toBeNull();
    expect(externalCompletionEntryKind(state(ready({ record: RECORD, canRecord: false })))).toBeNull();
    expect(externalCompletionEntryKind(state({ status: 'unavailable' }))).toBeNull();
    expect(externalCompletionEntryKind(undefined)).toBeNull();
  });

  it('入口元件單獨畫：簽署中的說明沒有按鈕', () => {
    const html = renderToStaticMarkup(createElement(ExternalCompletionEntry, { kind: 'signing', submit: noSubmit }));
    expect(html).toContain(EXTERNAL_COMPLETION_TEXT.signingBlocked);
    expect(html).not.toContain('<button');
  });
});

describe('確認視窗的表單', () => {
  const html = renderToStaticMarkup(createElement(ExternalCompletionDialogForm, { submit: noSubmit, onClose: noop, today: '2026-11-29' }));

  it('三個欄位，名稱照資料段：completedOn、note、scan', () => {
    expect(html).toContain('name="completedOn"');
    expect(html).toContain('name="note"');
    expect(html).toContain('name="scan"');
    expect(html).toContain(EXTERNAL_COMPLETION_TEXT.completedOn);
    expect(html).toContain(EXTERNAL_COMPLETION_TEXT.note);
    expect(html).toContain(EXTERNAL_COMPLETION_TEXT.scan);
  });

  it('完成日期預設今天，上限是今天', () => {
    expect(html).toContain('value="2026-11-29"');
    expect(html).toContain('max="2026-11-29"');
  });

  it('掃描檔只收 PDF', () => {
    expect(html).toContain('accept="application/pdf"');
    expect(html).toContain(EXTERNAL_COMPLETION_TEXT.scanHint);
  });

  it('寫明記錄之後的後果：不能修改與刪除、進入結算中、不能再產生線上的證明', () => {
    for (const line of EXTERNAL_COMPLETION_TEXT.consequences) expect(html).toContain(line);
    expect(EXTERNAL_COMPLETION_TEXT.consequences.join('')).toContain('不能修改');
    expect(EXTERNAL_COMPLETION_TEXT.consequences.join('')).toContain('不能刪除');
    expect(EXTERNAL_COMPLETION_TEXT.consequences.join('')).toContain('結算中');
    expect(EXTERNAL_COMPLETION_TEXT.consequences.join('')).toContain('線上的證明');
  });

  it('寫明平台只記錄業者說的事實，不寫「視為完成」', () => {
    expect(html).toContain(EXTERNAL_COMPLETION_TEXT.dialogNotice);
    expect(html).not.toContain('視為完成');
  });

  it('有「記錄」與「再檢查一下」兩個按鈕，欄位錯誤在互動之前不顯示', () => {
    expect(has(html, EXTERNAL_COMPLETION_TEXT.submit)).toBe(true);
    expect(has(html, EXTERNAL_COMPLETION_TEXT.cancel)).toBe(true);
    expect(html).not.toContain('請填備註。');
    expect(html).not.toContain('aria-invalid="true"');
  });

  it('「記錄」是原生的送出按鈕，其他按鈕不是送出，Enter 與按鈕走同一個 form 的 submit（F14）', () => {
    const buttons = [...html.matchAll(/<button\b[^>]*>/g)].map((m) => m[0]);
    const submits = buttons.filter((b) => b.includes('type="submit"'));
    expect(submits).toHaveLength(1);
    expect(submits[0]).toContain('ant-btn-primary');
    expect(buttons.filter((b) => !b.includes('type="submit"')).every((b) => b.includes('type="button"'))).toBe(true);
    // 表單的 Enter 送出需要 submit 按鈕在 form 裡
    const form = html.match(/<form\b[\s\S]*<\/form>/)?.[0] ?? '';
    expect(form).toContain('type="submit"');
  });

  it('備註是 textarea，Enter 在裡面是換行，不會觸發送出', () => {
    expect(html).toContain('<textarea');
    expect(html).toContain('name="note"');
  });

  it('上一次記錄失敗時顯示失敗文字，輸入欄位仍在', () => {
    const failed = renderToStaticMarkup(
      createElement(ExternalCompletionDialogForm, { submit: { ...noSubmit, failure: '線上的證明簽署中，要先撤回才能記錄。' }, onClose: noop, today: '2026-11-29' }),
    );
    expect(failed).toContain('線上的證明簽署中，要先撤回才能記錄。');
    expect(failed).toContain('name="note"');
  });
});

describe('記錄之後的唯讀顯示（主辦組織）', () => {
  const html = renderSection(state(ready({ record: RECORD, canRecord: false, blocker: 'wrong_state' })), {
    // 即使證明列表裡有一份已失效的證明，也不顯示「重新產出」
    load: { status: 'ready', certificates: [certificate({ state: 'lapsed', lapseReason: 'voided' })] },
  });

  it('同一個位置顯示「證明在系統外完成」、完成日期、備註、記錄時間', () => {
    expect(html).toContain(`>${CERTIFICATE_TEXT.title}<`);
    expect(html).toContain(EXTERNAL_COMPLETION_TEXT.title);
    expect(html).toContain('2026-11-28');
    expect(html).toContain('承租人拒簽，專任管理人員在紙本上簽章');
    expect(html).toContain('2026-11-29 11:00');
  });

  it('掃描檔的下載連結指向 scan route', () => {
    expect(html).toContain(`href="/api/cases/${CASE_ID}/inspections/${REC_ID}/external-completion/scan"`);
    expect(html).toContain('下載 證明掃描.pdf');
  });

  it('沒有掃描檔時不放連結', () => {
    const none = renderSection(state(ready({ record: { ...RECORD, hasScan: false, scanName: null, scanContentType: null }, canRecord: false })));
    expect(none).not.toContain('/external-completion/scan');
    expect(none).toContain(EXTERNAL_COMPLETION_TEXT.recordNoScan);
  });

  it('不再有產出、重新產出、送簽的按鈕，也沒有入口', () => {
    expect(has(html, CERTIFICATE_TEXT.generate)).toBe(false);
    expect(has(html, CERTIFICATE_TEXT.regenerate)).toBe(false);
    expect(has(html, CERTIFICATE_TEXT.send)).toBe(false);
    expect(html).not.toContain(EXTERNAL_COMPLETION_TEXT.openButton);
    expect(html).not.toContain(CERTIFICATE_TEXT.lapsedDetail);
  });

  it('證明列表讀不到時，仍顯示記錄', () => {
    const unavailable = renderSection(state(ready({ record: RECORD, canRecord: false })), { load: { status: 'unavailable' } });
    expect(unavailable).toContain(EXTERNAL_COMPLETION_TEXT.title);
    expect(unavailable).not.toContain(CERTIFICATE_TEXT.unavailable);
  });

  it('不寫「視為完成」', () => {
    expect(html).not.toContain('視為完成');
  });
});

describe('出租人的畫面（讀不到全文，只有摘要）', () => {
  const html = renderSection(state({ status: 'unavailable' }, { completedOn: '2026-11-28', recordedAt: '2026-11-29T03:00:00.000Z' }), { canWrite: false });

  it('顯示「證明在系統外完成」與完成日期', () => {
    expect(html).toContain(EXTERNAL_COMPLETION_TEXT.title);
    expect(html).toContain('2026-11-28');
    expect(html).toContain(EXTERNAL_COMPLETION_TEXT.partyDetail);
  });

  it('沒有備註、記錄時間與掃描檔的連結', () => {
    expect(html).not.toContain(EXTERNAL_COMPLETION_TEXT.recordNote);
    expect(html).not.toContain(EXTERNAL_COMPLETION_TEXT.recordScan);
    expect(html).not.toContain('/external-completion/scan');
    expect(controls(html)).toEqual([]);
  });
});

describe('ExternalCompletionView', () => {
  it('沒有備註與掃描檔時（摘要）只有狀態與日期', () => {
    const html = renderToStaticMarkup(createElement(ExternalCompletionView, { caseId: CASE_ID, inspectionId: REC_ID, record: null, summary: { completedOn: '2026-11-28', recordedAt: '2026-11-29T03:00:00.000Z' } }));
    expect(html).toContain('2026-11-28');
    expect(html).not.toContain('<dl');
  });

  it('完成的判斷：全文或摘要任一個有就算完成', () => {
    expect(externalCompletionDone(state(ready()))).toBe(false);
    expect(externalCompletionDone(state(ready({ record: RECORD })))).toBe(true);
    expect(externalCompletionDone(state({ status: 'unavailable' }, { completedOn: '2026-11-28', recordedAt: 'x' }))).toBe(true);
    expect(externalCompletionDone(undefined)).toBe(false);
  });
});
