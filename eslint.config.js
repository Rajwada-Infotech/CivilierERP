import js from "@eslint/js";
import globals from "globals";
import reactHooks from "eslint-plugin-react-hooks";
import reactRefresh from "eslint-plugin-react-refresh";
import tseslint from "typescript-eslint";

export default tseslint.config(
  // The Expo apps (mobile-*) have their own toolchains and are not linted from here.
  { ignores: ["dist", "backend/node_modules", "backend/uploads", "backend/coverage", "mobile-*"] },
  // Backend: plain CommonJS on Node. Recommended rules only, to catch real mistakes (undefined names, unreachable
  // code, duplicate keys) rather than style.
  {
    files: ["backend/**/*.js"],
    extends: [js.configs.recommended],
    languageOptions: {
      ecmaVersion: 2023,
      sourceType: "commonjs",
      globals: { ...globals.node, ...globals.jest },
    },
    // Errors are what breaks at runtime (no-undef and the rest of recommended). These are reported as warnings
    // until the backlog is cleared, so CI starts green.
    rules: {
      "no-unused-vars": "warn",
      "no-empty": "warn",
      "no-useless-escape": "warn",
      "no-control-regex": "warn",
      "no-extra-boolean-cast": "warn",
      "no-irregular-whitespace": "warn",
      "no-loss-of-precision": "warn",
      "no-constant-condition": "warn",
      "no-prototype-builtins": "warn",
      "no-regex-spaces": "warn",
    },
  },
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
