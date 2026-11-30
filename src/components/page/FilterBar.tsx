'use client';

import { Button, Flex, Segmented, Select } from 'antd';
import type { ReactNode } from 'react';

// 篩選列（MIL-174、ADR-0090）：左側是狀態篩選（每項帶筆數），右側放其他篩選控制項，有篩選時多一顆「清除篩選」。
// 狀態篩選預設是 Segmented。頁面已有頁籤時用 `statusAs="select"` 改成下拉選單，一頁只留一層切換（MIL-279）。
// 只組合 antd 的 Segmented、Select、Button 與 Flex。篩選的狀態由頁面持有，這裡只畫畫面。

export interface FilterStatusOption<V extends string> {
  value: V;
  label: string;
  /** 該狀態的筆數，顯示在標籤後面。 */
  count?: number;
}

export interface FilterBarProps<V extends string = string> {
  status?: {
    value: V;
    options: readonly FilterStatusOption<V>[];
    onChange: (value: V) => void;
  };
  /** 狀態篩選的呈現方式。預設 segmented。頁面已有頁籤時用 select。 */
  statusAs?: 'segmented' | 'select';
  /** 其他篩選控制項，例如 Select、DatePicker.RangePicker。 */
  children?: ReactNode;
  /** 目前有沒有任何篩選條件。為 true 時顯示「清除篩選」。 */
  active: boolean;
  onClear: () => void;
}

export default function FilterBar<V extends string = string>({ status, statusAs = 'segmented', children, active, onClear }: FilterBarProps<V>) {
  const options = status?.options.map((o) => ({
    value: o.value,
    label: o.count === undefined ? o.label : `${o.label} ${o.count}`,
  }));

  return (
    <Flex justify="space-between" align="center" gap="middle" wrap="wrap">
      {status && options ? (
        statusAs === 'select' ? (
          <Select<V> value={status.value} onChange={status.onChange} options={options} aria-label="狀態" popupMatchSelectWidth={false} />
        ) : (
          <Segmented<V> value={status.value} onChange={status.onChange} options={options} />
        )
      ) : (
        <span />
      )}
      <Flex align="center" gap="small" wrap="wrap">
        {children}
        {active && (
          <Button type="link" onClick={onClear}>
            清除篩選
          </Button>
        )}
      </Flex>
    </Flex>
  );
}
