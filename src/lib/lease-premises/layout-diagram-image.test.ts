// @vitest-environment node
import sharp from 'sharp';
import { describe, expect, it, vi } from 'vitest';
import { renderListingPhoto } from '../listings/photo-image';
import { LAYOUT_DIAGRAM_MAX_EDGE, renderLayoutDiagram } from './layout-diagram-image';

// 數同時有幾個 toBuffer 在跑，驗證「一次只處理一張」：拿掉排隊時，同時送進來的會重疊，最大值大於 1。
const probe = vi.hoisted(() => ({ active: 0, max: 0 }));
vi.mock('sharp', async (importOriginal) => {
  const real = ((await importOriginal()) as unknown as { default: typeof sharp }).default;
  const wrapped = (...args: Parameters<typeof real>) => {
    const instance = real(...args);
    const toBuffer = instance.toBuffer.bind(instance) as (...a: unknown[]) => Promise<unknown>;
    (instance as unknown as { toBuffer: unknown }).toBuffer = async (...a: unknown[]) => {
      probe.active += 1;
      probe.max = Math.max(probe.max, probe.active);
      try {
        await new Promise((resolve) => setTimeout(resolve, 15));
        return await toBuffer(...a);
      } finally {
        probe.active -= 1;
      }
    };
    return instance;
  };
  return { default: Object.assign(wrapped, real) };
});

// #1337：位置格局示意圖重新編碼。只存重新編碼過的圖，原始檔與拍攝位置都不留（ADR-0114 的做法）。

/** 左半紅、右半藍，帶 GPS、拍攝時間與相機型號。orientation 6 代表看的時候要順時針轉 90 度。 */
async function phoneImage(width: number, height: number, orientation = 1): Promise<Uint8Array> {
  const half = { width: width / 2, height, channels: 3 as const };
  const blue = await sharp({ create: { ...half, background: '#0000ff' } }).png().toBuffer();
  const jpeg = await sharp({ create: { width, height, channels: 3, background: '#ff0000' } })
    .composite([{ input: blue, left: width / 2, top: 0 }])
    .withExif({
      IFD0: { Make: 'SecretPhone', Model: 'X1' },
      IFD3: { GPSLatitudeRef: 'N', GPSLatitude: '25/1 2/1 1/1', GPSLongitudeRef: 'E', GPSLongitude: '121/1 32/1 36/1' },
    })
    .jpeg()
    .toBuffer();
  return new Uint8Array(orientation === 1 ? jpeg : await sharp(jpeg).keepMetadata().withMetadata({ orientation }).jpeg().toBuffer());
}

describe('位置格局示意圖重新編碼', () => {
  it('輸出 JPEG，長邊不超過 2000 像素，小圖不放大；寬與高是輸出的實際尺寸', async () => {
    expect(LAYOUT_DIAGRAM_MAX_EDGE).toBe(2000);
    const big = await renderLayoutDiagram(await phoneImage(4000, 3000));
    if (!big.ok) throw new Error(big.error);
    expect(await sharp(big.jpeg).metadata()).toMatchObject({ format: 'jpeg', width: 2000, height: 1500 });
    expect([big.width, big.height]).toEqual([2000, 1500]);
    const small = await renderLayoutDiagram(await phoneImage(400, 300));
    if (!small.ok) throw new Error(small.error);
    expect([small.width, small.height]).toEqual([400, 300]);
  });

  it('讀不到任何中繼資料，原檔附在尾端的資料也不在', async () => {
    const source = await phoneImage(800, 600);
    expect((await sharp(source).metadata()).exif, '測試用的圖必須真的帶 EXIF').toBeDefined();
    const r = await renderLayoutDiagram(new Uint8Array(Buffer.concat([source, Buffer.from('SecretTrailer')])));
    if (!r.ok) throw new Error(r.error);
    const meta = await sharp(r.jpeg).metadata();
    expect([meta.exif, meta.xmp, meta.iptc, meta.orientation]).toEqual([undefined, undefined, undefined, undefined]);
    expect(Buffer.from(r.jpeg).toString('latin1')).not.toMatch(/Secret|Exif|GPS/);
  });

  it('照拍攝方向轉正：橫著存的直圖，輸出是直的，原本的左邊在上面', async () => {
    const r = await renderLayoutDiagram(await phoneImage(1200, 900, 6));
    if (!r.ok) throw new Error(r.error);
    expect([r.width, r.height]).toEqual([900, 1200]);
    const { data, info } = await sharp(r.jpeg).raw().toBuffer({ resolveWithObject: true });
    const at = (x: number, y: number) => [...data.subarray((y * info.width + x) * info.channels, (y * info.width + x) * info.channels + 3)];
    expect(at(450, 100)[0]).toBeGreaterThan(200);
    expect(at(450, 1100)[2]).toBeGreaterThan(200);
  });

  it('透明的 PNG 補成白底', async () => {
    const png = await sharp({ create: { width: 40, height: 40, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } }).png().toBuffer();
    const r = await renderLayoutDiagram(new Uint8Array(png));
    if (!r.ok) throw new Error(r.error);
    expect((await sharp(r.jpeg).metadata()).hasAlpha).toBe(false);
    expect([...(await sharp(r.jpeg).raw().toBuffer()).subarray(0, 3)].every((v) => v > 250)).toBe(true);
  });

  it('壞檔與像素數超過上限的檔案拒收，不丟例外；上限與刊登照片相同', async () => {
    expect(await renderLayoutDiagram(new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4]))).toEqual({ ok: false, error: 'unreadable' });
    const huge = new Uint8Array(await sharp({ create: { width: 10_000, height: 8_000, channels: 3, background: '#fff' } }).png().toBuffer());
    expect(await renderLayoutDiagram(huge)).toEqual({ ok: false, error: 'too_many_pixels' });
    expect(await renderListingPhoto(huge)).toEqual({ ok: false, error: 'too_many_pixels' });
    const phone = sharp({ create: { width: 8064, height: 6048, channels: 3, background: '#fff' } });
    expect((await renderLayoutDiagram(new Uint8Array(await phone.clone().jpeg().toBuffer()))).ok).toBe(true);
    expect(await renderLayoutDiagram(new Uint8Array(await phone.clone().png({ progressive: true }).toBuffer()))).toEqual({ ok: false, error: 'too_many_pixels' });
  });

  it('和刊登照片共用同一個排隊：混著同時送進來時一次只處理一張，壞檔不影響後面的', async () => {
    const good = await phoneImage(400, 300);
    probe.active = 0;
    probe.max = 0;
    const results = await Promise.all([renderLayoutDiagram(good), renderListingPhoto(good), renderLayoutDiagram(new Uint8Array([0xff, 0xd8, 0xff])), renderListingPhoto(good), renderLayoutDiagram(good)]);
    expect(results.map((r) => r.ok)).toEqual([true, true, false, true, true]);
    expect(probe.max).toBe(1);
  });
});
