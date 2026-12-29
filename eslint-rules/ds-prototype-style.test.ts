import { describe, expect, it } from 'vitest';
import rule from './ds-prototype-style.mjs';
import { lintWith } from './ui-structure-lint';

const IMPORT = `import { Alert } from '@/components/reui/official/ui/alert'; import { Button, buttonVariants } from '@/components/reui/official/ui/button'; import { CardContent } from '@/components/reui/official/ui/card'; import { Collapsible, CollapsibleTrigger } from '@/components/reui/official/ui/collapsible'; import { Field, FieldGroup } from '@/components/reui/official/ui/field'; import { Skeleton } from '@/components/reui/official/ui/skeleton'; import { cn } from '@/lib/utils'; import Link from 'next/link';\n`;
const lint = (code: string, options = {}) => lintWith('ds-prototype-style', rule, IMPORT + code, options).map((m) => m.message);

// 官方元件的 className 是允許名單：只准排版用的類別（名單與理由在 ds-prototype-style.mjs）。下面每一列寫一個「不准」的類別。
const BANNED: Record<string, readonly string[]> = {
  高度三種: ['h-12', 'h-full', 'min-h-96', 'min-h-11', 'max-h-1', 'max-h-96', 'size-12', 'size-full', 'aspect-square'],
  直向排版裡當高度用的basis: ['basis-96', 'basis-1/2', 'basis-full', 'md:basis-96'],
  寬度任意值: ['w-[13px]', 'min-w-[40rem]', 'max-w-[10ch]', 'w-(--w)', 'basis-[37px]', '[width:3px]'],
  寬度固定值: ['w-40', 'min-w-96', 'max-w-24'],
  內外距: ['p-4', 'px-8', 'pt-1', 'pe-2', 'ps-2', 'm-2', 'mx-auto', 'mt-4', 'ms-4', 'me-1', 'space-x-4', 'space-y-2'],
  字級行高字距: ['text-lg', 'text-sm', 'text-base', 'leading-8', 'leading-none', 'tracking-wide', 'font-bold', 'font-medium', 'uppercase', 'italic', 'underline', 'antialiased'],
  顏色: ['text-destructive', 'text-primary', 'bg-muted', 'bg-transparent', 'decoration-red-500', 'fill-current', 'stroke-2', 'from-red-500', 'accent-primary', 'caret-primary', 'mix-blend-multiply'],
  邊框: ['border', 'border-0', 'border-2', 'border-primary', 'divide-y', 'outline', 'outline-none', 'ring-2', 'ring-offset-2', 'inset-ring'],
  圓角: ['rounded', 'rounded-none', 'rounded-full', 'rounded-t-lg'],
  陰影: ['shadow', 'shadow-lg', 'shadow-none', 'drop-shadow-md', 'inset-shadow-sm'],
  透明度與濾鏡: ['opacity-50', 'opacity-0', 'blur-sm', 'backdrop-blur', 'brightness-50', 'invert', 'grayscale', 'saturate-0'],
  變形: ['rotate-45', 'translate-x-2', 'skew-x-3', 'transform', 'origin-left', 'perspective-1000'],
  縮放: ['scale-110', 'scale-x-50', 'zoom-in-50'],
  其他不是排版: ['cursor-pointer', 'pointer-events-none', 'absolute', 'fixed', 'z-50', 'animate-spin', 'transition-none', 'duration-300', '[height:3rem]', 'object-cover', 'list-none', 'appearance-none'],
  負值: ['-mt-2', '-translate-x-1', '-order-1', '-w-full'],
  重要標記: ['!w-full', 'w-full!', 'hover:!flex', '!flex', 'md:flex!'],
  變體前綴: ['hover:h-12', 'md:min-h-96', 'data-[state=open]:max-h-1', '[&:hover]:h-12', 'max-sm:px-8', 'dark:bg-muted', 'group-hover:shadow-lg', '**:data-[slot=badge]:h-5', '*:h-12', '[&_svg]:size-10', '[&>span]:flex'],
};
const banned = Object.entries(BANNED).flatMap(([group, list]) => list.map((cls) => [group, cls] as const));

// 寫法：同一個不准的類別換各種組法，或整段看不懂，都要擋。
const BANNED_CODE: [string, string][] = [
  ['cn()', 'const a = <Button className={cn("w-full", "h-12")} />;'],
  ['cn() 物件', 'const a = <Button className={cn({ "h-12": on })} />;'],
  ['cn() 條件', 'const a = <Button className={cn(on && "h-12")} />;'],
  ['cn() 陣列', 'const a = <Button className={cn(["w-full", on && "h-12"])} />;'],
  ['三元', 'const a = <Button className={on ? "w-full" : "h-12"} />;'],
  ['??', 'const a = <Button className={x ?? "h-12"} />;'],
  ['樣板字串裡的條件', 'const a = <Button className={`w-full ${on ? "h-12" : ""}`} />;'],
  ['常數變數', 'const tall = "h-12"; const a = <Button className={tall} />;'],
  ['同檔的函式', 'const cls = (x) => (x ? "h-12" : undefined); const a = <Button className={cls(on)} />;'],
  ['字串相加', 'const a = <Button className={"h-" + n} />;'],
  ['樣板字串拼出類別', 'const a = <Button className={`h-${n}`} />;'],
  ['樣板字串黏在條件後', 'const a = <Button className={`w-full${x}`} />;'],
  ['參數', 'function A({ className }) { return <Button className={className} />; }'],
  ['沒登記的匯入常數', 'import { TALL } from "./styles"; const a = <Button className={TALL} />;'],
  ['物件屬性', 'const a = <Button className={styles.tall} />;'],
  ['看不到內容的函式', 'const a = <Button className={pick()} />;'],
  ['let', 'let c = "w-full"; const a = <Button className={c} />;'],
  ['陣列 join', 'const a = <Button className={["w-full", x].join(" ")} />;'],
  ['展開未知的 props', 'const a = <Button {...props} />;'],
  ['展開寫在原地的 className', 'const a = <Button {...{ className: "h-12" }} />;'],
  ['展開常數物件裡的 className', 'const p = { className: "h-12" }; const a = <Button {...p} />;'],
  ['展開後又改物件', 'const p = { id: "x" }; p.className = "h-12"; const a = <Button {...p} />;'],
  ['buttonVariants 加 className', 'const c = buttonVariants({ variant: "outline", className: "h-12" });'],
  ['原生元素套 buttonVariants 再加類別', 'const a = <Link href="/" className={cn(buttonVariants(), "h-12")} />;'],
  ['asChild 的子元件', 'const a = <Button asChild><Link href="/" className="h-12" /></Button>;'],
  ['asChild 的子元件藏在變數', 'const a = <Button asChild>{child}</Button>;'],
  ['asChild 的子元件是看不到的自訂元件', 'const a = <Button asChild><Mine /></Button>;'],
  ['asChild 的子元件藏在條件裡', 'const a = <Button asChild>{on ? <Link href="/" className="h-12" /> : <a className="w-full" />}</Button>;'],
  ['換個名字再用', 'const B = Button; const a = <B className="h-12" />;'],
  ['createElement', 'createElement(Button, { className: "h-12" });'],
  ['cloneElement', 'const a = cloneElement(<Button />, { className: "h-12" });'],
  ['el.className', 'ref.current.className = "h-12";'],
  ['el.classList', 'ref.current.classList.add("h-12");'],
  ['setAttribute class', 'el.setAttribute("class", "h-12");'],
  ['當成 prop 傳出去', 'const a = <Mine as={Button} />;'],
  ['轉手匯出', 'export { Button };'],
  ['整包轉手匯出', 'export * from "@/components/reui/official/ui/button";'],
  ['整包匯入', 'import * as O from "@/components/reui/official/ui/input"; const a = <O.Input className="h-12" />;'],
  ['相對路徑匯入', 'import { Input } from "../reui/official/ui/input"; const a = <Input className="h-12" />;'],
  ['外層用子選擇器蓋官方元件', 'const a = <div className="[&_button]:h-12"><Button /></div>;'],
  ['子選擇器藏在常數', 'const wrap = "**:data-[slot=button]:rounded-none"; const a = <div className={wrap} />;'],
  ['classNames prop', 'const a = <Button classNames={{ root: "h-12" }} />;'],
  ['其他 *ClassName prop', 'const a = <Button wrapperClassName="h-12" />;'],
  ['data-size', 'const a = <Button data-size="lg" />;'],
  ['data-variant', 'const a = <Button data-variant="ghost" />;'],
  ['data-slot 用變數', 'const a = <Alert data-slot={slot} />;'],
  ['骨架改圓角', 'const a = <Skeleton className="h-8 rounded-none" />;'],
  ['骨架用任意高度', 'const a = <Skeleton className="h-[13px]" />;'],
];

// 正例：容器與排版的正常寫法。
const ALLOWED: [string, string][] = [
  ['撐滿、自動、貼內容', 'const a = <Button className="w-full" />; const b = <Button className="w-auto" />; const c = <Button className="w-fit self-start" />;'],
  ['容器的彈性排版', 'const a = <CardContent className="flex flex-col items-start gap-6" />; const b = <Field className="items-center justify-between" />;'],
  ['格線', 'const a = <CardContent className="grid grid-cols-1 sm:grid-cols-2 col-span-2 gap-x-4 gap-y-2" />;'],
  ['縮放與換行', 'const a = <ItemContent className="min-w-0 basis-60 shrink grow-0 flex-1 flex-wrap" />; const b = <Alert className="min-w-0 break-words" />;'],
  ['對齊與字的換行', 'const a = <Field className="text-right tabular-nums whitespace-normal line-clamp-none truncate" />;'],
  ['對話框捲動', 'const a = <CardContent className="max-h-svh overflow-y-auto sm:max-w-lg" />;'],
  ['顯示與隱藏', 'const a = <Button className="hidden sm:inline-flex" />; const b = <Button className="sr-only md:not-sr-only" />; const c = <Button className="max-sm:hidden" />;'],
  ['變體前綴加排版', 'const a = <Collapsible className="data-[state=open]:flex md:flex-row has-[>img]:gap-2" />;'],
  ['cn() 與條件', 'const a = <Button className={cn("w-full", on && "hidden", { "sm:flex": on }, ["shrink"])} />;'],
  ['常數、同檔函式、三元與空值', 'const wide = "w-full"; const cls = (r) => (r ? "text-right" : undefined); const a = <Button className={wide} />; const b = <Button className={cls(on)} />; const c = <Button className={on ? wide : null} />;'],
  ['樣板字串裡的常數', 'const wide = "w-full"; const a = <Button className={`${wide} shrink`} />;'],
  ['展開只有屬性的常數物件', 'const common = { id: "a", "aria-invalid": true }; const a = <Button {...common} />; const b = <Button {...common} />;'],
  ['asChild 的子元件是連結', 'const a = <Button asChild><Link href="/" className="w-full" /></Button>; const b = <CollapsibleTrigger asChild><Button /></CollapsibleTrigger>; const c = <Button asChild><a href="/">{label}</a></Button>;'],
  ['骨架給寬高', 'const a = <Skeleton className="h-8 w-1/2" />; const b = <Skeleton className="size-10" />;'],
  ['用 variant 與 size', 'const a = <Button variant={v} size="sm" data-icon="x" />;'],
  ['自己的元素不受官方元件名單限制', 'const a = <div className="mt-4 p-2 [&_li]:flex" />;'],
];

describe('rent/ds-prototype-style（#1709）', () => {
  it('只排版、用 variant 與 size 時沒有訊息', () => {
    const code = `const a = <Button variant="outline" size="sm" className="w-full self-start text-right tabular-nums sm:hidden" />;
      const b = <Alert variant="destructive" className="flex min-w-0 basis-auto flex-wrap gap-2 overflow-y-auto max-h-svh" />;
      const c = <h2 className="text-base font-medium text-muted-foreground">待辦</h2>; const d = <FieldGroup data-slot="checkbox-group" />; const e = <Skeleton className="h-8 w-1/2" />;`;
    expect(lint(code, { own: true })).toEqual([]);
  });

  describe('故意改壞時失敗', () => {
    const own = { own: true };
    it.each([
      ['官方按鈕改底色', '<Button className="bg-muted" />', 'bg-muted'],
      ['官方按鈕改圓角', '<Button className="rounded-none" />', 'rounded-none'],
      ['官方按鈕加陰影', '<Button className="hover:shadow-lg" />', 'hover:shadow-lg'],
      ['官方按鈕改字級', '<Button className="text-lg" />', 'text-lg'],
      ['官方按鈕改字色', '<Button className="text-destructive" />', 'text-destructive'],
      ['官方按鈕改字重', '<Button className="font-bold" />', 'font-bold'],
      ['官方按鈕改高度', '<Button className="h-12" />', 'h-12'],
      ['官方按鈕改內距', '<Button className="sm:px-8" />', 'sm:px-8'],
      ['條件式裡的類別', '<Button className={on ? "border-primary" : undefined} />', 'border-primary'],
      ['樣板字串裡的類別', '<Button className={`flex ${x} bg-card`} />', 'bg-card'],
      ['換掉官方元件的 data-slot', '<Alert data-slot="result" />', 'data-slot'],
      ['<style> 標籤', '<style>{css}</style>', '<style>'],
      ['dangerouslySetInnerHTML', '<div dangerouslySetInnerHTML={{ __html: x }} />', 'dangerouslySetInnerHTML'],
      ['展開傳進 style', '<div {...{ style: { width: 3 } }} />', '物件裡的 style'],
    ])('%s', (_name, jsx, part) => {
      const messages = lint(`const a = ${jsx};`);
      expect(messages.length).toBeGreaterThan(0);
      expect(messages.join()).toContain(part);
      expect(messages[0]).toContain('改法');
    });

    it.each([
      ["createElement('div', { style: s });", '物件裡的 style'],
      ["ref.current.style.width = w;", '直接改元素的 style'],
      ["ref.current['style'].width = w;", '直接改元素的 style'],
      ["el.setAttribute('style', s);", "setAttribute('style')"],
      ["import './mine.css';", '匯入樣式檔'],
    ])('不經 style 屬性的寫法：%s', (code, part) => {
      expect(lint(code).join()).toContain(part);
    });

    it.each(['bg-card p-4', 'rounded-xl', 'shadow', 'border', 'divide-y', 'opacity-50', 'text-3xl', 'font-bold', 'tracking-wide', 'leading-8', 'text-primary'])('own：自己的元素寫外觀「%s」', (cls) => {
      expect(lint(`const cls = '${cls}';`, own)).toHaveLength(1);
      expect(lint(`const a = <div className="${cls}" />;`, own)).toHaveLength(1);
      // 沒有 own 的資料夾（既有的編輯器）不管自己的元素
      expect(lint(`const a = <div className="${cls}" />;`)).toEqual([]);
    });
  });

  describe('官方元件的類別是允許名單', () => {
    it.each(banned)('%s：%s', (_group, cls) => {
      const messages = lint(`const a = <Button className="${cls}" />;`);
      expect(messages.length, cls).toBeGreaterThan(0);
      expect(messages[0]).toContain(cls);
      expect(messages[0]).toContain('改法');
    });

    it.each(BANNED_CODE)('組法：%s', (_name, code) => {
      const messages = lint(code);
      expect(messages.length, code).toBeGreaterThan(0);
      expect(messages[0]).toContain('改法');
    });

    it.each(ALLOWED)('不誤擋：%s', (_name, code) => {
      expect(lint(code)).toEqual([]);
    });
  });

  it('登記過的匯入常數照它的值檢查', () => {
    const imported = 'import { TOUCH_TARGET, WRAP } from "@/components/public-confirm/OfficialScreens"; ';
    expect(lint(`${imported}const a = <Alert className={WRAP} />;`)).toEqual([]);
    expect(lint(`${imported}const a = <Button className={\`\${TOUCH_TARGET} w-full\`} />;`)[0]).toContain('min-h-11');
    expect(lint(`${imported}const a = <Button className={\`\${TOUCH_TARGET} w-full\`} />;`, { allow: ['min-h-11'] })).toEqual([]);
  });

  it('放行名單只放行列出的類別', () => {
    expect(lint('const a = <Button className="px-1" />;', { allow: ['px-1'] })).toEqual([]);
    expect(lint('const a = <Button className="px-1 bg-card" />;', { allow: ['px-1'] })).toHaveLength(1);
  });
});
