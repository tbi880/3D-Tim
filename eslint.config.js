// ESLint 9 reads this file ("flat config"); the `.eslintrc.cjs` it replaced was no longer
// loaded at all, so `npm run lint` only printed an error.
//
// `@eslint/js` and `globals` are ESLint's own dependencies, not this project's: they are
// installed with it and need no entry in package.json.
import js from '@eslint/js';
import globals from 'globals';
import react from 'eslint-plugin-react';
import reactCompiler from 'eslint-plugin-react-compiler';
import reactHooks from 'eslint-plugin-react-hooks';
import reactRefresh from 'eslint-plugin-react-refresh';

export default [
    { ignores: ['dist/**', 'public/**', 'node_modules/**', 'tools/**', 'Claude outputs/**'] },
    js.configs.recommended,
    {
        files: ['src/**/*.{js,jsx}'],
        languageOptions: {
            ecmaVersion: 'latest',
            sourceType: 'module',
            globals: { ...globals.browser, ...globals.es2020 },
            parserOptions: { ecmaFeatures: { jsx: true } },
        },
        settings: { react: { version: '18.3.1' } },
        plugins: {
            react,
            'react-hooks': reactHooks,
            'react-refresh': reactRefresh,
            'react-compiler': reactCompiler,
        },
        rules: {
            ...react.configs.flat.recommended.rules,
            ...react.configs.flat['jsx-runtime'].rules,

            // Errors: what is wrong whoever reads it.
            'react-hooks/rules-of-hooks': 'error',
            // (`_name` for a parameter that has to be there; `{ [key]: gone, ...rest }` is how a key is left out.)
            'no-unused-vars': ['error', { argsIgnorePattern: '^_', ignoreRestSiblings: true }],
            // (A CJK range in xr/canvasPanel.js holds the ideographic space on purpose.)
            'no-irregular-whitespace': ['error', { skipRegExps: true }],

            // Off: rules that do not fit this code. Nothing here declares prop types, and a
            // react-three-fiber scene is made of three.js properties (`position`, `args`,
            // `attach`...) that the DOM rule takes for misspelt HTML attributes.
            'react/prop-types': 'off',
            'react/no-unknown-property': 'off',

            // Warnings: debt in the site's older pages, listed so it can be seen and paid off
            // file by file. None of it is in src/game except where a comment says why.
            'react-hooks/exhaustive-deps': 'warn',
            'react-refresh/only-export-components': 'warn',
            // A component the React Compiler declines to optimise still works: it is only not memoised.
            'react-compiler/react-compiler': 'warn',
            'react/no-unescaped-entities': 'warn',
            'react/display-name': 'warn',
            'no-async-promise-executor': 'warn',
        },
    },
    {
        // The game's tests and the campaign simulator run in Node.
        files: ['tests/**/*.js', 'scripts/**/*.mjs', '*.config.js'],
        languageOptions: {
            ecmaVersion: 'latest',
            sourceType: 'module',
            globals: { ...globals.node, ...globals.browser },
        },
    },
];
