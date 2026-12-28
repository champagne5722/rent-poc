# 前端採用 React ＋ 官方 Ant Design，而非 Vue

> **2026-12-28 加註：元件庫用 Ant Design 的部分已被 [ADR-0119](0119-composition-pages-use-official-shadcn-preset-and-blocks-installed-by-cli-in-their-own-directory.md) 與 [ADR-0121](0121-legacy-backoffice-pages-are-deleted-not-migrated-rules-apis-login-and-the-signature-field-editor-stay.md) 取代。** 用 React、不用 Vue 的決定仍有效。原文保留。

> 2026-12-17 修訂（#832，[ADR-0110](0110-backoffice-is-rewritten-on-reui-for-the-new-data-model-antd-pages-are-not-carried-over.md)）：後台改用 shadcn/ui 與 ReUI，不再用 antd 當元件庫。用 React、不用 Vue 的決定不變。原文保留。

原始需求寫「框架可以先用 Vue」，但指定的 UI 套件 [ant-design/ant-design](https://github.com/ant-design/ant-design) 是 React 專用。經與使用者確認（2026-07-23 grilling），決定改用 **React ＋ 官方 antd**，捨棄 Vue ＋ ant-design-vue 的組合，以直接使用官方套件、並讓 PoC 更容易交接給 React 技術棧的開發團隊。

## Considered Options

- Vue 3 ＋ ant-design-vue（社群版）：保住原前提，但非官方維護。
- React ＋ 官方 antd（採用）。
