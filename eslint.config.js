const js = require("@eslint/js");
const globals = require("globals");

const warnRecommended = Object.fromEntries(
    Object.entries(js.configs.recommended.rules).map(([rule, setting]) => [
        rule,
        setting === "error" || setting === 2
            ? "warn"
            : Array.isArray(setting) && (setting[0] === "error" || setting[0] === 2)
                ? ["warn", ...setting.slice(1)]
                : setting,
    ])
);

module.exports = [
    {
        ignores: ["node_modules/**", "public/**", "seeders/**", "tmp/**"],
    },
    {
        files: ["lambda/**/*.js"],
        languageOptions: {
            ecmaVersion: "latest",
            sourceType: "module",
            globals: { ...globals.node },
        },
        rules: {
            ...warnRecommended,
            "no-unused-vars": ["warn", { argsIgnorePattern: "^_", varsIgnorePattern: "^_" }],
            "no-console": "off",
        },
    },
    {
        files: ["**/*.js"],
        ignores: ["lambda/**/*.js"],
        languageOptions: {
            ecmaVersion: "latest",
            sourceType: "commonjs",
            globals: { ...globals.node },
        },
        rules: {
            ...warnRecommended,
            "no-unused-vars": ["warn", { argsIgnorePattern: "^_", varsIgnorePattern: "^_" }],
            "no-console": "off",
        },
    },
];
