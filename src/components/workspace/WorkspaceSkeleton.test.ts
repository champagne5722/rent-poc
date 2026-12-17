// @vitest-environment node
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import WorkspaceSkeleton from './WorkspaceSkeleton';

// 工作區加資訊區的載入骨架（#832）。版面必須和 WorkspaceFrame 對齊，載入完成時才不跳動：
// 同一個根類別（外框因此拿掉留白）、同高的頁首、同寬的資訊區、同樣的底部按鈕列。

const frame = readFileSync(join(__dirname, 'WorkspaceFrame.tsx'), 'utf8');
const render = (props: { footer?: boolean } = {}) => renderToStaticMarkup(createElement(WorkspaceSkeleton, props));

describe('WorkspaceSkeleton', () => {
  it('標示載入中，並沿用 workspace-frame 根類別', () => {
    const html = render();
    expect(html).toContain('aria-busy="true"');
    expect(html).toContain('aria-label="載入中"');
    expect(html).toContain('workspace-frame');
  });

  it('頁首高度與資訊區寬度和 WorkspaceFrame 相同', () => {
    const html = render();
    for (const token of ['h-14', 'w-[300px]', 'border-l', 'lg:flex']) {
      expect(frame, `WorkspaceFrame 沒有 ${token}`).toContain(token);
      expect(html, `骨架沒有 ${token}`).toContain(token);
    }
  });

  it('只有精靈有底部按鈕列：預設沒有，footer 時有', () => {
    expect(render()).not.toContain('<footer');
    expect(render({ footer: true })).toContain('<footer');
  });

  it('骨架不是 main 地標（外框已有唯一的 main）', () => {
    expect(render({ footer: true })).not.toContain('<main');
  });
});

describe('四個頁面的 loading.tsx 用新版骨架', () => {
  const read = (path: string) => readFileSync(join(process.cwd(), path), 'utf8');
  it.each([
    'src/app/cases/[id]/(detail)/loading.tsx',
    'src/app/contracts/[id]/(detail)/loading.tsx',
    'src/app/owner/cases/[id]/loading.tsx',
  ])('%s 用 WorkspaceSkeleton，不再用舊版的詳情骨架', (path) => {
    const source = read(path);
    expect(source).toContain('WorkspaceSkeleton');
    expect(source).not.toContain('DetailPageSkeleton');
  });

  it('草稿續編用有底部按鈕列的 WorkspaceSkeleton，不用舊版的 WizardSkeleton', () => {
    const source = read('src/app/contracts/[id]/edit/loading.tsx');
    expect(source).toMatch(/<WorkspaceSkeleton footer/);
    expect(source).not.toContain('WizardSkeleton');
  });

  it('物件列表用列表骨架，不用舊版的 ListPageSkeleton', () => {
    const source = read('src/app/properties/(list)/loading.tsx');
    expect(source).toContain('PropertyListSkeleton');
    expect(source).not.toContain('ListPageSkeleton');
  });
});
