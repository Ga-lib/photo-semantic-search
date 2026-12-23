import js from "@eslint/js";
import globals from "globals";

export default [
  { ignores: ["dist/", "coverage/", ".wrangler/"] },
  js.configs.recommended,
  { rules: { "no-control-regex": "off" } },
  { files: ["src/**", "demo/**", "tests/**", "*.config.js"], languageOptions: { globals: { ...globals.serviceworker, ...globals.node } } },
  { files: ["public/**"], languageOptions: { globals: globals.browser } },
];
