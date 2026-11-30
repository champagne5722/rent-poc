// @vitest-environment node
import { createElement, type ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { App as AntApp } from 'antd';
import { describe, expect, it, vi } from 'vitest';
import {
  REKEY_APPROVE_BUTTON,
  REKEY_BLOCKED_PREFIX,
  REKEY_CHECK_LABELS,
  REKEY_CONFIRM_ERROR_ID,
  REKEY_CONFIRM_FORM_ID,
  REKEY_CONFIRM_OK,
  REKEY_REASON_DEFAULT_NOTICE,
  REKEY_REASON_LOCKED_NOTICE,
  REKEY_REASON_NOTICE,
  REKEY_REJECT_BUTTON,
  REKEY_REJECT_DEFAULT_REASON,
  REKEY_TRANSCRIPT_LABELS,
} from '@/lib/ownership/rekey-display';
import { REKEY_BLOCKER_MESSAGES } from '@/lib/ownership/messages';
import type { OwnershipReviewDetail } from '@/lib/ownership/desk';
import type { AnchorRekeyBlocker, AnchorRekeyReview } from '@/lib/types';
import RekeyReview, { RekeyComparePanels, RekeyConfirmBody, RekeyConfirmFooter, RekeyDecision, RekeyResultPanel } from './RekeyReview';

// 審核台的修正建號項目（MIL-219 畫面段）：每個狀態的畫面文字、按鈕與提醒。
// 專案沒有 DOM 測試環境，用 react-dom/server 輸出標記檢查。彈出視窗在伺服器端不輸出，所以測內容元件與按鈕列。
// 勾選與送出的互動、焦點移動沒有 DOM 測試環境；送出的內容與 409 的分類在 lib/ownership/rekey-flow.test.ts。

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: () => undefined, replace: () => undefined, refresh: () => undefined }),
  usePathname: () => '/desk/ownership/ITEM1',
}));

type Detail = Pick<OwnershipReviewDetail, 'item' | 'claimantOrgName' | 'claimedKey' | 'claimedKeyNames' | 'fileUrl'>;

function detail(over: { status?: 'open' | 'resolved'; resolution?: string | null; fileUrl?: string | null } = {}): Detail {
  const status = over.status ?? 'open';
  return {
    item: {
      id: '01JITEM000000000000000001',
      type: 'anchor_rekey',
      status,
      resolution: over.resolution ?? null,
      createdAt: '2026-11-20T01:00:00Z',
      resolvedAt: status === 'open' ? null : '2026-11-21T01:00:00Z',
      waitingBusinessMs: 3_600_000,
      overdue: false,
      held: false,
      conflictId: null,
      conflictStatus: null,
    },
    claimantOrgName: '王家',
    claimedKey: { cityCode: 'F', townCode: '18', sectionCode: '0001', buildingNo: '00456', subNo: '000' },
    claimedKeyNames: { cityName: '臺北市', townName: '大安區', sectionName: '龍泉', sectionSubName: '一' },
    fileUrl: 'fileUrl' in over ? (over.fileUrl ?? null) : '/api/desk/ownership/01JITEM000000000000000001/file',
  };
}

function rekey(over: Partial<AnchorRekeyReview> = {}): AnchorRekeyReview {
  return {
    current_key: { city_code: 'F', town_code: '18', section_code: '0001', building_no: '00123', sub_no: '000' },
    claimed_key: { city_code: 'F', town_code: '18', section_code: '0001', building_no: '00456', sub_no: '000' },
    holder_masked: '王○明',
    has_transcript: true,
    transcript_file_name: 'new-transcript.pdf',
    reject_reason: null,
    blocker: null,
    blocker_message: null,
    ...over,
  };
}

const blocked = (blocker: AnchorRekeyBlocker) => rekey({ blocker, blocker_message: REKEY_BLOCKER_MESSAGES[blocker] });

const html = <P extends object>(node: (props: P) => ReactElement | null, props: P) => renderToStaticMarkup(createElement(AntApp, null, createElement(node, props)));

// antd 的按鈕在兩個中文字之間插入空白，所以「核准修正」的標記是「核 准 修 正」。比對時拿掉空白
const squash = (s: string) => s.replace(/\s+/g, '');
const hasButton = (out: string, text: string) => squash(out).includes(`<span>${squash(text)}</span>`);

describe('RekeyComparePanels：比對資料', () => {
  it('並排顯示現在的建號與申請的新建號，新建號有名稱', () => {
    const out = html(RekeyComparePanels, { detail: detail(), rekey: rekey() });
    expect(out).toContain('現在的建號');
    expect(out).toContain('申請的新建號');
    expect(out).toContain('00123-000');
    expect(out).toContain('00456-000');
    expect(out).toContain('臺北市');
    expect(out).toContain('龍泉 一');
  });

  it('顯示申請組織、遮罩的登記名義人，與可開啟的新謄本連結', () => {
    const out = html(RekeyComparePanels, { detail: detail(), rekey: rekey() });
    expect(out).toContain('王家');
    expect(out).toContain('王○明');
    expect(out).toContain('href="/api/desk/ownership/01JITEM000000000000000001/file"');
    expect(out).toContain('target="_blank"');
    expect(out).toContain('new-transcript.pdf');
    expect(out).toContain(REKEY_TRANSCRIPT_LABELS.auditNote);
  });

  it('還沒補傳新謄本：沒有連結，顯示說明', () => {
    const out = html(RekeyComparePanels, { detail: detail({ fileUrl: null }), rekey: rekey({ has_transcript: false, transcript_file_name: null }) });
    expect(out).toContain(REKEY_TRANSCRIPT_LABELS.missing);
    expect(out).not.toContain('href="/api/desk');
    expect(out).not.toContain(REKEY_TRANSCRIPT_LABELS.auditNote);
  });
});

describe('RekeyDecision：可以核准', () => {
  const out = html(RekeyDecision, { itemId: '01JITEM000000000000000001', rekey: rekey() });

  it('有兩項比對的勾選與核准、駁回兩顆送出按鈕', () => {
    expect(out).toContain(REKEY_CHECK_LABELS.key);
    expect(out).toContain(REKEY_CHECK_LABELS.holder);
    expect(out.match(/type="checkbox"/g)?.length).toBe(2);
    expect(hasButton(out, REKEY_APPROVE_BUTTON)).toBe(true);
    expect(hasButton(out, REKEY_REJECT_BUTTON)).toBe(true);
    expect(out.match(/type="submit"/g)?.length).toBe(2);
  });

  it('核准鈕沒有停用', () => {
    const button = out.match(/<button[^>]*>(?:(?!<\/button>).)*核\s*准\s*修\s*正/)?.[0] ?? '';
    expect(button).not.toBe('');
    expect(button).not.toContain('disabled');
  });

  it('駁回原因框：預填預設文字，旁邊固定提醒', () => {
    expect(out).toContain(REKEY_REJECT_DEFAULT_REASON);
    expect(out).toContain(REKEY_REASON_NOTICE);
    // 固定的一句：無論原因框鎖不鎖都在框下（MIL-263 段一）
    expect(out).toContain(REKEY_REASON_DEFAULT_NOTICE);
    expect(out).toContain('新建號已有人持有或有開啟中的個案時，系統會改用預設文字。');
    expect(out).toContain('不得寫別人的資料');
    expect(out).toContain('不得說明新建號為什麼不能用');
    expect(out).not.toContain(REKEY_REASON_LOCKED_NOTICE);
    expect(out).not.toContain('readonly');
  });

  it('原因框是單行輸入，最多 200 字', () => {
    expect(out).toContain('maxLength="200"');
    expect(out).not.toContain('<textarea');
  });

  it('沒有擋下原因的說明', () => {
    expect(out).not.toContain(REKEY_BLOCKED_PREFIX);
  });
});

describe('RekeyDecision：核准被擋下（只能駁回）', () => {
  const noTranscript = html(RekeyDecision, { itemId: 'I1', rekey: rekey({ ...blocked('no_transcript'), has_transcript: false, transcript_file_name: null }) });

  it('顯示擋下原因的說明，核准鈕停用，沒有比對勾選', () => {
    expect(noTranscript).toContain(REKEY_BLOCKED_PREFIX);
    expect(noTranscript).toContain(REKEY_BLOCKER_MESSAGES.no_transcript);
    expect(noTranscript).not.toContain('type="checkbox"');
    const button = noTranscript.match(/<button[^>]*>(?:(?!<\/button>).)*核\s*准\s*修\s*正/)?.[0] ?? '';
    expect(button).toContain('disabled');
    expect(button).toContain('aria-describedby="rekey-blocker"');
  });

  it('駁回仍然可以按，原因框沒有鎖', () => {
    expect(hasButton(noTranscript, REKEY_REJECT_BUTTON)).toBe(true);
    expect(noTranscript).toContain(REKEY_REASON_NOTICE);
    expect(noTranscript).toContain(REKEY_REASON_DEFAULT_NOTICE);
    expect(noTranscript).not.toContain(REKEY_REASON_LOCKED_NOTICE);
  });

  it.each(['merged_anchor', 'not_established', 'node_not_verified', 'has_co_owner', 'roster_co_owned', 'in_use', 'section_invalid'] as const)('%s：核准鈕停用，原因框不鎖', (blocker) => {
    const out = html(RekeyDecision, { itemId: 'I1', rekey: blocked(blocker) });
    expect(out).toContain(REKEY_BLOCKER_MESSAGES[blocker]);
    expect(out).not.toContain(REKEY_REASON_LOCKED_NOTICE);
    expect(out).not.toContain('readonly');
  });

  it.each(['key_in_use', 'conflict_open'] as const)('%s：原因框鎖成預設文字並說明', (blocker) => {
    const out = html(RekeyDecision, { itemId: 'I1', rekey: blocked(blocker) });
    expect(out).toContain(REKEY_BLOCKER_MESSAGES[blocker]);
    expect(out).toContain(REKEY_REASON_LOCKED_NOTICE);
    expect(out).toContain(REKEY_REASON_NOTICE);
    expect(out).toContain(REKEY_REASON_DEFAULT_NOTICE);
    expect(out).toContain(REKEY_REJECT_DEFAULT_REASON);
    const input = out.match(/<input[^>]*id="rekey-reason"[^>]*>/)?.[0] ?? '';
    expect(input).toContain('readOnly');
  });
});

describe('RekeyConfirmBody：確認視窗', () => {
  const keys = { current: 'F 18 0001 建號 00123-000', claimed: 'F 18 0001 建號 00456-000' };

  it('核准：寫出現在與申請的建號、通知與不能更改', () => {
    const out = html(RekeyConfirmBody, { draft: { verdict: 'approve' }, keys });
    expect(out).toContain(`現在的建號：${keys.current}`);
    expect(out).toContain(`申請的新建號：${keys.claimed}`);
    expect(out).toContain('申請人會收到站內通知。');
    expect(out).toContain('決定送出後不能更改。');
    expect(out).not.toContain('<blockquote');
  });

  it('駁回：原文顯示申請人會讀到的原因', () => {
    const out = html(RekeyConfirmBody, { draft: { verdict: 'reject', reason: '請確認謄本與建號', reasonLocked: false }, keys });
    expect(out).toContain('<blockquote');
    expect(out).toContain('請確認謄本與建號');
    expect(out).toContain('申請人能修正後再送一次。');
    expect(out).not.toContain('原因是預設文字');
  });

  it('駁回而且原因被鎖：說明採用預設文字', () => {
    const out = html(RekeyConfirmBody, { draft: { verdict: 'reject', reason: REKEY_REJECT_DEFAULT_REASON, reasonLocked: true }, keys });
    expect(out).toContain('原因是預設文字，不採用你輸入的原因。');
    expect(out).toContain(REKEY_REJECT_DEFAULT_REASON);
  });

  it('錯誤：用 role=alert 顯示，id 讓確認鈕關聯', () => {
    const out = html(RekeyConfirmBody, { draft: { verdict: 'approve' }, keys, error: '網路發生問題' });
    expect(out).toContain(`id="${REKEY_CONFIRM_ERROR_ID}"`);
    expect(out).toContain('role="alert"');
    expect(out).toContain('網路發生問題');
  });

  it('沒有錯誤時不出現 alert', () => {
    expect(html(RekeyConfirmBody, { draft: { verdict: 'approve' }, keys })).not.toContain('role="alert"');
  });
});

describe('RekeyConfirmFooter：確認鈕是原生的送出按鈕', () => {
  it('核准與駁回各有自己的按鈕文字，type=submit 並用 form 屬性對到表單', () => {
    for (const verdict of ['approve', 'reject'] as const) {
      const out = html(RekeyConfirmFooter, { verdict, busy: false, onCancel: () => undefined });
      expect(hasButton(out, REKEY_CONFIRM_OK[verdict])).toBe(true);
      expect(out).toContain('type="submit"');
      expect(out).toContain(`form="${REKEY_CONFIRM_FORM_ID}"`);
      expect(hasButton(out, '取消')).toBe(true);
    }
  });

  it('有錯誤時確認鈕用 aria-describedby 關聯錯誤', () => {
    expect(html(RekeyConfirmFooter, { verdict: 'approve', busy: false, error: '錯', onCancel: () => undefined })).toContain(`aria-describedby="${REKEY_CONFIRM_ERROR_ID}"`);
    expect(html(RekeyConfirmFooter, { verdict: 'approve', busy: false, onCancel: () => undefined })).not.toContain('aria-describedby');
  });

  it('送出中：取消鈕停用', () => {
    const out = html(RekeyConfirmFooter, { verdict: 'reject', busy: true, onCancel: () => undefined });
    expect(out.match(/<button[^>]*disabled[^>]*>(?:(?!<\/button>).)*取\s*消/)).not.toBeNull();
  });
});

describe('RekeyResultPanel：已結案', () => {
  it('已核准：不顯示原因', () => {
    const out = html(RekeyResultPanel, { detail: detail({ status: 'resolved', resolution: 'match' }), rekey: rekey() });
    expect(out).toContain('已核准，物件的建號已更新');
    expect(out).not.toContain('申請人讀到的原因');
  });

  it('已駁回：顯示申請人讀到的原因原文', () => {
    const out = html(RekeyResultPanel, { detail: detail({ status: 'resolved', resolution: 'mismatch' }), rekey: rekey({ reject_reason: REKEY_REJECT_DEFAULT_REASON }) });
    expect(out).toContain('已駁回，物件的建號維持原樣');
    expect(out).toContain('申請人讀到的原因');
    expect(out).toContain(REKEY_REJECT_DEFAULT_REASON);
  });

  it('已被新的項目取代', () => {
    expect(html(RekeyResultPanel, { detail: detail({ status: 'resolved', resolution: 'superseded' }), rekey: rekey() })).toContain('已被新的項目取代');
  });
});

describe('RekeyReview：開著與已結案', () => {
  it('開著：有決定的卡片，沒有結果卡片', () => {
    const out = html(RekeyReview, { detail: detail(), rekey: rekey() });
    expect(out).toContain('核准修正建號');
    expect(out).toContain('駁回修正建號');
    expect(out).not.toContain('決定結果');
  });

  it('已結案：只有結果，沒有核准與駁回的按鈕', () => {
    const out = html(RekeyReview, { detail: detail({ status: 'resolved', resolution: 'match' }), rekey: rekey() });
    expect(out).toContain('決定結果');
    expect(hasButton(out, REKEY_APPROVE_BUTTON)).toBe(false);
    expect(hasButton(out, REKEY_REJECT_BUTTON)).toBe(false);
  });
});
