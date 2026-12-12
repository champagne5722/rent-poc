'use client';

import { Button, Dropdown, type MenuProps } from 'antd';
import { DownOutlined, SwapOutlined } from '@ant-design/icons';
import { identityOptionLabel, sameIdentity, useIdentities } from './shell/shell-data';

// 身分切換器（MIL-106，ADR-0022 決議 6）：只列帳號真的有的身分，只有一種身分時不顯示。
// 屋主端殼層（OwnerShell 的 AccountBar）用這個 antd 版；後台的 shadcn 側欄用 shell/AdminSidebar 的版本，資料與切換邏輯共用 shell/shell-data。
export default function IdentitySwitcher() {
  const { list, switching, choose } = useIdentities();
  if (!list || list.options.length < 2) return null;

  const items: MenuProps['items'] = list.options.map((item, index) => ({
    key: String(index),
    label: identityOptionLabel(item),
    disabled: sameIdentity(item, list.current),
  }));

  const currentLabel = list.current?.label ?? '選擇身分';

  return (
    <Dropdown
      trigger={['click']}
      menu={{
        items,
        selectedKeys: list.current ? [String(list.options.findIndex((o) => sameIdentity(o, list.current)))] : [],
        onClick: ({ key }) => void choose(list.options[Number(key)]),
      }}
    >
      <Button type="text" icon={<SwapOutlined />} loading={switching} aria-label={`切換身分，目前是${currentLabel}`}>
        {currentLabel}
        <DownOutlined />
      </Button>
    </Dropdown>
  );
}
