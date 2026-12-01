import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";
import rentPlugin from "./eslint-rules/index.mjs";

// 承租人端與 demo 頁不在 UI 重構範圍（MIL-167），不套用 inline style 規則。
const inlineStyleExempt = [
  "src/app/tenant/**",
  "src/components/Tenant*.tsx",
  "src/app/demo/**",
  "src/components/DemoOtpList.tsx",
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
  "src/components/OwnerOverview.tsx",
  // 公開連結頁：給沒有帳號的人用，外框不是後台殼層。
  "src/app/confirm/**",
  "src/app/proxy-confirm/**",
  "src/app/request/**",
  "src/components/paper-confirm/**",
  "src/components/proxy-confirm/**",
  "src/components/public-confirm/**",
  "src/components/mandate-requests/RequestLinkPage.tsx",
  // 登入頁：沒有殼層。
  "src/app/login/**",
  "src/components/LoginForm.tsx",
  "src/components/AuthPanel.tsx",
  // 設計頁與元件展示：內部用，刻意展示各種寫法。
  "src/app/design/**",
  "src/components/DesignShowcase.tsx",
  // demo 頁：展示用，不是產品畫面。
  "src/app/demo/**",
  "src/components/DemoOtpList.tsx",
  // 骨架畫面：只模仿版型的外形，沒有標題與按鈕，本來就違反內容規則。
  "**/*Skeleton.tsx",
  // 測試檔：用假資料拼出各種寫法。
  "**/*.test.tsx",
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
  ]),
  // inline style（style 屬性）一律禁止（MIL-174、ADR-0090、MIL-185）。範圍內的違規是 0，任何新增都是錯誤。
  // 例外只有承租人端與 demo 頁（上面的 inlineStyleExempt）。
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
    },
  },
  // K6 的既有違反用基準記下（#277、#278）：空狀態的「建立合約」是 primary。
  // 票 #272 會把它改成 default 的「前往物件」，那張票必須把這兩筆 allow 拿掉。
  {
    files: ["src/components/CaseList.tsx", "src/components/ContractList.tsx"],
    plugins: { rent: rentPlugin },
    rules: { "rent/ui-list-create-in-header": ["error", { allow: 1 }] },
  },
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
