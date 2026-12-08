/**
 * This is intended to be a basic starting point for linting in your app.
 * It relies on recommended configs out of the box for simplicity, but you can
 * and should modify this configuration to best suit your team's needs.
 */

/** @type {import('eslint').Linter.Config} */
module.exports = {
  root: true,
  parserOptions: {
    ecmaVersion: "latest",
    sourceType: "module",
    ecmaFeatures: {
      jsx: true,
    },
  },
  env: {
    browser: true,
    commonjs: true,
    es6: true,
  },
  ignorePatterns: ["!**/.server", "!**/.client"],

  // Base config
  extends: ["eslint:recommended"],

  overrides: [
    // React
    {
      files: ["**/*.{js,jsx,ts,tsx}"],
      plugins: ["react", "jsx-a11y"],
      extends: [
        "plugin:react/recommended",
        "plugin:react/jsx-runtime",
        "plugin:react-hooks/recommended",
        "plugin:jsx-a11y/recommended",
      ],
      settings: {
        react: {
          version: "detect",
        },
        formComponents: ["Form"],
        linkComponents: [
          { name: "Link", linkAttribute: "to" },
          { name: "NavLink", linkAttribute: "to" },
        ],
        "import/resolver": {
          typescript: {},
        },
      },
      rules: {
        "react/no-unknown-property": ["error", { ignore: ["variant"] }],
      },
    },

    // UI copied from the reference app: plain JSX without prop-types.
    {
      // Copied as written so the screens behave exactly like the reference app.
      // Its style and React-compiler hints are reported as warnings, not
      // errors, so they stay visible without forcing a rewrite of its logic.
      files: [
        "app/components/reference/**/*.{js,jsx}",
        "app/routes/**/*.jsx",
        "app/lib/reference/**/*.js",
      ],
      rules: {
        "react/prop-types": "off",
        "react-hooks/set-state-in-effect": "warn",
        "react-hooks/refs": "warn",
        "react-hooks/purity": "warn",
        "react-hooks/immutability": "warn",
        "react-hooks/static-components": "warn",
        "react-hooks/preserve-manual-memoization": "warn",
        "react/no-unescaped-entities": "warn",
        "no-unused-vars": "warn",
        "jsx-a11y/label-has-associated-control": ["warn", { depth: 4 }],
        "jsx-a11y/click-events-have-key-events": "warn",
        "jsx-a11y/no-static-element-interactions": "warn",
        "jsx-a11y/no-noninteractive-element-interactions": "warn",
        "jsx-a11y/no-autofocus": "warn",
        "jsx-a11y/anchor-is-valid": "warn",
      },
    },
    // Reference validators reject control characters on purpose.
    {
      files: ["app/lib/reference/**/*.js"],
      rules: { "no-control-regex": "off" },
    },

    // Typescript
    {
      files: ["**/*.{ts,tsx}"],
      plugins: ["@typescript-eslint", "import"],
      parser: "@typescript-eslint/parser",
      settings: {
        "import/internal-regex": "^~/",
        "import/resolver": {
          node: {
            extensions: [".ts", ".tsx"],
          },
          typescript: {
            alwaysTryTypes: true,
          },
        },
      },
      extends: [
        "plugin:@typescript-eslint/recommended",
        "plugin:import/recommended",
        "plugin:import/typescript",
      ],
      rules: {
        // Raw SQL result rows, Shopify webhook payloads and GraphQL responses
        // are genuinely untyped at the boundary — every one of them is validated
        // or narrowed immediately afterwards. Erroring here only bought a wall
        // of `eslint-disable` comments, so this stays visible as a warning.
        "@typescript-eslint/no-explicit-any": "warn",
      },
    },

    // Node
    {
      files: [
        ".eslintrc.cjs",
        "vite.config.{js,ts}",
        ".graphqlrc.{js,ts}",
        "shopify.server.{js,ts}",
        "**/*.server.{js,ts}",
      ],
      env: {
        node: true,
      },
    },
  ],
  globals: {
    shopify: "readonly"
  },
};
