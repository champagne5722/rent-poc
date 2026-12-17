import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { DEFAULT_ROUTING } from '@/lib/signature-routing';
import RoutingConditionsPanel from './RoutingConditionsPanel';

// 建約精靈第一步的居間（ADR-0106 決議 8、#855）：由平台依委託租賃案件帶入，使用者不能改。

const BROKER_LABEL = '是否有經紀業者居間';
const render = (brokerMediated: boolean) => renderToStaticMarkup(createElement(RoutingConditionsPanel, { value: { ...DEFAULT_ROUTING, brokerMediated } }));

describe('分流條件區的居間', () => {
  it('沒有生效的委託租賃案件：不顯示', () => {
    expect(render(false)).not.toContain(BROKER_LABEL);
  });

  it('平台帶入居間：顯示來源，不能改', () => {
    const html = render(true);
    expect(html).toContain(BROKER_LABEL);
    expect(html).toContain('這個租賃單位有生效的委託租賃案件，由平台帶入。');
    const inputs = html.split('<input').slice(1).filter((input) => input.includes('type="radio"'));
    expect(inputs.every((input) => input.includes('disabled'))).toBe(true);
  });
});
