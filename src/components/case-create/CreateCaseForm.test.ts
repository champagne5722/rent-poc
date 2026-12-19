// @vitest-environment node
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import CreateCaseForm, { type CreateCaseFormProps } from './CreateCaseForm';

// 建立租賃案件的欄位（#946）：選資產、選業務，顯示擋下的原因與去處。
const text = (html: string) => html.replace(/<[^>]+>/g, '|');
const render = (props: Partial<CreateCaseFormProps>) =>
  renderToStaticMarkup(createElement(CreateCaseForm, { choices: null, selectedId: '', onSelect: () => undefined, notice: null, ...props }));

describe('CreateCaseForm', () => {
  it('資產已知：只寫資產名稱，業務是租賃案件', () => {
    const t = text(render({ fixedAsset: { id: 'P1', title: '信義路 1 號' } }));
    expect(t).toContain('信義路 1 號');
    expect(t).toContain('租賃案件');
    expect(render({ fixedAsset: { id: 'P1', title: '信義路 1 號' } })).not.toContain('選擇資產');
  });

  it('要選資產：載入中、沒有資產、有選項（未核對的標明）', () => {
    expect(text(render({}))).toContain('載入資產中');
    expect(text(render({ choices: [] }))).toContain('目前沒有可以建立案件的資產');
    const html = render({
      choices: [
        { id: 'A', title: '信義路 1 號', blocked: null },
        { id: 'B', title: '中山路 2 號', blocked: { message: '物件尚未通過平台的文件核對', next: { href: '/properties/B', label: '查看物件的核對狀態' } } },
      ],
    });
    expect(html).toContain('選擇資產');
    expect(html).toContain('信義路 1 號');
    expect(html).toContain('中山路 2 號（尚未核對）');
  });

  it('擋下的原因與去處：role=alert，連結指向去處', () => {
    const html = render({ fixedAsset: { id: 'B', title: '中山路 2 號' }, notice: { message: '物件尚未通過平台的文件核對', next: { href: '/properties/B', label: '查看物件的核對狀態' } } });
    expect(html).toMatch(/role="alert"/);
    expect(text(html)).toContain('物件尚未通過平台的文件核對');
    expect(html).toMatch(/<a[^>]*href="\/properties\/B"[^>]*>查看物件的核對狀態<\/a>/);
    expect(render({ fixedAsset: { id: 'B', title: 'x' } })).not.toContain('role="alert"');
  });
});
