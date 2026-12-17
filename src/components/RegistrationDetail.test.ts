// @vitest-environment node
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { NO_KEY_ANCHOR, ownership, registrationDetail } from '@/components/registration/registration-fixtures';
import { REGISTRATION_LOCKED_NOTE, REGISTRATION_NOTICE, WITHDRAW_CONFIRM } from '@/lib/properties/registration-display';
import type { RegistrationDetail as RegistrationDetailData, RegistrationStep } from '@/lib/types';
import RegistrationDetail from './RegistrationDetail';

// 登錄申請詳情頁（MIL-221 畫面段）。專案沒有 DOM 測試環境，用 react-dom/server 輸出標記來檢查畫面文字。

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: () => undefined, replace: () => undefined, refresh: () => undefined }),
  usePathname: () => '/registrations/R1',
}));

function render(registration: RegistrationDetailData): string {
  return renderToStaticMarkup(createElement(RegistrationDetail, { registration }));
}

const STEPS: RegistrationStep[] = ['awaiting_transcript', 'under_review', 'failed'];

describe('登錄申請詳情：最上方的說明', () => {
  it.each(STEPS)('%s：寫明這是一份登錄申請，平台核對通過後才會成為物件', (step) => {
    const html = render(registrationDetail('R1', step));
    expect(html).toContain(REGISTRATION_NOTICE.title);
    expect(html).toContain('平台核對文件通過後，才會成為物件');
    expect(html.indexOf(REGISTRATION_NOTICE.title)).toBeLessThan(html.indexOf('下一步'));
  });
});

describe('登錄申請詳情：下一步照子狀態', () => {
  it('待交謄本：上傳謄本，請平台核對文件', () => {
    const html = render(registrationDetail('R1', 'awaiting_transcript'));
    expect(html).toContain('上傳謄本，請平台核對文件');
    expect(html).toContain('負責人：你的組織');
    expect(html).toContain('待交謄本');
  });

  it('沒有建號：補上建號', () => {
    const html = render(registrationDetail('R1', 'awaiting_transcript', { anchor: NO_KEY_ANCHOR, ownership: ownership('R1', 'awaiting_transcript', { has_key: false, can_submit: false }) }));
    expect(html).toContain('補上建號，平台才能核對文件');
    expect(html).toContain('補建號');
    expect(html).toContain('這份登錄申請還沒有填建號');
  });

  it('平台核對中：等平台核對，不能修正建號', () => {
    const html = render(registrationDetail('R1', 'under_review'));
    expect(html).toContain('等平台核對文件');
    expect(html).toContain('負責人：平台營運者');
    expect(html).toContain('平台核對中');
    expect(html).toContain('平台正在核對文件，核對完成後才能修正建號');
    expect(html).not.toContain('<span>修正建號</span>');
  });

  it('未通過：依固定的原因修正後重送，原因列在謄本區塊', () => {
    const html = render(registrationDetail('R1', 'failed'));
    expect(html).toContain('依訊息修正，重新送出謄本');
    expect(html).toContain('未通過');
    expect(html).toContain('謄本的建號與你填的建號不符');
    expect(html).toContain('重新送出謄本');
  });

  it('被個案擋住的申請與一般的平台核對中，標記逐字相同', () => {
    // 兩者的子狀態都是 under_review，畫面只讀子狀態與自己的謄本資料
    const normal = render(registrationDetail('R1', 'under_review'));
    const held = render(registrationDetail('R2', 'under_review'));
    expect(held.replaceAll('R2', 'R1')).toBe(normal);
  });
});

describe('登錄申請詳情：入口', () => {
  it.each(STEPS)('%s：沒有新增分租單位、照片、建立案件的入口，用說明代替', (step) => {
    const html = render(registrationDetail('R1', step));
    expect(html).toContain(REGISTRATION_LOCKED_NOTE.title);
    expect(html).toContain('新增分租單位、照片與建立案件，以及把動產放進租賃單位，都必須等物件成立後才能使用');
    // 除了那一段說明，畫面沒有這些字：沒有按鈕、連結或欄位
    const rest = html.replace(REGISTRATION_LOCKED_NOTE.description, '');
    expect(rest).not.toContain('新增分租單位');
    expect(rest).not.toContain('建立案件');
    expect(rest).not.toContain('附屬設備');
    expect(rest).not.toContain('上傳照片');
  });

  it('得修改申請的內容，也有收回申請的按鈕', () => {
    const html = render(registrationDetail('R1', 'under_review'));
    expect(html).toContain('編輯申請內容');
    expect(html).toContain('收回申請');
  });

  it.each(STEPS)('%s：動作是收回，沒有封存與刪除（MIL-233）', (step) => {
    const html = render(registrationDetail('R1', step));
    expect(html).toContain('收回申請');
    expect(html).not.toContain('封存');
    expect(html).not.toContain('刪除');
  });

  it('收回的確認文字是固定的', () => {
    // 確認視窗按下按鈕才出現，這裡只確認文字常數沒有改成別的說法
    expect(WITHDRAW_CONFIRM.title).toBe('確定收回這份登錄申請？');
    expect(WITHDRAW_CONFIRM.ok).toBe('收回申請');
  });

  it('不用「撤回」，不出現別人的資料帶來的字', () => {
    for (const step of STEPS) {
      const html = render(registrationDetail('R1', step));
      expect(html).not.toMatch(/撤回|已有人|重複|撞號|個案/);
    }
  });
});
