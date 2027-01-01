import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";
import jsxA11y from "eslint-plugin-jsx-a11y";
import rentPlugin from "./eslint-rules/index.mjs";
import { ROUTE_REGISTRY } from "./src/lib/ui-structure/route-registry.mjs";

// 承租人端不在 UI 重構範圍（MIL-167），不套用 inline style 規則。示範站三頁換成官方元件後（#1520）沒有 inline style，不再需要例外。
const inlineStyleExempt = [
  "src/app/tenant/**",
  "src/components/Tenant*.tsx",
];

// 頁面結構規則（#277，規則在 eslint-rules/ui-*.mjs，條目編號對應 backoffice-ui 的 references/checklist.md）的適用範圍：
// 後台殼層的頁面（src/app）與元件（src/components，含 page/ 的共用版型）。下面每一項排除都寫了原因。
// 守門測試（src/lib/ui-structure/）也讀這份清單，所以它是具名匯出。
export const uiStructureExempt = [
  // 承租人端有自己的殼層與頁面（MIL-167 之後不在後台重構範圍）。
  "src/app/tenant/**",
  "src/components/Tenant*.tsx",
  "src/components/tenant/**",
  // 屋主端有自己的殼層（OwnerShell）與總覽頁。屋主端要不要套同一份 skill 還沒定，定了再調整。
  // 屋主端頁面重用的後台元件（CaseDetail 等）仍在範圍內。
  "src/app/owner/**",
  "src/components/OwnerShell.tsx",
  // 公開連結頁：給沒有帳號的人用，外框不是後台殼層。
  "src/app/confirm/**",
  "src/app/proxy-confirm/**",
  "src/app/sublease-consent/**",
  "src/app/request/**",
  "src/components/paper-confirm/**",
  "src/components/proxy-confirm/**",
  "src/components/sublease-consent-link/**",
  "src/components/public-confirm/**",
  "src/components/mandate-requests/official/**",
  // 前台（/rent）：給找房的人用，有自己的版型與設計系統（ADR-0107，front-site-ui skill），不套後台的 backoffice-ui。
  "src/app/rent/**",
  "src/components/front/**",
  // 登入頁與登入後的簡單落點頁：沒有殼層（官方元件的簡單版，#1520）。
  "src/app/login/**",
  "src/app/home/**",
  "src/components/auth/**",
  // demo 頁：展示用，不是產品畫面。
  "src/app/demo/**",
  "src/components/demo/**",
  // 骨架畫面：只模仿版型的外形，沒有標題與按鈕，本來就違反內容規則。
  "**/*Skeleton.tsx",
  // ReUI 的元件原始碼（#778）：第三方元件，不是頁面。
  "src/components/reui/ui/**",
  "src/components/reui/filters/**",
  "src/components/reui/cascader/**",
  "src/components/reui/hooks/**",
  // 測試檔：用假資料拼出各種寫法。
  "**/*.test.tsx",
];

// 設計系統（#1129、#1128）的範圍：版型與組合元件。這些檔案不得寫色碼、px 與 Tailwind 任意值（G1，rent/ds-no-raw-values），
// 用到的代號必須在主題檔裡（G2，守門測試）。頁面（src/app）在路由登記表建好後加進來。
// 守門測試（src/lib/ui-structure/）也讀這份清單，所以它是具名匯出。
// 組合元件與版型可以匯入的基礎元件與工具（G4）。
const baseImports = ["react", "next/link", "lucide-react", "class-variance-authority", "@/lib/utils", "@/components/reui/ui/", "@/components/reui/filters/", "@/components/reui/cascader/"];

// blocks：shadcn/ui 官方範例的原始碼（#1222），另有自己的放行清單（officialBlockClasses）。
export const designSystemScope = ["src/components/reui/templates/**", "src/components/reui/patterns/**", "src/components/reui/blocks/**"];

// 原型頁（#1709）：展示站的頁面檔、主元件、原型自己的業務元件，以及它們的資料檔。
// 使用者 2026-12-29：「確保都還在 ui 框架中，且有正確使用框架的風格檔，禁止自己改樣式」。
// 以前只有版型、組合元件與官方範例受 G1 管，原型的內容元件與資料檔可以寫任意值，所以補上。
// 新的原型元件放在別的資料夾時要加進來；沒加時 src/lib/ui-structure/prototype-style.guard.test.ts 會失敗。
export const prototypeScope = [
  "src/app/settings/design-system/**",
  "src/components/design-system-settings/**",
  "src/components/asset-prototype/**",
  "src/components/signature-editor/**",
  "src/components/paper-confirm/**",
  "src/components/second-admin/**",
  "src/lib/design-system/**",
  // 上面的頁匯入的共用畫面與側欄資料
  "src/components/public-confirm/**",
  "src/components/auth/BusyIcon.tsx",
  "src/components/auth/product-name.ts",
  "src/components/shell/shell-data.ts",
  "src/components/shell/use-official-sidebar.ts",
];

/** 原型範圍的放行名單：只放行列出的類別，其他檢查照舊。 */
export const prototypeStyleExceptions = [
  {
    reason: "品牌色設定頁算滑過色與淡底的混色公式，黑與白是公式的輸入，不是畫面的樣式。",
    files: ["src/lib/design-system/brand.ts"],
    rules: { "rent/ds-no-raw-values": ["error", { official: ["#000000", "#ffffff"] }], "rent/ui-no-hardcoded-style": ["error", { allow: 3 }] },
  },
  {
    reason: "路由的動態段 [id]，不是樣式。",
    files: ["src/lib/design-system/official-shell.ts"],
    rules: { "rent/ds-no-raw-values": ["error", { official: ["/cases/[id]"] }] },
  },
  {
    reason: "既有的簽名框編輯器（#1536）：簽署人名稱欄固定 11 個字寬，每一列的說明才對齊。改掉會動到簽署畫面，不在 #1709 範圍。",
    files: ["src/components/signature-editor/SeatSummary.tsx"],
    rules: { "rent/ds-no-raw-values": ["error", { official: ["w-[11em]"] }] },
  },
  {
    reason: "既有的簽名框編輯器（#1536）：框的位置是使用者拖出來的座標，只能在執行時寫到元素上；框很小，按鈕的左右內距縮小，名字才放得下。",
    files: ["src/components/signature-editor/EditorPages.tsx"],
    rules: { "rent/ds-prototype-style": ["error", { allow: ["el.style", "px-1"] }] },
  },
  {
    reason: "既有的紙本簽署確認頁（#1537）：文字連結的按鈕要和上面的字左緣對齊（px-0）、看得出是連結（underline）；簽署人用手機，點擊目標至少 44px（min-h-11，usability-baseline）。",
    files: ["src/components/paper-confirm/OfficialConfirmScreen.tsx"],
    rules: { "rent/ds-prototype-style": ["error", { allow: ["px-0", "underline", "min-h-11"] }] },
  },
  {
    reason: "既有的公開確認頁（#1537）：標題包一層 h1，把 CardTitle 的字級與字重寫明，值和官方相同；簽署人用手機，點擊目標至少 44px（min-h-11，usability-baseline）。",
    files: ["src/components/public-confirm/OfficialScreens.tsx"],
    rules: { "rent/ds-prototype-style": ["error", { allow: ["text-base", "font-medium", "min-h-11"] }] },
  },
];

// 官方範例原始碼的類別（官方工具裝的 sidebar-07，與 shadcn-ui/ui b37b8de 的 Tasks、dashboard-01 分頁籤），值照原樣所以放行；其他原始值與任意值一律擋（G1）。
export const officialBlockClasses = [
  // 官方原檔就有
  "**:data-[slot=badge]:rounded-full",
  "**:data-[slot=badge]:bg-muted-foreground/30",
  "**:data-[slot=badge]:px-1",
  "data-[state=open]:bg-sidebar-accent",
  "data-[state=open]:text-sidebar-accent-foreground",
  "data-[state=open]:bg-accent",
  "data-[state=open]:bg-muted",
  "transition-[width,height]",
  "group-data-[state=open]/collapsible:rotate-90",
  "group-has-data-[collapsible=icon]/sidebar-wrapper:h-12",
  "w-[200px]",
  "w-[150px]",
  "w-[160px]",
  "w-[70px]",
  "lg:w-[250px]",
  // 筆數標籤原檔是 size-5，三位數會被裁掉
  "**:data-[slot=badge]:h-5",
  "**:data-[slot=badge]:min-w-5",
];

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  // Override default ignores of eslint-config-next.
  globalIgnores([
    // Default ignores of eslint-config-next:
    ".next/**",
    "out/**",
    "build/**",
    "next-env.d.ts",
    // 不屬於本專案的程式碼：agent skills 與 pdf.js worker
    ".claude/**",
    "public/pdf.worker.min.mjs",
    // 知識庫（docs/km）是另一個 Vite 程式，有自己的 tsconfig 與 oxlint。
    "docs/km/**",
    // ReUI 的元件原始碼（#778）：從 ReUI registry 原樣取得，比照第三方套件不改寫，升級時整批替換。
    // 用到它們的頁面（例如 src/components/property-next）照常檢查。
    "src/components/reui/ui/**",
    "src/components/reui/filters/**",
    "src/components/reui/cascader/**",
    "src/components/reui/hooks/**",
    // shadcn/ui 官方工具裝的元件（ADR-0119）：不手改，由 official-components.guard.test.ts 守住。
    // 只略過雜湊檢查涵蓋的 ui/ 與 hooks/（scripts/ui/official-components.mjs）；同一個目錄的其他檔照常檢查（#1364）。
    "src/components/reui/official/ui/**",
    "src/components/reui/official/hooks/**",
  ]),
  // 可用性基準（第 1 層，共用正本的 usability-baseline skill）：jsx-a11y 的 strict 規則，前台與後台的畫面都適用，不分框架。
  // components 把各框架的元件對應到原生元素，規則才認得 antd、shadcn/ui 與 Next 的 Button、Input、Link。
  // 違反是 0，任何新增都是錯誤。條目對應 usability-baseline 的 references/checklist.md。
  {
    files: ["src/**/*.tsx"],
    ignores: ["**/*.test.tsx"],
    settings: {
      "jsx-a11y": {
        components: { Button: "button", Input: "input", Textarea: "textarea", Link: "a", Label: "label", Image: "img" },
      },
    },
    // strict 關掉的規則（已棄用的 label-has-for 等）維持關閉，其餘一律是錯誤等級。
    rules: Object.fromEntries(
      Object.entries(jsxA11y.flatConfigs.strict.rules).map(([name, value]) => [name, (Array.isArray(value) ? value[0] : value) === "off" ? "off" : Array.isArray(value) ? ["error", ...value.slice(1)] : "error"]),
    ),
  },
  // 可用性基準的例外。每一項寫原因。
  {
    // 登入與首次設定頁只有一件事要做（輸入 email 或驗證碼），進頁自動聚焦是使用者預期的行為，不會打斷閱讀。
    files: ["src/components/auth/LoginForm.tsx", "src/components/auth/OnboardingForm.tsx"],
    rules: { "jsx-a11y/no-autofocus": "off" },
  },
  {
    // shadcn/ui 的 Label 是外框元件，htmlFor 由使用處傳入，規則在使用處檢查。
    files: ["src/components/front/ui/label.tsx"],
    rules: { "jsx-a11y/label-has-associated-control": "off" },
  },
  {
    // form 的 onSubmit 是原生送出事件，不是在非互動元素上綁點擊。規則把 form 當成非互動元素是誤判。
    files: ["src/components/repairs/RepairField.tsx"],
    rules: { "jsx-a11y/no-noninteractive-element-interactions": "off" },
  },
  // inline style（style 屬性）一律禁止（MIL-174、ADR-0090、MIL-185）。範圍內的違規是 0，任何新增都是錯誤。
  // 例外只有承租人端（上面的 inlineStyleExempt）。
  // 規則的說明在 eslint-rules/no-inline-style.mjs，用法在 docs/ui/composite-components.md。
  {
    files: ["src/**/*.{tsx,jsx}"],
    ignores: inlineStyleExempt,
    plugins: { rent: rentPlugin },
    rules: { "rent/no-inline-style": "error" },
  },
  // 頁面結構規則（#277）。違反是 0，任何新增都是錯誤。
  // 要為既有違反開基準，在檔案的設定寫 allow（見 eslint-rules/ui-structure-support.mjs）。
  {
    files: ["src/app/**/*.tsx", "src/components/**/*.tsx"],
    ignores: uiStructureExempt,
    plugins: { rent: rentPlugin },
    rules: {
      "rent/ui-list-create-in-header": "error",
      "rent/ui-no-nested-card": "error",
      "rent/ui-no-hardcoded-style": "error",
      "rent/ui-detail-header-no-primary": "error",
      "rent/ui-card-needs-title": "error",
      "rent/ui-no-collapse": "error",
      "rent/ui-detail-tabs-via-prop": "error",
      "rent/ui-form-vertical": "error",
      "rent/ui-form-no-columns": "error",
      "rent/ui-table-action-link": "error",
      "rent/ui-empty-action-default": "error",
      "rent/ui-one-primary": "error",
    },
  },
  // 設計系統的 G1：原始值只在主題檔（src/components/reui/theme-linear.css）。違反是 0，沒有基準。
  {
    files: designSystemScope.map((glob) => glob.replace(/\*\*$/, "**/*.{ts,tsx}")),
    ignores: ["**/*.test.{ts,tsx}"],
    plugins: { rent: rentPlugin },
    rules: { "rent/ds-no-raw-values": "error" },
  },
  // 原型頁受同一組樣式規則管（#1709）：不寫原始值與任意值、不寫陰影與色碼（含 .ts 資料檔）、官方元件的類別是只准排版的允許名單。
  {
    files: prototypeScope.map((glob) => glob.replace(/\*\*$/, "**/*.{ts,tsx,mjs}")),
    ignores: ["**/*.test.{ts,tsx,mjs}"],
    plugins: { rent: rentPlugin },
    rules: { "rent/ds-no-raw-values": "error", "rent/ui-no-hardcoded-style": "error", "rent/ds-prototype-style": "error" },
  },
  // 只用官方元件拼出來的原型：自己不得有任何外觀（own）。新的原型元件放進這一段。
  {
    files: ["src/components/asset-prototype/**/*.{ts,tsx}", "src/components/second-admin/**/*.{ts,tsx}", "src/components/design-system-settings/**/*.{ts,tsx}", "src/app/settings/design-system/**/*.{ts,tsx}"],
    ignores: ["**/*.test.{ts,tsx}"],
    plugins: { rent: rentPlugin },
    rules: { "rent/ds-prototype-style": ["error", { own: true }] },
  },
  // 原型範圍的放行名單（#1709）。每一項寫理由；多一項、少一項或沒用到，prototype-style.guard.test.ts 都會失敗。
  ...prototypeStyleExceptions.map(({ files, rules }) => ({ files, plugins: { rent: rentPlugin }, rules })),
  // G4（#1130）：組合元件只匯入基礎元件與語意類別，版型再加組合元件與同目錄的版型。
  {
    files: ["src/components/reui/patterns/**/*.{ts,tsx}"],
    ignores: ["**/*.test.{ts,tsx}"],
    plugins: { rent: rentPlugin },
    rules: { "rent/ds-layer-imports": ["error", { allow: [...baseImports] }] },
  },
  {
    files: ["src/components/reui/templates/**/*.{ts,tsx}"],
    ignores: ["**/*.test.{ts,tsx}"],
    plugins: { rent: rentPlugin },
    rules: {
      // @/lib/record-order：列表存順序、資訊頁讀「第 n／共 m」（#1131，G18）。只讀寫瀏覽器分頁的網址順序，不是業務模組或資料讀取
      "rent/ds-layer-imports": ["error", { allow: [...baseImports, "@/components/reui/ReuiRoot", "@/components/reui/patterns/", "@/lib/record-order", "./"] }],
    },
  },
  // 應用組合的兩個版型、詳情的版型、表單的版型（整頁、對話框與共用的欄位，#1354）與原型的版型用官方工具裝的元件（ADR-0119）。其他版型用不到，照上一條擋。
  {
    files: [
      "src/components/reui/templates/DashboardListTemplate.tsx",
      "src/components/reui/templates/DashboardShellTemplate.tsx",
      "src/components/reui/templates/DashboardDetailTemplate.tsx",
      "src/components/reui/templates/DashboardFormTemplate.tsx",
      "src/components/reui/templates/FormDialogTemplate.tsx",
      "src/components/reui/templates/FormFields.tsx",
      "src/components/reui/templates/PrototypeTemplate.tsx",
    ],
    plugins: { rent: rentPlugin },
    rules: {
      "rent/ds-layer-imports": ["error", { allow: ["react", "next/link", "next/navigation", "lucide-react", "@/components/reui/official/ui/", "@/components/reui/blocks/", "./"] }],
    },
  },
  // 表單頁的版型（#1354）：離開前的確認只攔一般的左鍵點擊，判斷和合約草稿頁同一份（lib/leave-guard，純函式）。
  {
    files: ["src/components/reui/templates/DashboardFormTemplate.tsx"],
    plugins: { rent: rentPlugin },
    rules: {
      "rent/ds-layer-imports": ["error", { allow: ["react", "next/link", "next/navigation", "lucide-react", "@/components/reui/official/ui/", "@/components/reui/blocks/", "@/lib/leave-guard", "./"] }],
    },
  },
  // 官方範例原始碼（#1222）：G1 只放行官方原本的類別；G4 只匯入官方工具裝的元件（official/ui，ADR-0119）、狀態的型別（ListRow）、範例與資料表的形狀，不碰業務模組。
  // 產品名稱用中性模組的 BRAND_NAME（lib/brand-name），後台側欄也從那裡取字，不另寫字面值（#1364、#1354）。
  {
    files: ["src/components/reui/blocks/**/*.{ts,tsx}"],
    ignores: ["**/*.test.{ts,tsx}"],
    plugins: { rent: rentPlugin },
    rules: {
      "rent/ds-no-raw-values": ["error", { official: officialBlockClasses }],
      "rent/ds-layer-imports": ["error", { allow: [...baseImports.filter((name) => name !== "@/components/reui/ui/"), "@/components/reui/official/ui/", "@tanstack/react-table", "@/components/reui/ReuiRoot", "@/components/reui/patterns/ListRow", "@/components/reui/templates/list-table", "@/lib/brand-name", "./", "../tasks/"] }],
    },
  },
  // G5（#1130）：路由登記表裡已遷移的頁面檔與主元件只組合。頁面檔可匯入它的主元件。範圍隨登記表自動增加。
  ...ROUTE_REGISTRY.filter((e) => e.status === "migrated").flatMap((e) => [
    {
      files: [e.page],
      plugins: { rent: rentPlugin },
      rules: { "rent/ds-page-composes-only": ["error", { allowImports: e.mains.map((m) => m.replace(/^src\//, "@/").replace(/\.tsx$/, "")) }] },
    },
    ...(e.mains.length > 0
      ? [{ files: [...e.mains], plugins: { rent: rentPlugin }, rules: { "rent/ds-page-composes-only": ["error", { allowImports: [] }] } }]
      : []),
  ]),
  // 簽名框編輯器的展示頁（#1536）：編輯器是獨立的業務元件，版型不得匯入它（ADR-0118 決議 1），所以由主元件傳進版型的內容插槽。
  // 只放行示範元件這一個完整路徑，G5 的其他檢查照舊。
  {
    files: ["src/components/design-system-settings/SignatureEditorPrototype.tsx"],
    plugins: { rent: rentPlugin },
    rules: { "rent/ds-page-composes-only": ["error", { allowImports: ["@/components/signature-editor/SignatureEditorDemo"] }] },
  },
  // 只有一位管理員的提醒的展示頁（#1788）：兩個畫面的內容是業務元件，做法同簽名框編輯器。
  {
    files: ["src/components/design-system-settings/SecondAdminPrototype.tsx"],
    plugins: { rent: rentPlugin },
    rules: { "rent/ds-page-composes-only": ["error", { allowImports: ["@/components/second-admin/SecondAdminDemo"] }] },
  },
  // 紙本簽署確認頁的展示頁（#1537）：畫面與假的送出流程是獨立的業務元件，版型不得匯入它（ADR-0118 決議 1），所以由主元件傳進版型的 standalone 插槽。
  // 做法同簽名框編輯器：只放行這一個完整路徑，G5 的其他檢查照舊。
  {
    files: ["src/components/design-system-settings/PaperConfirmPrototype.tsx"],
    plugins: { rent: rentPlugin },
    rules: { "rent/ds-page-composes-only": ["error", { allowImports: ["@/components/paper-confirm/PrototypeFlow"] }] },
  },
  // 資產這一組原型（#1709、#1834）：待辦、單位、押金與對話框是獨立的業務元件，版型不得匯入它（ADR-0118 決議 1），所以由主元件傳進詳情版型的插槽。
  // 做法同簽名框編輯器：只放行這一個完整路徑，G5 的其他檢查照舊。業務元件自己受 prototypeScope 的規則管。
  {
    files: ["src/components/design-system-settings/AssetHomePrototype.tsx", "src/components/design-system-settings/AssetSalePrototype.tsx", "src/components/design-system-settings/AssetMoneyPrototype.tsx", "src/components/design-system-settings/AssetEntryPrototype.tsx", "src/components/design-system-settings/AssetDocsPrototype.tsx", "src/components/design-system-settings/AssetMattersPrototype.tsx"],
    plugins: { rent: rentPlugin },
    rules: { "rent/ds-page-composes-only": ["error", { allowImports: ["@/components/asset-prototype/use-asset-prototype"] }] },
  },
  // 頁面結構規則的基準（#279）：既有頁面還沒改完的違反。allow 是該檔容許的筆數。
  // 超過報錯，少於也報錯（要求把 allow 改成實際筆數，降到 0 就刪掉那一行）。所以頁面改好後必須回來降低基準。
  // 每個檔寫原因與預計移除的票。目前沒有對應的頁面票的，寫「尚未開票」，開票時把移除寫進那張票的驗收條件。
  // 原因與票號只寫在這裡，不寫進 backoffice-ui skill。
  {
    // K8：同檔多張卡片，裝表單的那張沒有標題。K33：沒有通過驗證的業別時，空狀態的動作「前往執業主體」是 primary。
    // 預計移除：尚未開票（母票 #197）。
    files: ["src/components/mandate-requests/RequestNewPage.tsx"],
    rules: {
      "rent/ui-card-needs-title": ["error", { allow: 1 }],
      "rent/ui-empty-action-default": ["error", { allow: 1 }],
    },
  },
  {
    // K33：沒有可申請的業別時，空狀態的動作是 primary。預計移除：尚未開票（母票 #197）。
    files: ["src/components/proxy-requests/ProxyRequestNewPage.tsx"],
    rules: { "rent/ui-empty-action-default": ["error", { allow: 1 }] },
  },
  {
    // K15：核對管道與查詢頁別並排。兩欄各有三個以上的字，不屬於「短而相關」。預計移除：尚未開票（母票 #197）。
    files: ["src/components/CredentialReviewPanel.tsx"],
    rules: { "rent/ui-form-no-columns": ["error", { allow: 2 }] },
  },
  {
    // K15：審核台的核對表單有兩排，各用兩欄並排。預計移除：尚未開票（母票 #197）。
    files: ["src/components/DeskItemPanel.tsx"],
    rules: { "rent/ui-form-no-columns": ["error", { allow: 4 }] },
  },
  {
    // K27：執業主體的列內「上傳同意書」按鈕沒有 type。預計移除：尚未開票（母票 #197）。
    files: ["src/components/PractitionerPanel.tsx"],
    rules: { "rent/ui-table-action-link": ["error", { allow: 1 }] },
  },
  {
    // K27：修繕列表的列內按鈕沒有 size="small"。預計移除：尚未開票（母票 #197）。
    files: ["src/components/repairs/RepairList.tsx"],
    rules: { "rent/ui-table-action-link": ["error", { allow: 1 }] },
  },
  // K3（#783 起由規則檢查）：既有檔案同檔有兩顆以上主要按鈕。多數是條件互斥（同一時間只顯示一顆）或分在不同步驟，
  // 要逐頁確認後改成一顆。預計移除：尚未開票（母票 #197）。
  { files: ["src/components/DeskItemPanel.tsx"], rules: { "rent/ui-one-primary": ["error", { allow: 1 }] } },
  { files: ["src/components/InquiryDetail.tsx"], rules: { "rent/ui-one-primary": ["error", { allow: 1 }] } },
  { files: ["src/components/PractitionerPanel.tsx"], rules: { "rent/ui-one-primary": ["error", { allow: 2 }] } },
  { files: ["src/components/mandate-requests/DraftContractEntry.tsx"], rules: { "rent/ui-one-primary": ["error", { allow: 1 }] } },
  { files: ["src/components/mandate-requests/RequestNewPage.tsx"], rules: { "rent/ui-one-primary": ["error", { allow: 1 }] } },
  { files: ["src/components/ownership/RekeyReview.tsx"], rules: { "rent/ui-one-primary": ["error", { allow: 2 }] } },
  { files: ["src/components/proxy-requests/ProxyRequestDetail.tsx"], rules: { "rent/ui-one-primary": ["error", { allow: 3 }] } },
  { files: ["src/components/proxy-requests/ProxyRequestNewPage.tsx"], rules: { "rent/ui-one-primary": ["error", { allow: 1 }] } },
  { files: ["src/components/repairs/RepairCompleteModal.tsx"], rules: { "rent/ui-one-primary": ["error", { allow: 2 }] } },
  { files: ["src/components/repairs/RepairCreateForm.tsx"], rules: { "rent/ui-one-primary": ["error", { allow: 1 }] } },
  // 型別感知的規則（MIL-80，ADR-0012 決議 14）：漏寫 await 時 tsc 不一定報錯，這兩條補上。
  // 需要 projectService，所以只套用在 src 的 TypeScript 檔案。
  {
    files: ["src/**/*.{ts,tsx}"],
    languageOptions: {
      parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname },
    },
    rules: {
      "@typescript-eslint/no-floating-promises": "error",
      "@typescript-eslint/no-misused-promises": "error",
    },
  },
  // 回應與交易的寫法限制（MIL-80）。
  // 1. Response.json 的參數型別是 any，Promise 會被序列化成 {}。一律走 src/lib/http.ts 的 jsonOk、jsonError。
  // 2. withTx 的 callback 內不得有外部 API 呼叫與計時器：交易佔著連線，外部呼叫一慢連線池就被耗盡
  //    （ADR-0012 決議 10）。這裡只擋最直接的寫法。經由別的函式間接呼叫抓不到，靠 review。
  {
    files: ["src/**/*.{ts,tsx}"],
    ignores: ["src/lib/http.ts"],
    rules: {
      "no-restricted-syntax": [
        "error",
        {
          selector:
            "CallExpression[callee.type='MemberExpression'][callee.property.name='json'][callee.object.name=/^(Response|NextResponse)$/]",
          message: "不得直接用 Response.json：改用 src/lib/http.ts 的 jsonOk 或 jsonError，漏寫 await 時 tsc 才會報錯。",
        },
        {
          selector:
            "CallExpression[callee.name='withTx'] CallExpression[callee.name=/^(fetch|setTimeout|setInterval|setImmediate)$/]",
          message: "withTx 的 callback 內不得呼叫外部 API 或計時器。外部呼叫改寫 outbox，提交後再派送。",
        },
        {
          selector:
            "CallExpression[callee.name='withTx'] CallExpression:matches([callee.object.name=/^(fs|fsp)$/], [callee.object.object.name=/^(fs|fsp)$/])",
          message: "withTx 的 callback 內不得做 fs 操作。檔案存取放在交易之外。",
        },
      ],
    },
  },
]);

export default eslintConfig;
