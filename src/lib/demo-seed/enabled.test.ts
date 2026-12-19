import { describe, expect, it } from 'vitest';
import { DEMO_SERVICE_NAME, demoDataEnabled } from './enabled';

describe('demoDataEnabled（#955）：示範資料只在示範或測試環境出現', () => {
  it('開發與測試（NODE_ENV 不是 production）啟用', () => {
    expect(demoDataEnabled({ NODE_ENV: 'development' })).toBe(true);
    expect(demoDataEnabled({ NODE_ENV: 'test' })).toBe(true);
    expect(demoDataEnabled({})).toBe(true);
  });

  it('示範站（Cloud Run 服務 rent-poc-demo）啟用', () => {
    expect(demoDataEnabled({ NODE_ENV: 'production', K_SERVICE: DEMO_SERVICE_NAME })).toBe(true);
  });

  it('其他正式環境不啟用：production 建置、不是示範站的服務', () => {
    expect(demoDataEnabled({ NODE_ENV: 'production' })).toBe(false);
    expect(demoDataEnabled({ NODE_ENV: 'production', K_SERVICE: 'rent-poc' })).toBe(false);
  });
});
