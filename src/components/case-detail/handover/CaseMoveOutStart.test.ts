// @vitest-environment node
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { END_REASON_PRIVACY_HINT } from '@/lib/inspection-records/end-reason';
import { readRepoFile } from '@/lib/ui-structure/source-scan';
import { HandoverBody, type HandoverBodyProps } from './CaseHandover';
import CaseMoveOutStart, { MoveOutFields, moveOutConfirmText } from './CaseMoveOutStart';
import { emptyMoveOutForm, MUTUAL_TERMINATION_TEXT, type MoveOutForm } from './move-out-start';

// 發起退租與結束原因（#1043）：入口誰看得到、欄位怎麼出現、提示與確認的文字。網路呼叫的形狀在 move-out-api.test.ts。

vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: () => undefined, push: () => undefined }),
}));

const text = (html: string) => html.replace(/<[^>]+>/g, '|');
const fields = (caseKind: string, form: Partial<MoveOutForm>, errors = {}) =>
  renderToStaticMarkup(
    createElement(MoveOutFields, {
      scope: 's',
      caseKind,
      form: { ...emptyMoveOutForm(), ...form },
      errors,
      onChange: () => () => undefined,
    }),
  );

describe('入口', () => {
  const body = (over: Partial<HandoverBodyProps>) =>
    renderToStaticMarkup(
      createElement(HandoverBody, {
        caseId: 'C1',
        caseKind: 'lease',
        caseState: 'active',
        businessType: 'self_managed',
        members: [],
        creating: null,
        createFailure: null,
        onCreate: () => undefined,
        onChanged: () => undefined,
        onChangedCase: () => undefined,
        load: { status: 'ready', views: [], canWrite: true },
        ...over,
      }),
    );

  it('生效中、能寫入：點交區下面有「發起退租」按鈕', () => {
    expect(body({})).toMatch(/<button[^>]*>發起退租<\/button>/);
  });
  it('不能寫入：沒有入口', () => {
    expect(body({ load: { status: 'ready', views: [], canWrite: false } })).not.toContain('發起退租');
  });
  it('退租中：已經發起，沒有入口', () => {
    expect(body({ caseState: 'move_out' })).not.toContain('發起退租');
  });
  it('入口的彈窗在按下之前不出現', () => {
    const html = renderToStaticMarkup(createElement(CaseMoveOutStart, { caseId: 'C1', caseKind: 'lease' }));
    expect(html).not.toContain('role="dialog"');
    expect(html).not.toContain('role="alertdialog"');
  });
});

describe('欄位', () => {
  it('租賃案件：選項是到期與雙方同意提前終止，沒有舊的「提前終止」；寫明一方通知還不能登記', () => {
    const html = fields('lease', {});
    expect(text(html)).toContain('結束原因（選填）');
    expect(html).toMatch(/value="expiry"[^>]*>到期<\/option>/);
    expect(html).toMatch(/value="mutual_termination"[^>]*>雙方同意提前終止<\/option>/);
    expect(html).not.toContain('value="early_termination"');
    expect(text(html)).toContain(MUTUAL_TERMINATION_TEXT.otherCases);
    expect(MUTUAL_TERMINATION_TEXT.otherCases).toContain('一方通知');
    expect(html).not.toContain('終止日');
  });
  it('包租案件：選項照舊是到期與提前終止，沒有雙方同意', () => {
    const html = fields('master_lease', {});
    expect(html).toMatch(/value="early_termination"[^>]*>提前終止<\/option>/);
    expect(html).not.toContain('mutual_termination');
    expect(text(html)).not.toContain(MUTUAL_TERMINATION_TEXT.otherCases);
  });
  it('選到期：沒有其他欄位', () => {
    expect(fields('lease', { endReason: 'expiry' })).not.toContain('終止日');
  });
  it('選雙方同意提前終止：出現同意日、終止日與選填的補充說明；寫明補償由雙方談、系統不計算', () => {
    const html = fields('lease', { endReason: 'mutual_termination' });
    const shown = text(html);
    expect(shown).toContain('雙方同意的日期');
    expect(shown).toContain('終止日');
    expect(shown).toContain('補充說明（選填）');
    expect(shown).toContain(MUTUAL_TERMINATION_TEXT.recordOnly);
    expect(MUTUAL_TERMINATION_TEXT.recordOnly).toContain('系統不計算');
    // 不套用單方終止的上限，也不寫法律結論
    expect(shown).not.toMatch(/一個月租金|最多|上限|依法|有效|無效/);
    expect(html).toContain(END_REASON_PRIVACY_HINT);
    expect(shown).not.toContain('提前終止的原因');
    expect(html).not.toContain('是不是屋主提前終止');
  });
  it('包租案件提前終止：多一欄「是不是屋主提前終止」；選是才出現知悉日', () => {
    expect(text(fields('master_lease', { endReason: 'early_termination' }))).toContain('是不是屋主提前終止');
    expect(
      fields('master_lease', {
        endReason: 'early_termination',
        byLessor: 'no',
      }),
    ).not.toContain('知悉日');
    expect(
      text(
        fields('master_lease', {
          endReason: 'early_termination',
          byLessor: 'yes',
        }),
      ),
    ).toContain('知悉日');
  });
  it('錯誤文字連到欄位（aria-invalid 與 aria-describedby）', () => {
    const html = fields('lease', { endReason: 'mutual_termination' }, { terminationDate: '請填終止日，必須是存在的日期。' });
    expect(html).toContain('aria-invalid="true"');
    expect(html).toContain('請填終止日，必須是存在的日期。');
  });
});

describe('再次確認', () => {
  it('提前終止：標題寫「提前終止並發起退租」，寫出終止日與不能刪除', () => {
    const c = moveOutConfirmText({
      ...emptyMoveOutForm(),
      endReason: 'early_termination',
      terminationDate: '2026-12-31',
      reason: 'x',
    });
    expect(c.title).toContain('提前終止');
    expect(c.lines.join('')).toContain('2026-12-31');
    expect(c.lines.join('')).toContain('無法刪除');
    expect(c.lines.join('')).toContain('不能取消退租');
  });
  it('雙方同意提前終止：寫出同意日與終止日、寫入後不能刪除，以及記錯時怎麼更正', () => {
    const c = moveOutConfirmText({ ...emptyMoveOutForm(), endReason: 'mutual_termination', agreedOn: '2026-12-20', terminationDate: '2026-12-31' });
    expect(c.title).toContain('雙方同意提前終止');
    const lines = c.lines.join('');
    expect(lines).toContain('2026-12-20');
    expect(lines).toContain('2026-12-31');
    expect(lines).toContain('無法刪除');
    expect(lines).toContain(MUTUAL_TERMINATION_TEXT.correction);
    expect(MUTUAL_TERMINATION_TEXT.correction).toContain('取消退租');
  });
  it('到期與沒填：也要確認，說明發起後的影響', () => {
    expect(
      moveOutConfirmText({
        ...emptyMoveOutForm(),
        endReason: 'expiry',
      }).lines.join(''),
    ).toContain('結束原因：到期');
    expect(moveOutConfirmText(emptyMoveOutForm()).lines.join('')).toContain('退租中');
  });
  it('確認前不呼叫 API：送出只開確認視窗，API 在確認鍵的處理函式裡', () => {
    const src = readRepoFile('src/components/case-detail/handover/CaseMoveOutStart.tsx');
    expect(src).toContain('setConfirmOpen(true)');
    expect(src.indexOf('startMoveOut(caseId')).toBeGreaterThan(src.indexOf('const onSend'));
    expect(src.slice(src.indexOf('const onAsk'), src.indexOf('const onSend'))).not.toContain('startMoveOut(');
  });
  it('屋主提前終止包租：發起後先顯示五日內通知的提醒，關掉才重新讀取頁面', () => {
    const src = readRepoFile('src/components/case-detail/handover/CaseMoveOutStart.tsx');
    expect(src).toContain('moveOutNoticeText(subleaseNotice)');
    expect(src).toMatch(/setNotice\(null\);\s*refresh\(\);/);
  });
});
