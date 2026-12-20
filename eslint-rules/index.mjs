// 專案自訂的 ESLint 規則集中在同一個外掛物件。
// ESLint 不接受同名但不同物件的外掛，所以每個設定區塊都引用這裡匯出的同一個 rentPlugin。

import dsPageComposesOnly from './ds-page-composes-only.mjs';
import noInlineStyle from './no-inline-style.mjs';
import uiCardNeedsTitle from './ui-card-needs-title.mjs';
import uiDetailHeaderNoPrimary from './ui-detail-header-no-primary.mjs';
import uiDetailTabsViaProp from './ui-detail-tabs-via-prop.mjs';
import uiEmptyActionDefault from './ui-empty-action-default.mjs';
import uiFormNoColumns from './ui-form-no-columns.mjs';
import uiFormVertical from './ui-form-vertical.mjs';
import uiListCreateInHeader from './ui-list-create-in-header.mjs';
import uiNoCollapse from './ui-no-collapse.mjs';
import uiNoHardcodedStyle from './ui-no-hardcoded-style.mjs';
import uiNoNestedCard from './ui-no-nested-card.mjs';
import uiOnePrimary from './ui-one-primary.mjs';
import uiTableActionLink from './ui-table-action-link.mjs';

export const rentPlugin = {
  rules: {
    'no-inline-style': noInlineStyle,
    // 設計系統 v2：改用頁面範本的頁面檔只傳資料（eslint.config.mjs 的 designSystemPages）
    'ds-page-composes-only': dsPageComposesOnly,
    // 頁面結構規則（#277），條目編號對應 backoffice-ui 的 references/checklist.md。
    'ui-list-create-in-header': uiListCreateInHeader,
    'ui-no-nested-card': uiNoNestedCard,
    'ui-no-hardcoded-style': uiNoHardcodedStyle,
    'ui-detail-header-no-primary': uiDetailHeaderNoPrimary,
    'ui-card-needs-title': uiCardNeedsTitle,
    'ui-no-collapse': uiNoCollapse,
    'ui-detail-tabs-via-prop': uiDetailTabsViaProp,
    'ui-form-vertical': uiFormVertical,
    'ui-form-no-columns': uiFormNoColumns,
    'ui-table-action-link': uiTableActionLink,
    'ui-empty-action-default': uiEmptyActionDefault,
    'ui-one-primary': uiOnePrimary,
  },
};

export default rentPlugin;
