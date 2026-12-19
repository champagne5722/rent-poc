// @vitest-environment node
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { App as AntApp } from 'antd';
import { describe, expect, it } from 'vitest';
import { mockSignActions } from '@/lib/contract-detail';
import type { ContractType } from '@/lib/labels';
import { CERTIFICATE_TEXT } from '@/lib/labels/certificate-labels';
import { certificate } from './certificate-fixtures';
import { CertificateSigningAidView, type CertificateSigningAidState } from './CertificateSigningAid';
import { InspectionCertificateSectionBody, type InspectionCertificateSectionBodyProps } from './InspectionCertificateSection';

// 點交證明送簽後的「取得簽署連結」與 mock 模式的模擬簽署（MIL-267）。
// 專案沒有 DOM 測試環境，用 react-dom/server 輸出標記檢查畫面文字。網路與狀態在 hook，這裡測它交給畫面的狀態。

const noop = () => undefined;
const BUTTON = '取得王大同的簽署連結';

const aid = (extra: Partial<CertificateSigningAidState> = {}): CertificateSigningAidState => ({
  info: { status: 'ready', info: { mode: 'live', currentSigner: { role: 'party_b', name: '王大同' }, pendingCount: 3 } },
  outcome: null,
  linkLoading: false,
  simulating: false,
  onFetchLink: noop,
  onSimulate: noop,
  ...extra,
});
const mockAid = (pendingCount: number, role: 'party_a' | 'party_b' | 'practitioner' = 'party_b') =>
  aid({ info: { status: 'ready', info: { mode: 'mock', currentSigner: { role, name: '王大同' }, pendingCount } } });

const render = (state: CertificateSigningAidState, contractType: ContractType = 'lease') =>
  renderToStaticMarkup(createElement(AntApp, null, createElement(CertificateSigningAidView, { state, contractType })));
const controls = (html: string): string[] =>
  [...html.matchAll(/<(?:button|a)\b[^>]*>(.*?)<\/(?:button|a)>/g)].map((m) => m[1].replace(/<[^>]+>/g, '').replace(/\s+/g, ''));

/** 外層的 App 容器之外沒有任何內容。 */
const empty = (html: string) => html.replace(/^<div[^>]*ant-app[^>]*>/, '').replace(/<\/div>$/, '') === '';

describe('正式與 sandbox 模式：取得簽署連結', () => {
  it('按鈕寫出簽署人姓名，沒有模擬按鈕，也沒有重寄通知', () => {
    const html = render(aid());
    expect(controls(html)).toEqual([BUTTON]);
    expect(html).not.toContain('模擬');
  });

  it('複製成功：回饋寫明是哪一位，role=status，畫面沒有網址與連結', () => {
    const html = render(aid({ outcome: { kind: 'copied', name: '王大同', message: '已複製王大同的簽署連結' } }));
    expect(html).toContain('已複製王大同的簽署連結');
    expect(html).toContain('role="status"');
    expect(html).not.toContain('href=');
    expect(html).not.toContain('<input');
  });

  it('瀏覽器擋下複製：role=alert，寫明無法複製與原因，有「再試一次」，沒有重寄時不指向重寄，沒有網址', () => {
    const html = render(aid({ outcome: { kind: 'copy_blocked', name: '王大同', cause: 'denied', title: '無法複製王大同的簽署連結', message: '瀏覽器不允許寫入剪貼簿。請允許這個網站使用剪貼簿，再按「再試一次」。' } }));
    expect(html).toContain('role="alert"');
    expect(html).toContain('無法複製王大同的簽署連結');
    expect(html).toContain('瀏覽器不允許寫入剪貼簿');
    expect(controls(html)).toEqual([BUTTON, '再試一次']);
    expect(html).not.toContain('重寄簽署通知');
    expect(html).not.toContain('href=');
    expect(html).not.toContain('<input');
  });

  it('取得失敗：role=alert，寫明原因與稍後再按', () => {
    const html = render(aid({ outcome: { kind: 'fetch_failed', message: '取得簽署連結失敗：沒有待簽方。請稍後再按一次。' } }));
    expect(html).toContain('role="alert"');
    expect(html).toContain('沒有待簽方');
  });

  it('載入中時按鈕顯示載入狀態', () => {
    expect(render(aid({ linkLoading: true }))).toContain('ant-btn-loading');
  });
});

describe('mock 模式：模擬簽署', () => {
  it('不是最後一位：模擬簽署與模擬拒簽，沒有「取得簽署連結」', () => {
    const html = render(mockAid(3));
    expect(controls(html)).toEqual(['模擬承租人簽署', '模擬承租人拒簽']);
    expect(html).toContain('模擬 webhook');
    expect(controls(html)).not.toContain(BUTTON);
  });

  it('最後一位乙方：簽署完成事件，仍有拒簽', () => {
    expect(controls(render(mockAid(1)))).toEqual(['模擬承租人簽署完成', '模擬承租人拒簽']);
  });

  it('最後一位甲方：只有簽署完成，沒有拒簽', () => {
    expect(controls(render(mockAid(1, 'party_a')))).toEqual(['模擬出租人簽署完成']);
  });

  it('稱謂依案件的合約類型：轉租案件的甲方', () => {
    expect(controls(render(mockAid(3, 'party_a'), 'sublease'))[0]).toBe('模擬包租業簽署');
  });

  it('模擬中時按鈕停用', () => {
    expect(render({ ...mockAid(3), simulating: true })).toContain('disabled');
  });
});

describe('沒有東西可以操作的狀態', () => {
  it('讀取中：不畫任何東西', () => {
    expect(empty(render(aid({ info: { status: 'loading' } })))).toBe(true);
  });

  it('讀不到簽署進度：寫出原因，沒有按鈕', () => {
    const html = render(aid({ info: { status: 'unavailable' } }));
    expect(html).toContain(CERTIFICATE_TEXT.signingUnavailable);
    expect(controls(html)).toEqual([]);
  });

  it('沒有當前簽署人（已全部簽完或任務不在簽署中）：不畫任何東西', () => {
    expect(empty(render(aid({ info: { status: 'ready', info: { mode: 'live', currentSigner: null, pendingCount: 0 } } })))).toBe(true);
  });
});

describe('模擬按鈕的事件與合約頁一致', () => {
  it('同一個函式產生：合約與點交證明只差成功訊息裡的文件名稱', () => {
    const contract = mockSignActions({ role: 'party_b', pendingCount: 1, contractType: 'lease', subject: '合約' });
    const cert = mockSignActions({ role: 'party_b', pendingCount: 1, contractType: 'lease', subject: '點交證明' });
    expect(cert.map((a) => [a.event, a.label])).toEqual(contract.map((a) => [a.event, a.label]));
    expect(contract[0].message).toBe('已模擬承租人簽署，合約完成');
    expect(cert[0].message).toBe('已模擬承租人簽署，點交證明完成');
  });

  it('不知道待簽人數：甲方視為最後一位，乙方不是', () => {
    expect(mockSignActions({ role: 'party_a', pendingCount: null, contractType: 'lease', subject: '合約' }).map((a) => a.event)).toEqual(['completed']);
    expect(mockSignActions({ role: 'party_b', pendingCount: null, contractType: 'lease', subject: '合約' }).map((a) => a.event)).toEqual(['signed', 'declined']);
  });
});

describe('放進點交證明區塊', () => {
  const base: InspectionCertificateSectionBodyProps = {
    caseId: '01HZ0000000000000000000001',
    inspectionId: '01HZ0000000000000000000010',
    kind: 'move_in',
    caseKind: 'lease',
    caseState: 'active',
    canWrite: true,
    load: { status: 'ready', certificates: [certificate({ state: 'signing', sentAt: '2026-11-29T02:00:00.000Z' })] },
    busy: null,
    failure: null,
    send: null,
    actions: { onGenerate: noop, onSend: noop, onVoid: noop, onDismissFailure: noop },
  };
  const render2 = (extra: Partial<InspectionCertificateSectionBodyProps>) =>
    renderToStaticMarkup(createElement(AntApp, null, createElement(InspectionCertificateSectionBody, { ...base, ...extra })));

  it('簽署中而且能寫入：撤回旁邊有「取得簽署連結」', () => {
    const html = render2({ signingAid: aid() });
    expect(controls(html)).toEqual(['撤回', BUTTON]);
  });

  it('mock 模式：撤回旁邊有模擬按鈕', () => {
    expect(controls(render2({ signingAid: mockAid(3) }))).toEqual(['撤回', '模擬承租人簽署', '模擬承租人拒簽']);
  });

  it('案件進入結算中：簽署中的證明仍有', () => {
    expect(controls(render2({ signingAid: aid(), caseState: 'settling' }))).toContain(BUTTON);
  });

  it('不能寫入：沒有簽署連結與模擬按鈕', () => {
    expect(controls(render2({ signingAid: aid(), canWrite: false }))).toEqual([]);
  });

  it.each(['generated', 'completed', 'lapsed'] as const)('證明是 %s：沒有簽署連結', (state) => {
    const html = render2({ signingAid: aid(), load: { status: 'ready', certificates: [certificate({ state, lapseReason: state === 'lapsed' ? 'voided' : null })] } });
    expect(controls(html)).not.toContain(BUTTON);
  });

  it('沒有傳 signingAid：與沒有這個功能時相同', () => {
    expect(controls(render2({}))).toEqual(['撤回']);
  });
});
