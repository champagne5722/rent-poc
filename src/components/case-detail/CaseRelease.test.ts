// @vitest-environment node
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { CaseDetailRelease } from '@/lib/case-detail/release';
import { CASE_RELEASE_TEXT } from '@/lib/labels/mandate-end-labels';
import { readRepoFile } from '@/lib/ui-structure/source-scan';
import CaseRelease, { CaseOwnerActions, releaseLines } from './CaseRelease';

// 新版案件詳情的「結束此案件」（#1784）。什麼時候出現由 prepaid-termination-proxy-owner.route.test.ts 驗，這裡驗畫面。

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: () => undefined, refresh: () => undefined, replace: () => undefined }) }));

const render = (view: CaseDetailRelease) => renderToStaticMarkup(createElement(CaseRelease, { caseId: 'C1', view }));
const trigger = (html: string) => html.match(/<button[^>]*>結束此案件<\/button>/)?.[0] ?? '';

describe('結束此案件', () => {
  it('管理員：有按鈕，是 danger 樣式；確認視窗在按下之前不出現', () => {
    const html = render({ canRelease: true, ownerCannotSignIn: false });
    expect(trigger(html)).toContain('text-destructive');
    expect(html).not.toContain('role="alertdialog"');
  });
  it('業務人員：只有說明，沒有按鈕', () => {
    const html = render({ canRelease: false, ownerCannotSignIn: false });
    expect(trigger(html)).toBe('');
    expect(html).toContain(CASE_RELEASE_TEXT.hostStaff);
  });
  it('屋主不能登入：不請屋主按，寫由管理員結束', () => {
    for (const canRelease of [true, false]) {
      const text = releaseLines({ canRelease, ownerCannotSignIn: true }).join('');
      expect(text).toContain('由業者的管理員結束這個案件');
      expect(text).not.toContain('屋主按');
      expect(text).not.toContain('屋主不上線');
    }
  });
  it('屋主能登入：照舊請屋主按，管理員也能結束', () => {
    expect(releaseLines({ canRelease: true, ownerCannotSignIn: false })).toEqual([CASE_RELEASE_TEXT.hostLead, CASE_RELEASE_TEXT.hostAdmin, CASE_RELEASE_TEXT.ownerOutside]);
  });
  it('確認視窗寫明後果；概況裡排在取消應收期別的後面', () => {
    expect(readRepoFile('src/components/case-detail/CaseRelease.tsx')).toMatch(/AlertDialogDescription>\{CASE_RELEASE_TEXT\.confirmBody/);
    const page = readRepoFile('src/components/case-detail/CaseDetailNext.tsx');
    expect(page).toMatch(/\{host && detail\.release && \(\s*<>\s*<PendingCancelPeriods caseId=\{detail\.id\} \/>\s*<CaseRelease /);
  });

  it('屋主在新版案件頁：有通往屋主案件頁的連結，寫明那裡能做什麼；概況裡取消的區塊排在它前面', () => {
    const html = renderToStaticMarkup(createElement(CaseOwnerActions, { href: '/owner/cases/C1' }));
    expect(html).toMatch(/<a[^>]*href="\/owner\/cases\/C1"[^>]*>前往屋主的案件頁<\/a>/);
    expect(html).toContain(CASE_RELEASE_TEXT.ownerActionsLead);
    const page = readRepoFile('src/components/case-detail/CaseDetailNext.tsx');
    expect(page).toMatch(/\{!host && detail\.ownerActions && \(\s*<>\s*<PendingCancelPeriods caseId=\{detail\.id\} \/>\s*<CaseOwnerActions /);
  });
});
