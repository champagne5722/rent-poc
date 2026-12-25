// @vitest-environment node
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { App as AntApp } from 'antd';
import { describe, expect, it } from 'vitest';
import { CERTIFICATE_LAPSE_REASON_TEXT, CERTIFICATE_TEXT } from '@/lib/labels/certificate-labels';
import type { SeatOption, SeatOptions } from '@/lib/practitioner-assignment/service';
import { certificate } from '@/lib/inspection-certificates/certificate-fixtures';
import type { CheckState } from './certificate-view';
import {
  InspectionCertificateSectionBody,
  type CertificateLoad,
  type CertificateSendState,
  type InspectionCertificateSectionBodyProps,
} from './InspectionCertificateSection';

// 點交證明區塊的畫面（MIL-138 畫面段）：每個證明狀態的標籤、說明與按鈕，送簽前檢查的原因與簽署順序，專任管理人員選單。
// 專案沒有 DOM 測試環境，用 react-dom/server 輸出標記來檢查畫面文字。判斷邏輯在 certificate-view.test.ts，API 在 certificate-api.test.ts。

const CASE_ID = '01HZ0000000000000000000001';
const REC_ID = '01HZ0000000000000000000010';
const CERT_ID = '01HZ0000000000000000000020';

const noop = () => undefined;
const actions = { onGenerate: noop, onSend: noop, onVoid: noop, onDismissFailure: noop };

const MANAGED_SEAT: SeatOption = {
  ruleId: 'handover_certificate.lease_managed.practitioner',
  label: '專任管理人員（租賃住宅管理人員）',
  partyRole: null,
  licenseKind: 'management',
  entities: [{ id: 'org-pe-beichen', name: '北辰不動產管理', partySigners: [], practitioners: [{ id: 'pr-chen', name: '陳怡君', renewalWindow: null }] }],
};
const MANAGED_OPTIONS: SeatOptions = { available: true, registryKind: 'seed', seats: [MANAGED_SEAT] };

const BLOCKED: CheckState = {
  status: 'blocked',
  reasons: [
    { code: 'practitioner_not_assigned', message: '尚未指派專任管理人員' },
    { code: 'duplicate_email', message: '兩位簽署人的 email 相同' },
  ],
};
const OK: CheckState = {
  status: 'ok',
  result: {
    ok: true,
    sendable: true,
    reasons: [],
    notices: [{ code: 'renewal_window', seatRuleId: 's', validUntil: '2027-01-31', message: '陳怡君的證書將於 2027-01-31 期滿' }],
    signers: [
      { role: 'party_b', title: '承租人', name: '王大同' },
      { role: 'practitioner', title: '執業人員', name: '陳怡君' },
      { role: 'party_a', title: '包租業', name: '王建國' },
    ],
  },
};

const send = (extra: Partial<CertificateSendState> = {}): CertificateSendState => ({
  options: { status: 'ready', options: MANAGED_OPTIONS },
  assignments: [],
  onAssignmentsChange: noop,
  check: OK,
  onRecheck: noop,
  ...extra,
});

const ready = (...certificates: ReturnType<typeof certificate>[]): CertificateLoad => ({ status: 'ready', certificates });

function render(load: CertificateLoad, props: Partial<InspectionCertificateSectionBodyProps> = {}): string {
  const base: InspectionCertificateSectionBodyProps = {
    caseId: CASE_ID,
    inspectionId: REC_ID,
    kind: 'move_in',
    caseKind: 'lease',
    caseState: 'active',
    canWrite: true,
    load,
    busy: null,
    failure: null,
    send: null,
    actions,
  };
  return renderToStaticMarkup(createElement(AntApp, null, createElement(InspectionCertificateSectionBody, { ...base, ...props })));
}

/** 標記裡的按鈕與連結文字。antd 會在兩個中文字的文字中間加空白，所以先拿掉。 */
const controls = (html: string): string[] =>
  [...html.matchAll(/<(?:button|a)\b[^>]*>(.*?)<\/(?:button|a)>/g)].map((m) => m[1].replace(/<[^>]+>/g, '').replace(/\s+/g, ''));
const has = (html: string, label: string) => controls(html).includes(label.replace(/\s+/g, ''));

describe('載入', () => {
  it('載入中：標題加 progress，不用 live region', () => {
    const html = render({ status: 'loading' });
    expect(html).toContain(`>${CERTIFICATE_TEXT.title}<`);
    expect(html).toContain('<progress');
    expect(html).not.toContain('aria-live');
  });

  it('讀不到：提示文字，沒有按鈕', () => {
    const html = render({ status: 'unavailable' });
    expect(html).toContain(CERTIFICATE_TEXT.unavailable);
    expect(controls(html)).toEqual([]);
  });
});

describe('沒有證明', () => {
  it('入住點交：說明與「產出點交證明」', () => {
    const html = render(ready());
    expect(html).toContain(CERTIFICATE_TEXT.noneDetail);
    expect(has(html, CERTIFICATE_TEXT.generate)).toBe(true);
    expect(html).not.toContain('ant-tag');
  });

  it('退租點交：說明寫完成後案件進入結算中', () => {
    expect(render(ready(), { kind: 'move_out', caseState: 'move_out' })).toContain(CERTIFICATE_TEXT.noneDetailMoveOut);
  });

  it('不能寫入：沒有按鈕', () => {
    expect(controls(render(ready(), { canWrite: false }))).toEqual([]);
  });

  it('產出中：按鈕顯示載入狀態', () => {
    expect(render(ready(), { busy: 'generate' })).toContain('ant-btn-loading');
  });
});

describe('已產出：專任管理人員選單、送簽前檢查', () => {
  const generated = ready(certificate());
  const base = { send: send() };

  it('狀態標籤、產出時間與三個按鈕', () => {
    const html = render(generated, base);
    expect(html).toContain('>待送簽<');
    expect(html).toContain(`${CERTIFICATE_TEXT.generatedAt}：2026-11-29`);
    expect(has(html, CERTIFICATE_TEXT.send)).toBe(true);
    expect(has(html, CERTIFICATE_TEXT.preview)).toBe(true);
    expect(has(html, CERTIFICATE_TEXT.discard)).toBe(true);
  });

  it('預覽 PDF 是下載連結，指向證明的 pdf route', () => {
    expect(render(generated, base)).toContain(`href="/api/cases/${CASE_ID}/inspections/${REC_ID}/certificates/${CERT_ID}/pdf"`);
  });

  it('檢查不通過：列出全部原因，送簽停用', () => {
    const html = render(generated, { send: send({ check: BLOCKED }) });
    expect(html).toContain(CERTIFICATE_TEXT.blockedTitle);
    expect(html).toContain('尚未指派專任管理人員');
    expect(html).toContain('兩位簽署人的 email 相同');
    expect(html).toMatch(/<button[^>]*disabled[^>]*>(?:(?!<\/button>).)*送\s*簽/);
  });

  it('檢查通過：簽署順序用伺服器回的稱謂，換證期限的提示放在下方，送簽能按', () => {
    const html = render(generated, base);
    expect(html).toContain(CERTIFICATE_TEXT.signersTitle);
    expect(html).toContain('承租人：王大同');
    expect(html).toContain('執業人員：陳怡君');
    expect(html).toContain('包租業：王建國');
    expect(html).not.toMatch(/甲方|乙方/);
    expect(html).toContain('陳怡君的證書將於 2027-01-31 期滿');
    expect(html).not.toMatch(/<button[^>]*disabled[^>]*>(?:(?!<\/button>).)*送\s*簽/);
  });

  it('檢查中：用 progress，送簽停用，不另外寫原因', () => {
    const html = render(generated, { send: send({ check: { status: 'checking' } }) });
    expect(html).toContain(`aria-label="${CERTIFICATE_TEXT.checking}"`);
    expect(html).not.toContain(CERTIFICATE_TEXT.checkPending);
  });

  it('檢查沒有完成：顯示錯誤與「重新檢查」', () => {
    const html = render(generated, { send: send({ check: { status: 'error', message: '連線失敗，請檢查網路後再試。' } }) });
    expect(html).toContain('連線失敗，請檢查網路後再試。');
    expect(has(html, CERTIFICATE_TEXT.recheck)).toBe(true);
  });

  it('專任管理人員選單：用共用的 PractitionerAssignmentPanel，帶席位的名稱與提示', () => {
    const html = render(generated, base);
    expect(html).toContain(CERTIFICATE_TEXT.practitionerHint);
    expect(html).toContain('專任管理人員（租賃住宅管理人員）');
    expect(html).toContain('>執業主體<');
    expect(html).toContain('>執業人員<');
  });

  it('候選清單讀取中與讀不到', () => {
    expect(render(generated, { send: send({ options: { status: 'loading' } }) })).toContain(`aria-label="${CERTIFICATE_TEXT.optionsLoading}"`);
    const failed = render(generated, { send: send({ options: { status: 'unavailable', message: '沒有權限，或點交證明不存在。' } }) });
    expect(failed).toContain(CERTIFICATE_TEXT.optionsUnavailable);
    expect(failed).toContain('沒有權限，或點交證明不存在。');
  });

  it('沒選人而且檢查通過：說明沿用合約上的專任管理人員', () => {
    expect(render(generated, base)).toContain(CERTIFICATE_TEXT.usingContractDefault);
  });

  it('內容與產出時不一致：警示，不顯示送簽前的選單與檢查，沒有送簽按鈕', () => {
    const html = render(ready(certificate({ contentIntact: false })), base);
    expect(html).toContain(CERTIFICATE_TEXT.notIntactTitle);
    expect(html).not.toContain(CERTIFICATE_TEXT.signersTitle);
    expect(html).not.toContain(CERTIFICATE_TEXT.practitionerHint);
    expect(html).toContain(CERTIFICATE_TEXT.intactBlocked);
  });

  it('不能寫入：只看得到狀態，沒有按鈕與選單', () => {
    const html = render(generated, { canWrite: false });
    expect(html).toContain('>待送簽<');
    expect(controls(html)).toEqual([]);
    expect(html).not.toContain(CERTIFICATE_TEXT.practitionerHint);
  });

  it('租賃代管案件的簽署人當事人欄不出現（席位沒有 partyRole），轉租與包租案件才有', () => {
    expect(render(generated, base)).not.toContain('的當事人簽署人');
    const sublease: SeatOptions = { ...MANAGED_OPTIONS, seats: [{ ...MANAGED_SEAT, partyRole: 'party_a', entities: [{ ...MANAGED_SEAT.entities[0], partySigners: [{ id: 'ps-wang', name: '王建國' }] }] }] };
    expect(render(generated, { caseKind: 'sublease', send: send({ options: { status: 'ready', options: sublease } }) })).toContain('包租業的當事人簽署人');
  });
});

describe('簽署中', () => {
  const signing = ready(certificate({ state: 'signing', sentAt: '2026-11-29T02:00:00.000Z' }));
  it('狀態標籤、送簽時間與「撤回」；不寫輪到誰', () => {
    const html = render(signing);
    expect(html).toContain('>簽署中<');
    expect(html).toContain(`${CERTIFICATE_TEXT.sentAt}：2026-11-29`);
    expect(controls(html)).toEqual([CERTIFICATE_TEXT.withdraw]);
    expect(html).not.toContain('輪到');
  });

  it('案件已進入結算中：撤回仍在', () => {
    expect(controls(render(signing, { caseState: 'settling' }))).toEqual([CERTIFICATE_TEXT.withdraw]);
  });
});

describe('已完成', () => {
  const completed = ready(certificate({ state: 'completed', completedAt: '2026-11-30T02:00:00.000Z' }));
  it.each(['move_out', 'settling', 'closed'])('案件 %s：顯示完成的狀態與下載已簽 PDF', (caseState) => {
    const html = render(completed, { caseState, kind: 'move_out' });
    expect(html).toContain('>已完成<');
    expect(html).toContain(`${CERTIFICATE_TEXT.completedAt}：2026-11-30`);
    expect(has(html, CERTIFICATE_TEXT.download)).toBe(true);
    expect(html).toContain(`href="/api/cases/${CASE_ID}/inspections/${REC_ID}/certificates/${CERT_ID}/signed-pdf"`);
  });

  it('不能寫入的使用者也看得到下載', () => {
    expect(has(render(completed, { canWrite: false }), CERTIFICATE_TEXT.download)).toBe(true);
  });

  it('內容與產出時不一致：警示，下載停用且沒有連結', () => {
    const html = render(ready(certificate({ state: 'completed', contentIntact: false })));
    expect(html).toContain(CERTIFICATE_TEXT.notIntactTitle);
    expect(html).not.toContain('signed-pdf');
  });
});

describe('已失效', () => {
  it.each(Object.entries(CERTIFICATE_LAPSE_REASON_TEXT))('原因 %s：寫出原因，只有「重新產出」', (reason, text) => {
    const html = render(ready(certificate({ state: 'lapsed', lapseReason: reason as never, lapsedAt: '2026-11-29T05:00:00.000Z' })));
    expect(html).toContain('>已失效<');
    expect(html).toContain(`${CERTIFICATE_TEXT.lapseReasonLabel}：${text}`);
    expect(controls(html)).toEqual([CERTIFICATE_TEXT.regenerate]);
  });

  it('列表有新的一列與舊的失效的一列：畫面顯示最新的一列', () => {
    const html = render(ready(certificate({ id: 'NEW', state: 'signing', sentAt: '2026-11-29T02:00:00.000Z' }), certificate({ id: 'OLD', state: 'lapsed', lapseReason: 'declined' })));
    expect(html).toContain('>簽署中<');
    expect(html).not.toContain('>已失效<');
  });
});

describe('失敗訊息', () => {
  it('操作失敗時顯示在按鈕上方，可以關閉', () => {
    const html = render(ready(), { failure: '點交紀錄還沒確認完成，不能產出點交證明。' });
    expect(html).toContain('點交紀錄還沒確認完成，不能產出點交證明。');
    expect(html).toContain('ant-alert-error');
  });
});
