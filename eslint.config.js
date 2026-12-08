import js from "@eslint/js";
import globals from "globals";
import reactHooks from "eslint-plugin-react-hooks";
import reactRefresh from "eslint-plugin-react-refresh";
import tseslint from "typescript-eslint";

export default tseslint.config(
  // The Expo apps (mobile-*) have their own toolchains and are not linted from here.
  { ignores: ["dist", "backend", "mobile-*"] },
  {
    extends: [js.configs.recommended, ...tseslint.configs.recommended],
    files: ["**/*.{ts,tsx}"],
    languageOptions: {
      ecmaVersion: 2020,
      globals: globals.browser,
    },
    plugins: {
      "react-hooks": reactHooks,
      "react-refresh": reactRefresh,
    },
    rules: {
      ...reactHooks.configs.recommended.rules,
      // Browser globals that shadow a missing local helper silently (e.g. Chrome's window.when() returns an
      // Observable, which crashes React when rendered — happened on Legal → Approvals → Amendments).
      "no-restricted-globals": ["error", { name: "when", message: "window.when() is the browser Observable API — define or import your own helper." }],
      "react-refresh/only-export-components": "off",
      "@typescript-eslint/no-unused-vars": "off",
      "@typescript-eslint/no-explicit-any": "warn",
    },
  },
);
