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

  // E2E 在正式建置上跑（#1131，scripts/e2e/run-e2e.sh）：NODE_ENV 一定是 production，靠外殼設定 E2E_DEMO_DATA 宣告自己是測試環境。
  // 只在不是 Cloud Run 時有效：部署的環境一定有 K_SERVICE，設錯這個變數也不會讓正式站出現示範資料。
  it('正式建置的 E2E（E2E_DEMO_DATA=1、不在 Cloud Run）啟用', () => {
    expect(demoDataEnabled({ NODE_ENV: 'production', E2E_DEMO_DATA: '1' })).toBe(true);
  });

  it('在 Cloud Run 上 E2E_DEMO_DATA 無效；值不是 1 也無效', () => {
    expect(demoDataEnabled({ NODE_ENV: 'production', K_SERVICE: 'rent-poc', E2E_DEMO_DATA: '1' })).toBe(false);
    expect(demoDataEnabled({ NODE_ENV: 'production', E2E_DEMO_DATA: 'true' })).toBe(false);
  });
});
