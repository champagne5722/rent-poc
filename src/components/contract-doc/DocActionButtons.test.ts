// @vitest-environment node
import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: () => undefined, refresh: () => undefined }) }));

import { VOID_DIALOG_WARNING } from './DocActionButtons';

describe('撤回確認視窗的警語（#1118）', () => {
  it('用術語表的「撤回」與「已撤回」，不稱作廢', () => {
    expect(VOID_DIALOG_WARNING).not.toContain('作廢');
    expect(VOID_DIALOG_WARNING).toContain('撤回後合約進入已撤回');
    expect(VOID_DIALOG_WARNING).toContain('複製成新草稿');
  });
});

describe('術語表「簽署連結」條目（#1118）', () => {
  it('不再寫模擬按鈕推進簽署', () => {
    const glossary = readFileSync(`${process.cwd()}/GLOSSARY.md`, 'utf8');
    const start = glossary.indexOf('**簽署連結（Sign Link）**');
    const entry = glossary.slice(start, glossary.indexOf('**拒簽（Decline）**'));
    expect(entry).not.toContain('模擬按鈕');
    expect(entry).toContain('mock 環境沒有連結');
  });
});
