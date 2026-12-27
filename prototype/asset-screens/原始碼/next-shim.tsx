// 單一網頁檔沒有 Next.js：連結與換頁改用網址的 # 段，官方版型不用改。
import type { AnchorHTMLAttributes } from 'react';

const toHash = (href: string) => (href.startsWith('#') ? href : `#${href}`);

export default function Link({ href, prefetch: _p, scroll: _s, replace: _r, ...rest }: AnchorHTMLAttributes<HTMLAnchorElement> & { href: string; prefetch?: boolean; scroll?: boolean; replace?: boolean }) {
  return <a href={toHash(href)} {...rest} />;
}

export const go = (href: string) => {
  window.location.hash = href;
};
export const useRouter = () => ({ push: go, replace: go });
