// @vitest-environment node
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import WorkspaceSkeleton from './WorkspaceSkeleton';

// 工作區加資訊區的載入骨架（#832）。版面必須和 WorkspaceFrame 對齊，載入完成時才不跳動：
// 同一個根類別（外框因此拿掉留白）、同高的頁首、同寬的窄欄與屬性欄。

const frame = readFileSync(join(__dirname, 'WorkspaceFrame.tsx'), 'utf8');
const render = () => renderToStaticMarkup(createElement(WorkspaceSkeleton));

describe('WorkspaceSkeleton', () => {
  it('標示載入中，並沿用 workspace-frame 根類別', () => {
    const html = render();
    expect(html).toContain('aria-busy="true"');
    expect(html).toContain('aria-label="載入中"');
    expect(html).toContain('workspace-frame');
  });

  it('頁首高度、窄欄與屬性欄的寬度和 WorkspaceFrame 相同', () => {
    const html = render();
    for (const token of ['h-12', 'max-w-[760px]', 'lg:grid-cols-[minmax(0,1fr)_300px]', 'border-l']) {
      expect(frame, `WorkspaceFrame 沒有 ${token}`).toContain(token);
      expect(html, `骨架沒有 ${token}`).toContain(token);
    }
  });

  it('沒有底部按鈕列', () => {
    expect(render()).not.toContain('<footer');
  });

  it('骨架不是 main 地標（外框已有唯一的 main）', () => {
    expect(render()).not.toContain('<main');
  });
});

describe('四個頁面的 loading.tsx 用新版骨架', () => {
  const read = (path: string) => readFileSync(join(process.cwd(), path), 'utf8');
  // 改寫（#1394）：案件詳情換成官方外觀，載入中改用官方外框裡的同一個詳情元件（CaseDetailNext 的 loading），不再用 WorkspaceSkeleton；另一條測試確認它
  it.each([
    'src/app/contracts/[id]/(detail)/loading.tsx',
    'src/app/owner/cases/[id]/loading.tsx',
  ])('%s 用 WorkspaceSkeleton，不再用舊版的詳情骨架', (path) => {
    const source = read(path);
    expect(source).toContain('WorkspaceSkeleton');
    expect(source).not.toContain('DetailPageSkeleton');
  });

  it('案件詳情（#1394）用官方外框裡的詳情骨架，不再用舊版的詳情骨架', () => {
    const source = read('src/app/cases/[id]/(detail)/loading.tsx');
    expect(source).toContain('<CaseDetailNext status="loading" />');
    expect(source).not.toContain('DetailPageSkeleton');
  });

  it('物件列表用列表骨架，不用舊版的 ListPageSkeleton', () => {
    const source = read('src/app/properties/(list)/loading.tsx');
    expect(source).toContain('PropertyListSkeleton');
    expect(source).not.toContain('ListPageSkeleton');
  });
});
