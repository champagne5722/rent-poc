// 部署後驗收：前台列表與租屋頁的示範照片都載得到（#1327）。
// 只讀前台公開頁與公開的 /api/rent/listings，不登入、不上傳、不改刊登，不存截圖。
// 「載得到」是瀏覽器真的把圖解碼出來（img.decode() 成功、寬高大於 0），不只看 HTTP 狀態。
// 換照片之前（程式畫的平面示意圖）與之後（實景照片）都要通過：部署會早於補資料。
// 畫面與 API 的操作由呼叫端以 page、api 傳進來，這個檔不連線，所以判定規則與流程都能用假頁面測試。
import { DEMO_DESCRIPTION, listingIdOf } from './demo-acceptance-map.mjs';

const CARD_LINKS = 'section[aria-label="租屋列表"] a[href^="/rent/listings/"]';
export const PHOTO_SELECTOR = 'img[src^="/api/rent/photos/"]';

/**
 * 在瀏覽器內對每張照片執行：改成立刻載入（沒捲到的圖是延後載入），再解碼，成功回 true。
 * Playwright 把這個函式送進頁面執行，所以必須自給自足，不得引用這個檔的其他東西。
 */
export function decodeImages(imgs) {
  // 同一個網址的圖（桌機的格狀與放大檢視各放一份）只算一張
  const unique = [...new Map(imgs.map((img) => [img.getAttribute('src'), img])).values()];
  return Promise.all(
    unique.map(async (img) => {
      img.loading = 'eager';
      try {
        // 圖一直不回應時 decode() 不會結束，所以限時 15 秒
        await Promise.race([img.decode(), new Promise((_, reject) => setTimeout(() => reject(new Error('逾時')), 15000))]);
        return img.naturalWidth > 0 && img.naturalHeight > 0;
      } catch {
        return false;
      }
    }),
  );
}

/** 在瀏覽器內對列表的每張卡片執行：回 { href, loaded: 每張照片是否解碼成功 }。同樣必須自給自足。 */
export function probeCards(links) {
  return Promise.all(
    links.map(async (link) => {
      const imgs = [...new Map([...link.querySelectorAll('img[src^="/api/rent/photos/"]')].map((img) => [img.getAttribute('src'), img])).values()];
      const loaded = await Promise.all(
        imgs.map(async (img) => {
          img.loading = 'eager';
          try {
            await Promise.race([img.decode(), new Promise((_, reject) => setTimeout(() => reject(new Error('逾時')), 15000))]);
            return img.naturalWidth > 0 && img.naturalHeight > 0;
          } catch {
            return false;
          }
        }),
      );
      return { href: link.getAttribute('href'), loaded };
    }),
  );
}

const countOf = (loaded) => ({ total: loaded.length, ok: loaded.filter(Boolean).length });

/**
 * 判定。listings：/api/rent/listings 的資料（id、description）。cards：列表每張卡片的 { href, loaded }。
 * details：{ [刊登編號]: 租屋頁每張照片是否解碼成功 }。
 * 回傳 { problems, detail }：problems 非空就判失敗；detail 寫進摘要。只有間數與張數，不含編號與地址。
 */
export function judgePhotoLoads({ listings, cards, details }) {
  const problems = [];
  const demoIds = listings.filter((l) => String(l.description ?? '').startsWith(DEMO_DESCRIPTION)).map((l) => l.id);
  if (demoIds.length === 0) problems.push('找不到示範租屋，沒有照片可以驗');
  let listPhotos = 0;
  let detailPhotos = 0;
  let notOnList = 0;
  let withoutPhotos = 0;
  for (const id of demoIds) {
    const card = cards.find((c) => listingIdOf(c.href) === id);
    if (!card) notOnList += 1;
    else {
      const { total, ok } = countOf(card.loaded);
      if (total > 0 && ok < total) problems.push(`列表上的示範租屋有 ${total - ok} 張照片解碼不出圖`);
      listPhotos += ok;
      if (total === 0) withoutPhotos += 1;
    }
    const loaded = details[id];
    if (!loaded) problems.push('有示範租屋的租屋頁打不開');
    else {
      const { total, ok } = countOf(loaded);
      if (total > 0 && ok < total) problems.push(`租屋頁上的示範租屋有 ${total - ok} 張照片解碼不出圖`);
      detailPhotos += ok;
    }
  }
  // 示範刊登全部不在列表頁上，列表那一半就沒驗到：判失敗
  if (demoIds.length > 0 && notOnList === demoIds.length) problems.push('示範租屋都不在列表頁上，列表的照片沒有驗到');
  // 個別示範刊登沒有照片只寫在說明（使用者可能移除過）；全部都沒有照片才失敗
  if (demoIds.length > 0 && listPhotos === 0 && detailPhotos === 0 && problems.length === 0) problems.push('所有示範租屋都沒有照片');
  const notes = [`示範租屋 ${demoIds.length} 間：列表 ${listPhotos} 張、租屋頁 ${detailPhotos} 張照片解碼成功`];
  if (notOnList > 0) notes.push(`${notOnList} 間示範租屋不在列表頁上，只驗租屋頁`);
  if (withoutPhotos > 0) notes.push(`${withoutPhotos} 間示範租屋在列表上沒有照片（不判失敗，可能是使用者移除過）`);
  return { problems: [...new Set(problems)], detail: notes.join('；') };
}

/**
 * 一項驗收：列表與租屋頁的示範照片都解碼得出圖。
 * page 已經是沒登入的 context，api.listings() 回 /api/rent/listings 的 data。
 */
export async function photosFlow({ page, api }) {
  const listings = await api.listings();
  const response = await page.goto('/rent/search');
  if (!response || !response.ok()) throw new Error(`/rent/search 回應 ${response?.status() ?? '無'}`);
  await page.locator(CARD_LINKS).first().waitFor({ timeout: 20_000 }).catch(() => {
    throw new Error('列表頁沒有任何租屋卡片');
  });
  const cards = await page.locator(CARD_LINKS).evaluateAll(probeCards);
  const details = {};
  for (const listing of listings.filter((l) => String(l.description ?? '').startsWith(DEMO_DESCRIPTION))) {
    const opened = await page.goto(`/rent/listings/${listing.id}`);
    if (!opened || !opened.ok()) continue;
    await page.locator(PHOTO_SELECTOR).first().waitFor({ state: 'attached', timeout: 15_000 }).catch(() => undefined);
    details[listing.id] = await page.locator(PHOTO_SELECTOR).evaluateAll(decodeImages);
  }
  const result = judgePhotoLoads({ listings, cards, details });
  if (result.problems.length > 0) throw new Error(`${result.problems.join('；')}。${result.detail}`);
  return { detail: result.detail };
}
