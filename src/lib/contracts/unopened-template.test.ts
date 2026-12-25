import { describe, expect, it } from 'vitest';
import { unopenedTemplateFor } from './unopened-template';

// 還沒開放給新草稿的範本版本的指定方式（#1492）。只在開發與測試環境有效，沒有設定時無效。

const SET = { NEW_DRAFT_TEMPLATE_VERSIONS: 'lease:7, sublease:4, master_lease:6' };

describe('unopenedTemplateFor', () => {
  it.each(['development', 'test'])('NODE_ENV 是 %s：回指定的版本；沒列的類型回 null', (NODE_ENV) => {
    expect(unopenedTemplateFor('lease', { ...SET, NODE_ENV })).toMatchObject({ id: 'residential-lease', version: 7 });
    expect(unopenedTemplateFor('sublease', { ...SET, NODE_ENV })).toMatchObject({ id: 'sublease-agreement', version: 4 });
    expect(unopenedTemplateFor('master_lease', { ...SET, NODE_ENV })).toMatchObject({ id: 'master-lease-agreement', version: 6 });
    expect(unopenedTemplateFor('management', { ...SET, NODE_ENV })).toBeNull();
  });

  it.each([undefined, '', '  '])('沒有設定（%j）：一律 null', (value) => {
    expect(unopenedTemplateFor('lease', { NODE_ENV: 'development', NEW_DRAFT_TEMPLATE_VERSIONS: value })).toBeNull();
  });

  it.each([
    ['示範站', { NODE_ENV: 'production', K_SERVICE: 'rent-poc-demo' }],
    ['正式環境（Cloud Run）', { NODE_ENV: 'production', K_SERVICE: 'rent-poc' }],
    ['正式建置', { NODE_ENV: 'production' }],
    ['Cloud Run 上 NODE_ENV 設錯', { NODE_ENV: 'development', K_SERVICE: 'rent-poc-demo' }],
    ['沒有 NODE_ENV', {}],
    ['不認得的 NODE_ENV', { NODE_ENV: 'staging' }],
  ])('%s：設定了也無效', (_name, env) => {
    expect(unopenedTemplateFor('lease', { ...SET, ...env })).toBeNull();
    // 內容寫錯也不影響這些環境
    expect(unopenedTemplateFor('lease', { NEW_DRAFT_TEMPLATE_VERSIONS: 'lease:999', ...env })).toBeNull();
  });

  it.each([
    ['沒登錄的版本', 'lease:8'],
    ['已經開放的版本', 'lease:6'],
    ['已經開放的包租版本', 'master_lease:5'],
    ['沒有上限的類型', 'management:6'],
    ['不認得的類型', 'constructor:7'],
    ['格式不對', 'lease=7'],
    ['同一類型寫兩次', 'lease:7,lease:7'],
  ])('%s：拋出例外並說明怎麼寫，不默默忽略', (_name, value) => {
    expect(() => unopenedTemplateFor('lease', { NODE_ENV: 'development', NEW_DRAFT_TEMPLATE_VERSIONS: value })).toThrow(/NEW_DRAFT_TEMPLATE_VERSIONS.*lease:7/);
  });
});
