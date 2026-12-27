// 開始一件事：只問要做什麼、哪個範圍。日期與租金到填租約才問。三種排法開的是同一個對話框，差別在有沒有先選好單位。
import { useState } from 'react';
import { Button } from '@/components/reui/official/ui/button';
import { Checkbox } from '@/components/reui/official/ui/checkbox';
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/reui/official/ui/dialog';
import { FieldError } from '@/components/reui/official/ui/field';
import { Item, ItemContent, ItemDescription, ItemGroup, ItemTitle } from '@/components/reui/official/ui/item';
import { go } from '../../asset-screens/原始碼/next-shim';
import { cj, label, register, startRent } from './store';
import { rentPath } from './ui';
import { infos, useUi, type Ask, type Info } from './unit';

const CARD = 'cursor-pointer has-checked:border-primary has-checked:bg-muted/50 has-data-checked:border-primary has-data-checked:bg-muted/50 has-focus-visible:ring-3 has-focus-visible:ring-ring/30';
const OFF = 'cursor-not-allowed opacity-50';

function Pick({ units, picked, onPick }: { units: readonly Info[]; picked: readonly string[]; onPick: (next: string[]) => void }) {
  return (
    // 十二個單位時清單自己捲，按鈕一直看得到。內距留給焦點框
    <ItemGroup role="group" aria-label="哪些單位" className="-mx-1 max-h-80 overflow-y-auto p-1">
      {units.map((u) => (
        <Item key={u.id} asChild size="sm" variant="outline" className={`shrink-0 ${u.going ? OFF : CARD}`}>
          <label>
            <Checkbox aria-label={u.name} disabled={!!u.going} checked={picked.includes(u.id)} onCheckedChange={(on) => onPick(on ? [...picked, u.id] : picked.filter((id) => id !== u.id))} />
            <ItemContent>
              <ItemTitle>{u.name}</ItemTitle>
              <ItemDescription>{u.going ? '已經在辦出租' : u.line}</ItemDescription>
            </ItemContent>
          </label>
        </Item>
      ))}
    </ItemGroup>
  );
}

export function StartDialog({ what, onClose }: { what: Ask; onClose: () => void }) {
  const { store, onChange } = useUi();
  const s = store.state;
  const all = infos(s);
  const word = s.asset.word;
  const fixed = what.units;
  const free = all.filter((u) => u.kind === 'empty' && !u.going);
  const [picked, setPicked] = useState<string[]>(fixed.length === 0 && free.length === 1 ? [free[0].id] : fixed);
  const [error, setError] = useState('');
  // 關掉時焦點回到開它的那顆按鈕
  const [opener] = useState(() => document.activeElement as HTMLElement | null);
  const self = what.kind === 'self';
  // 從某一層按進來：那一層已經定了，只問要不要連別的空單位一起。從最上面按進來：全部列出來勾，空的排前面
  const choices = fixed.length ? free.filter((u) => !fixed.includes(u.id)) : self ? free : [...free, ...all.filter((u) => !free.includes(u))];
  const names = label(s, picked);
  const title = what.kind === 'expiring' ? cj(`${label(s, fixed)}接下來要怎麼辦？`) : self ? '哪裡改成自己住？' : fixed.length ? cj(`出租${label(s, fixed)}`) : '要出租哪裡？';
  const hint = what.kind === 'expiring' ? `${all.find((u) => u.id === fixed[0])!.who}的租約快到期了。` : self ? `從今天 ${s.today} 起算。之後想出租，隨時可以再改。` : fixed.length ? '先開始找房客。租金和日期之後再填。' : `租給同一個人的才一起勾。租金和日期之後再填。`;
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent showCloseButton={false} onCloseAutoFocus={() => opener?.focus()}>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{hint}</DialogDescription>
        </DialogHeader>
        <form
          noValidate
          className="flex flex-col gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            if (!picked.length) return setError(`還沒勾要${self ? '自己住' : '出租'}的那一${word}。`);
            onClose();
            if (self) return onChange(register(store, 'self', picked));
            const next = startRent(store, picked);
            onChange(next.store);
            go(rentPath(next.id));
          }}
        >
          {what.kind === 'expiring' ? (
            <ItemGroup role="radiogroup" aria-label={title}>
              {[
                { key: 'renew', title: '續約', note: '這份原型還沒做', off: true },
                { key: 'next', title: '找下一位房客', note: '現在的房客搬走後，新房客再住進來', off: false },
              ].map((o) => (
                <Item key={o.key} asChild size="sm" variant="outline" className={o.off ? OFF : CARD}>
                  <label>
                    <input type="radio" name="next" value={o.key} disabled={o.off} defaultChecked={!o.off} className="size-4 accent-primary outline-none" />
                    <ItemContent>
                      <ItemTitle>{o.title}</ItemTitle>
                      <ItemDescription>{o.note}</ItemDescription>
                    </ItemContent>
                  </label>
                </Item>
              ))}
            </ItemGroup>
          ) : (
            choices.length > 0 && (
              <div className="flex flex-col gap-2 text-sm">
                {fixed.length > 0 && <p>要一起租給同一個人的，也勾起來：</p>}
                <Pick
                  units={choices}
                  picked={picked}
                  onPick={(next) => {
                    setPicked(next);
                    setError('');
                  }}
                />
              </div>
            )
          )}
          {error && <FieldError>{error}</FieldError>}
          <DialogFooter>
            <DialogClose asChild>
              <Button type="button" variant="outline">
                取消
              </Button>
            </DialogClose>
            <Button type="submit">{self ? '改成自己住' : picked.length > 1 ? `開始找房客（${names}）` : '開始找房客'}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
