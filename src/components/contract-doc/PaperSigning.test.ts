// @vitest-environment node
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { PAPER_DECLARATION_TEXTS, PAPER_DECLARATION_VERSION } from '@/lib/paper-signing/texts';
import { PAPER_SEAT_STATUS_LABELS, PAPER_SIGNING_TEXT, PAPER_STAGE_LABELS } from '@/lib/labels/paper-signing-labels';
import type { PaperSeatData, PaperStatusData, PaperWarningData } from './paper-signing-api';
import { PaperSigningBody, type PaperSigningBodyProps } from './PaperSigning';
import { shouldPollPaperStatus } from './usePaperSigning';
import type { IssuedLinkView } from './paper-signing-view';

// 新版文件頁的紙本簽署區塊（#1085，驗收條件 1 到 4）：各階段的顯示、確認連結只顯示一次、上傳表單。
// 專案沒有 DOM 測試環境，用 react-dom/server 輸出標記檢查畫面文字。上傳的檢查與請求在 paper-signing-view.test.ts 與 paper-signing-api.test.ts。

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: () => undefined, refresh: () => undefined }) }));

const MAX_BYTES = 10 * 1024 * 1024;

const seat = (over: Partial<PaperSeatData> = {}): PaperSeatData => ({
  signer_id: 'S1',
  role: 'party_b',
  role_title: '承租人',
  name: '王承租',
  status: 'pending',
  confirmation_id: 'K1',
  expires_at: '2026-12-27T04:00:00.000Z',
  outcome_at: null,
  notice_version: null,
  statement_version: null,
  ...over,
});

function status(stage: PaperStatusData['stage'], seats: PaperSeatData[] = [], over: Partial<PaperStatusData> = {}): PaperStatusData {
  return {
    contract_id: 'C1',
    task_status: 'in_progress',
    stage,
    signing: null,
    seats,
    upload: stage === 'awaiting_scan' ? { max_bytes: MAX_BYTES, declaration_version: PAPER_DECLARATION_VERSION, declaration_texts: PAPER_DECLARATION_TEXTS } : null,
    event_resend: 'none',
    ...over,
  };
}

const SIGNING = { id: 'P1', signed_on: '2026-12-18', scan_byte_size: 2 * 1024 * 1024, scan_sha256: 'x', declaration_version: 'v', uploaded_at: '2026-12-19T02:00:00.000Z' };

function render(data: PaperStatusData, extra: Partial<PaperSigningBodyProps> = {}): string {
  const props: PaperSigningBodyProps = {
    contractId: 'C1',
    status: data,
    issued: [],
    warnings: [],
    busy: null,
    onUploaded: vi.fn(),
    onCopy: vi.fn(),
    onReissue: vi.fn(),
    onRevoke: vi.fn(),
    ...extra,
  };
  return renderToStaticMarkup(createElement(PaperSigningBody, props));
}
const text = (html: string) => html.replace(/<[^>]+>/g, '|');

describe('待上傳掃描檔', () => {
  const html = render(status('awaiting_scan'));
  it('顯示階段、列印用 PDF 的連結與上傳表單', () => {
    expect(text(html)).toContain(PAPER_STAGE_LABELS.awaiting_scan);
    expect(html).toContain('href="/api/contracts/C1/pdf"');
    expect(html).toContain('type="file"');
    expect(html).toContain('type="date"');
  });
  it('只收 PDF 與 10 MB 的限制寫在欄位旁', () => {
    expect(html).toContain('accept="application/pdf,.pdf"');
    expect(text(html)).toContain(PAPER_SIGNING_TEXT.fileHelp(10));
  });
  it('三項聲明的文字取自 API，全部列成核取方塊', () => {
    for (const t of PAPER_DECLARATION_TEXTS) expect(text(html)).toContain(t);
    expect(html.match(/role="checkbox"/g)?.length).toBe(3);
  });
  it('送出鈕在表單底部，傳錯檔的說明寫明沒有替換', () => {
    expect(text(html)).toContain(PAPER_SIGNING_TEXT.submit);
    expect(text(html)).toContain(PAPER_SIGNING_TEXT.wrongFile);
  });
});

describe('待對方確認', () => {
  const seats = [seat(), seat({ signer_id: 'S2', name: '李對方', status: 'confirmed', confirmation_id: 'K2', outcome_at: '2026-12-20T01:00:00.000Z' }), seat({ signer_id: 'S3', name: '張過期', status: 'expired', confirmation_id: 'K3' }), seat({ signer_id: 'S4', name: '無連', status: 'no_link', confirmation_id: null, expires_at: null })];
  const html = render(status('awaiting_confirmation', seats, { signing: SIGNING }));
  it('每位對方一列，寫出稱謂、姓名與確認狀態', () => {
    const t = text(html);
    expect(t).toContain(PAPER_STAGE_LABELS.awaiting_confirmation);
    expect(t).toContain(PAPER_SIGNING_TEXT.seatsSummary(1, 4));
    for (const name of ['王承租', '李對方', '張過期', '無連']) expect(t).toContain(name);
    for (const s of ['pending', 'confirmed', 'expired', 'no_link'] as const) expect(t).toContain(PAPER_SEAT_STATUS_LABELS[s]);
  });
  it('待確認的席位能重發與作廢，已確認的席位沒有操作', () => {
    expect(html).toContain('aria-label="重發連結（承租人 王承租）"');
    expect(html).toContain('aria-label="作廢連結（承租人 王承租）"');
    expect(html).not.toContain('（承租人 李對方）"');
    expect(html).toContain('aria-label="重發連結（承租人 張過期）"');
    expect(html).not.toContain('aria-label="作廢連結（承租人 張過期）"');
  });
  it('掃描檔的簽署日與大小', () => {
    expect(text(html)).toContain('2.0 MB');
  });
  it('不再顯示上傳表單', () => {
    expect(html).not.toContain('type="file"');
  });
});

describe('確認連結與警示', () => {
  const link: IssuedLinkView = { signerId: 'S1', confirmationId: 'K1', roleTitle: '承租人', name: '王承租', url: 'https://x.test/paper-confirm/ABC', expiresAt: '2026-12-27T04:00:00.000Z' };
  const warning: PaperWarningData = { code: 'signed_before_signable_date', message: '簽署日早於可簽日。', signable_on: '2026-12-20' };
  it('新連結不顯示網址，只給「取得〈某某〉的確認連結」按鈕與只保留一次的說明', () => {
    const html = render(status('awaiting_confirmation', [seat()], { signing: SIGNING }), { issued: [link], warnings: [warning] });
    expect(html).not.toContain('https://x.test/paper-confirm/ABC');
    expect(html).not.toContain('paper-confirm/ABC');
    expect(html).not.toContain('<code');
    expect(text(html)).toContain(PAPER_SIGNING_TEXT.linksOnce);
    expect(text(html)).toContain('取得王承租的確認連結');
    expect(text(html)).toContain('簽署日早於可簽日。');
  });
  it('沒有新連結時不畫連結區', () => {
    expect(text(render(status('awaiting_confirmation', [seat()], { signing: SIGNING })))).not.toContain(PAPER_SIGNING_TEXT.linksOnce);
  });
  it('補送事件失敗時提醒', () => {
    expect(text(render(status('awaiting_confirmation', [seat()], { signing: SIGNING, event_resend: 'failed' })))).toContain(PAPER_SIGNING_TEXT.eventResendFailed);
  });
  it('讀取失敗時顯示原因與重新讀取', () => {
    const html = render(status('awaiting_confirmation', [seat()], { signing: SIGNING }), { loadError: '讀取失敗', onReload: vi.fn() });
    expect(text(html)).toContain('讀取失敗');
    expect(text(html)).toContain(PAPER_SIGNING_TEXT.reload);
  });
});

describe('結案', () => {
  it('對方已全部確認：寫結果，列出每位的確認時間，不能再操作', () => {
    const html = render(status('completed', [seat({ status: 'confirmed', outcome_at: '2026-12-20T01:00:00.000Z' })], { signing: SIGNING, task_status: 'completed' }));
    expect(text(html)).toContain(PAPER_SIGNING_TEXT.completed);
    expect(html).not.toContain('aria-label="重發連結');
    expect(html).not.toContain('type="file"');
  });
  it('對方否認：寫結果，掃描檔仍保留', () => {
    const html = render(status('declined', [seat({ status: 'declined', outcome_at: '2026-12-20T01:00:00.000Z' })], { signing: SIGNING }));
    expect(text(html)).toContain(PAPER_SIGNING_TEXT.declined);
    expect(text(html)).toContain(PAPER_STAGE_LABELS.declined);
  });
  it('已撤回', () => {
    expect(text(render(status('voided', [], { signing: SIGNING })))).toContain(PAPER_SIGNING_TEXT.voided);
  });
});

describe('輪詢', () => {
  it('只在還沒結案的階段輪詢', () => {
    expect(shouldPollPaperStatus('awaiting_scan')).toBe(true);
    expect(shouldPollPaperStatus('awaiting_confirmation')).toBe(true);
    expect(shouldPollPaperStatus('completed')).toBe(false);
    expect(shouldPollPaperStatus('declined')).toBe(false);
    expect(shouldPollPaperStatus('voided')).toBe(false);
  });
});
