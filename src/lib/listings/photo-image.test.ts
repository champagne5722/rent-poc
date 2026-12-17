// @vitest-environment node
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { renderListingPhoto } from './photo-image';
import { LISTING_PHOTO_EDGES } from './photo-request';

// #866：照片重新編碼。公開的檔案不得帶拍攝位置、時間與裝置資料（ADR-0113）。

/** 左半紅、右半藍的照片，帶 GPS、拍攝時間、相機型號。orientation 6 代表看的時候要順時針轉 90 度。 */
async function phonePhoto(width: number, height: number, orientation = 1): Promise<Uint8Array> {
  const half = { width: width / 2, height, channels: 3 as const };
  const blue = await sharp({ create: { ...half, background: '#0000ff' } }).png().toBuffer();
  const jpeg = await sharp({ create: { width, height, channels: 3, background: '#ff0000' } })
    .composite([{ input: blue, left: width / 2, top: 0 }])
    .withExif({
      IFD0: { Make: 'SecretPhone', Model: 'X1' },
      IFD2: { DateTimeOriginal: '2026:12:01 10:00:00' },
      IFD3: { GPSLatitudeRef: 'N', GPSLatitude: '25/1 2/1 1/1', GPSLongitudeRef: 'E', GPSLongitude: '121/1 32/1 36/1' },
    })
    .withXmp('<x:xmpmeta xmlns:x="adobe:ns:meta/"><secret>SecretXmp</secret></x:xmpmeta>')
    .jpeg()
    .toBuffer();
  return new Uint8Array(orientation === 1 ? jpeg : await sharp(jpeg).keepMetadata().withMetadata({ orientation }).jpeg().toBuffer());
}

describe('照片重新編碼', () => {
  it('兩種尺寸都讀不到任何中繼資料，原檔附在尾端的資料也不在', async () => {
    const photo = await phonePhoto(2400, 1800);
    const source = await sharp(photo).metadata();
    expect(source.exif, '測試用的照片必須真的帶 EXIF').toBeDefined();
    expect(Buffer.from(photo).includes('SecretXmp'), '測試用的照片必須真的帶 XMP').toBe(true);
    const result = await renderListingPhoto(new Uint8Array(Buffer.concat([photo, Buffer.from('SecretTrailer')])));
    if (!result.ok) throw new Error(result.error);
    for (const bytes of [result.card, result.full]) {
      const meta = await sharp(bytes).metadata();
      expect(meta.format).toBe('webp');
      expect([meta.exif, meta.xmp, meta.iptc, meta.icc, meta.orientation]).toEqual([undefined, undefined, undefined, undefined, undefined]);
      expect(Buffer.from(bytes).toString('latin1')).not.toMatch(/Secret|EXIF|GPS/);
    }
  });

  it('縮到各自的長邊上限，小照片不放大', async () => {
    const sizes = async (photo: Uint8Array) => {
      const r = await renderListingPhoto(photo);
      if (!r.ok) throw new Error(r.error);
      return Promise.all([r.card, r.full].map(async (b) => sharp(b).metadata().then((m) => [m.width, m.height])));
    };
    expect(LISTING_PHOTO_EDGES).toEqual({ card: 800, full: 1600 });
    expect(await sizes(await phonePhoto(2400, 1800))).toEqual([[800, 600], [1600, 1200]]);
    expect(await sizes(await phonePhoto(400, 300))).toEqual([[400, 300], [400, 300]]);
  });

  it('照拍攝方向轉正：橫著存的直照片，輸出是直的，原本的左邊在上面', async () => {
    const r = await renderListingPhoto(await phonePhoto(1200, 900, 6));
    if (!r.ok) throw new Error(r.error);
    const { data, info } = await sharp(r.card).raw().toBuffer({ resolveWithObject: true });
    expect([info.width, info.height]).toEqual([600, 800]);
    const at = (x: number, y: number) => [...data.subarray((y * info.width + x) * info.channels, (y * info.width + x) * info.channels + 3)];
    expect(at(300, 100)[0]).toBeGreaterThan(200);
    expect(at(300, 700)[2]).toBeGreaterThan(200);
  });

  it('透明的 PNG 補成白底', async () => {
    const png = await sharp({ create: { width: 40, height: 40, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } }).png().toBuffer();
    const r = await renderListingPhoto(new Uint8Array(png));
    if (!r.ok) throw new Error(r.error);
    expect((await sharp(r.card).metadata()).hasAlpha).toBe(false);
    expect([...(await sharp(r.card).raw().toBuffer()).subarray(0, 3)].every((v) => v > 250)).toBe(true);
  });

  it('開頭像 JPEG 但內容壞掉、像素數超過上限的檔案，拒收而不是丟例外', async () => {
    expect(await renderListingPhoto(new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4]))).toEqual({ ok: false, error: 'unreadable' });
    const huge = await sharp({ create: { width: 10_000, height: 8_000, channels: 3, background: '#fff' } }).png().toBuffer();
    expect(await renderListingPhoto(new Uint8Array(huge))).toEqual({ ok: false, error: 'too_many_pixels' });
    // 4800 萬像素的手機照片要能收；同樣大小的交錯式 PNG 要整張解開，不收
    const phone = sharp({ create: { width: 8064, height: 6048, channels: 3, background: '#fff' } });
    expect((await renderListingPhoto(new Uint8Array(await phone.clone().jpeg().toBuffer()))).ok).toBe(true);
    expect(await renderListingPhoto(new Uint8Array(await phone.clone().png({ progressive: true }).toBuffer()))).toEqual({ ok: false, error: 'too_many_pixels' });
  });

  it('同時處理好幾張時排隊，壞檔不影響後面的', async () => {
    const good = await phonePhoto(400, 300);
    const results = await Promise.all([good, new Uint8Array([0xff, 0xd8, 0xff]), good].map(renderListingPhoto));
    expect(results.map((r) => r.ok)).toEqual([true, false, true]);
  });
});
