'use client';

import { ChevronDownIcon } from 'lucide-react';
import { Button } from '@/components/reui/official/ui/button';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/reui/official/ui/collapsible';
import { LAWS, type Law, type LawKey } from '@/lib/design-system/prototype-asset/laws';

/** 依據哪些法律：要看的人自己展開。 */
export default function Basis({ of }: { of?: readonly LawKey[] }) {
  if (!of?.length) return null;
  return (
    <Collapsible className="flex flex-col items-start gap-2">
      <CollapsibleTrigger asChild>
        <Button type="button" variant="ghost" size="sm">
          依據哪些法律
          <ChevronDownIcon data-icon="inline-end" aria-hidden />
        </Button>
      </CollapsibleTrigger>
      <CollapsibleContent>
        <dl className="flex flex-col gap-2 text-sm">
          {of.flatMap((key): readonly Law[] => LAWS[key]).map((law) => (
            <div key={law.name + law.says} className="flex flex-col gap-1">
              <dt className="font-medium">{law.name}</dt>
              <dd className="text-muted-foreground">{law.says}</dd>
            </div>
          ))}
        </dl>
      </CollapsibleContent>
    </Collapsible>
  );
}
