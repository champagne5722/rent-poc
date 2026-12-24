'use client';

import { useId } from 'react';
import { Field, FieldLabel } from '@/components/reui/official/ui/field';
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '@/components/reui/official/ui/select';
import { Spinner } from '@/components/reui/official/ui/spinner';
import { identityOptionLabel, sameIdentity, useIdentities, type IdentityItem, type IdentityList } from '@/components/shell/shell-data';
import AuthPanel from './AuthPanel';
import LogoutAction from './LogoutAction';

// 登入後的簡單落點頁（#1520，ADR-0121 決議 3）：案件列表不支援的身分（平台營運者、沒有目前身分）登入後到這裡，
// 不靠舊框架。只做三件事：顯示目前的登入身分、切換身分、登出。這個身分的畫面正在重做，之後由新的設計系統取代。
// 身分清單由伺服器讀好傳進來（第一次畫面就有內容）；切換用和後台外框同一個動作（useIdentities 的 choose），成功後整頁導向新身分的落點。

const keyOf = (item: IdentityItem) => `${item.kind}-${item.orgId ?? ''}`;

export default function SimpleHome({ identities }: { identities: IdentityList }) {
  const { switching, choose } = useIdentities();
  const selectId = useId();
  const { current, options } = identities;
  // 只有一種身分時不顯示切換，說明也不提切換
  const canSwitch = options.length >= 2;
  return (
    <AuthPanel title="首頁" description={canSwitch ? '這個身分的畫面正在重做，目前只能切換身分或登出。' : '這個身分的畫面正在重做，目前只能登出。'}>
      <div className="flex flex-col gap-1">
        <p className="text-sm text-muted-foreground">目前的登入身分</p>
        <p className="font-medium">{current ? identityOptionLabel(current) : '還沒有選定身分'}</p>
      </div>
      {canSwitch && (
        <Field>
          <FieldLabel htmlFor={selectId}>切換身分</FieldLabel>
          <Select
            value={current ? keyOf(current) : ''}
            disabled={switching}
            onValueChange={(key) => {
              const item = options.find((option) => keyOf(option) === key);
              if (item && !sameIdentity(item, current)) void choose(item);
            }}
          >
            <SelectTrigger id={selectId} className="w-full" aria-busy={switching || undefined}>
              {/* 選到的字直接傳入：伺服端渲染時 Radix 還沒把選項搬進來，不傳會是空的 */}
              <SelectValue placeholder="選擇身分">{current ? identityOptionLabel(current) : undefined}</SelectValue>
            </SelectTrigger>
            <SelectContent position="popper">
              <SelectGroup>
                {options.map((option) => (
                  <SelectItem key={keyOf(option)} value={keyOf(option)}>
                    {identityOptionLabel(option)}
                  </SelectItem>
                ))}
              </SelectGroup>
            </SelectContent>
          </Select>
          {switching && (
            <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
              <Spinner aria-hidden />
              切換中
            </p>
          )}
        </Field>
      )}
      <div>
        <LogoutAction />
      </div>
    </AuthPanel>
  );
}
