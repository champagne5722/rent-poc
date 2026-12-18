import { describe, expect, it } from 'vitest';
import type { AccountEmail } from './codes';
import { demoAssetOverview } from './asset-overview';
import { demoAssetDetail } from './asset-detail';

// 資產總覽的示範資料（#889）：連結一律開到看得到的資產詳情。

const TODAY = '2026-12-17';
const overview = (email: string) => demoAssetOverview(email as AccountEmail, TODAY);
const rowOf = (email: string, id: string) => overview(email).sections.flatMap((s) => s.rows).find((r) => r.id === id)!;

describe('點一列開到資產詳情', () => {
  it('成立的不動產開到新版詳情，帶著示範帳號', () => {
    expect(rowOf('lin@example.com', 'RE-01').href).toBe('/properties/RE-01?ui=next&account=lin%40example.com');
  });

  it('還沒成立的登錄申請沒有詳情', () => {
    expect(rowOf('huang@example.com', 'RA-19').href).toBeNull();
  });

  it('放在物件裡的動產開到它所在物件的詳情；沒有位置的動產沒有連結', () => {
    expect(rowOf('lin@example.com', 'MV-01').href).toBe('/properties/RE-01?ui=next&account=lin%40example.com');
    expect(rowOf('lin@example.com', 'MV-08').href).toBeNull();
  });

  it('每個連結的目的地，這個帳號都打得開（詳情不是找不到）', () => {
    for (const email of ['lin@example.com', 'chen.ming@example.com', 'haoju.admin@example.com', 'chang@example.com', 'huang@example.com', 'e.partner1@example.com', 'd.admin@example.com', 'c.admin@example.com']) {
      for (const s of overview(email).sections)
        for (const r of s.rows) {
          if (!r.href) continue;
          const id = decodeURIComponent(r.href.split('?')[0]!.split('/')[2]!);
          expect(demoAssetDetail(email as AccountEmail, id, TODAY), `${email} ${r.id}`).not.toBeNull();
        }
    }
  });
});
