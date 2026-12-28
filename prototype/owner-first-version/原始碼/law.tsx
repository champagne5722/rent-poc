// 「依據哪些法律」：平常收著，展開才看得到條號。
import { LAWS, type Law, type LawKey } from './laws';

export function Basis({ of }: { of?: readonly LawKey[] }) {
  if (!of?.length) return null;
  return (
    <details className="text-sm text-muted-foreground">
      <summary className="w-fit cursor-pointer rounded-sm py-1 underline-offset-4 outline-none hover:underline focus-visible:ring-3 focus-visible:ring-ring/30">依據哪些法律</summary>
      <ul className="mt-1 flex flex-col gap-1">
        {of.flatMap((k): readonly Law[] => LAWS[k]).map((x) => (
          <li key={x.name} className="wrap-anywhere">
            {x.name}：{x.says}
          </li>
        ))}
      </ul>
    </details>
  );
}
