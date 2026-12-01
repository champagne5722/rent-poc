// 專案自訂的 ESLint 規則集中在同一個外掛物件。
// ESLint 不接受同名但不同物件的外掛，所以每個設定區塊都引用這裡匯出的同一個 rentPlugin。

import noInlineStyle from './no-inline-style.mjs';
import uiListCreateInHeader from './ui-list-create-in-header.mjs';
import uiNoHardcodedStyle from './ui-no-hardcoded-style.mjs';
import uiNoNestedCard from './ui-no-nested-card.mjs';

export const rentPlugin = {
  rules: {
    'no-inline-style': noInlineStyle,
    // 頁面結構規則（#277），條目編號對應 backoffice-ui 的 references/checklist.md。
    'ui-list-create-in-header': uiListCreateInHeader,
    'ui-no-nested-card': uiNoNestedCard,
    'ui-no-hardcoded-style': uiNoHardcodedStyle,
  },
};

export default rentPlugin;
