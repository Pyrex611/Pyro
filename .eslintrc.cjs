module.exports = {
  root: true,
  parser: "@typescript-eslint/parser",
  parserOptions: {
    ecmaVersion: "latest",
    sourceType: "module",
    ecmaFeatures: { jsx: true },
  },
  plugins: ["@typescript-eslint"],
  extends: ["eslint:recommended", "plugin:@typescript-eslint/recommended", "prettier"],
  env: { node: true, browser: true, es2022: true },
  ignorePatterns: ["node_modules", ".next", "dist", "**/*.test.ts", "next-env.d.ts"],
  rules: {
    "@typescript-eslint/no-explicit-any": "off",
    "@typescript-eslint/no-unused-vars": [
      "warn",
      { argsIgnorePattern: "^_", varsIgnorePattern: "^_", caughtErrors: "none" },
    ],
    "@typescript-eslint/no-require-imports": "off",
    "no-empty": ["error", { allowEmptyCatch: true }],
    "no-undef": "off",
    "no-unused-vars": "off",
    "no-control-regex": "off",
    "no-useless-escape": "off",
  },
};
