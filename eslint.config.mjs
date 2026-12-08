import globals from 'globals';
import pluginJs from '@eslint/js';

const DOM_CONTENT_LOADED = {
  selector: "CallExpression[callee.property.name='addEventListener'][arguments.0.value='DOMContentLoaded']",
  message: "Use whenDomReady from main/domReady.js: in production the app's modules can run after DOMContentLoaded.",
};

// Flock never turns strings into HTML (see AGENTS.md): build elements with ui/dom.js.
const HTML_MESSAGE =
  'Build elements with h/s/svgIcon from ui/dom.js and set text with textContent; authored pages go through renderAuthoredContent.';
const HTML_STRINGS = [
  { selector: "AssignmentExpression[left.property.name=/^(innerHTML|outerHTML)$/]", message: HTML_MESSAGE },
  {
    selector: "CallExpression[callee.property.name=/^(insertAdjacentHTML|setHTMLUnsafe|createContextualFragment)$/]",
    message: HTML_MESSAGE,
  },
  { selector: "CallExpression[callee.object.name='document'][callee.property.name=/^write(ln)?$/]", message: HTML_MESSAGE },
];
const DOM_PARSER = { selector: "NewExpression[callee.name='DOMParser']", message: HTML_MESSAGE };

const SCRIPT_MESSAGE =
  "'strict-dynamic' trusts any script that Flock code creates, so scripts and workers are only created in runtime/sandbox.js and runtime/dracoWorkers.js.";
const GLOBAL_OBJECT = '/^(window|self|globalThis)$/';
const SCRIPT_CREATION = [
  {
    selector: "CallExpression[callee.property.name='createElement'][arguments.0.value=/(^|:)script$/i]",
    message: SCRIPT_MESSAGE,
  },
  {
    selector: "CallExpression[callee.property.name='createElementNS'][arguments.1.value=/(^|:)script$/i]",
    message: SCRIPT_MESSAGE,
  },
  { selector: "NewExpression[callee.name=/^(Worker|SharedWorker)$/]", message: SCRIPT_MESSAGE },
  {
    selector: `NewExpression[callee.property.name=/^(Worker|SharedWorker)$/][callee.object.name=${GLOBAL_OBJECT}]`,
    message: SCRIPT_MESSAGE,
  },
  { selector: "CallExpression[callee.name='importScripts']", message: SCRIPT_MESSAGE },
  {
    selector: `CallExpression[callee.property.name='importScripts'][callee.object.name=${GLOBAL_OBJECT}]`,
    message: SCRIPT_MESSAGE,
  },
];
const TAG_MESSAGE =
  'Pass a fixed tag name, or build the element with h or s from ui/dom.js, which refuse script and other risky elements.';
const DYNAMIC_TAGS = [
  {
    selector:
      "CallExpression[callee.property.name='createElement'][arguments.length>0][arguments.0.type!='Literal']",
    message: TAG_MESSAGE,
  },
  {
    selector:
      "CallExpression[callee.property.name='createElementNS'][arguments.length>1][arguments.1.type!='Literal']",
    message: TAG_MESSAGE,
  },
];
const DYNAMIC_IMPORT = [
  {
    selector: "ImportExpression[source.type!='Literal']",
    message: "Import a fixed path: 'strict-dynamic' would trust a module whose path came from data.",
  },
];
const NAVIGATION_MESSAGE = 'Flock code never navigates the page or opens windows: CSP cannot limit where they go.';
const NAVIGATION = [
  { selector: "AssignmentExpression[left.name='location']", message: NAVIGATION_MESSAGE },
  { selector: "AssignmentExpression[left.property.name='location']", message: NAVIGATION_MESSAGE },
  { selector: "AssignmentExpression[left.object.name='location']", message: NAVIGATION_MESSAGE },
  {
    selector: "AssignmentExpression[left.object.property.name='location']",
    message: NAVIGATION_MESSAGE,
  },
  {
    selector: "CallExpression[callee.property.name=/^(assign|replace)$/][callee.object.name='location']",
    message: NAVIGATION_MESSAGE,
  },
  {
    selector:
      "CallExpression[callee.property.name=/^(assign|replace)$/][callee.object.property.name='location']",
    message: NAVIGATION_MESSAGE,
  },
  {
    selector: `CallExpression[callee.object.name=${GLOBAL_OBJECT}][callee.property.name='open']`,
    message: NAVIGATION_MESSAGE,
  },
  { selector: "CallExpression[callee.type='Identifier'][callee.name='open']", message: NAVIGATION_MESSAGE },
];
const CSS_MESSAGE =
  'Keep CSS text fixed: set computed values one property at a time with style.x or style.setProperty, so a value cannot add CSS.';
const CSS_TEXT = [
  {
    selector:
      "AssignmentExpression[left.property.name='cssText'][right.type!='Literal']:not([right.type='TemplateLiteral'][right.expressions.length=0])",
    message: CSS_MESSAGE,
  },
  {
    selector: "CallExpression[callee.property.name='setAttribute'][arguments.0.value=/^style$/i]",
    message: CSS_MESSAGE,
  },
  {
    selector: 'CallExpression[callee.property.name=/^(insertRule|replaceSync)$/]',
    message: CSS_MESSAGE,
  },
  {
    selector:
      "CallExpression[callee.name=/^(h|s)$/] > ObjectExpression > Property:matches([key.name='style'], [key.value='style'])",
    message: CSS_MESSAGE,
  },
  { selector: "NewExpression[callee.name='CSSStyleSheet']", message: CSS_MESSAGE },
  { selector: "NewExpression[callee.property.name='CSSStyleSheet']", message: CSS_MESSAGE },
  {
    selector: "CallExpression[callee.property.name='createElement'][arguments.0.value=/^style$/i]",
    message: CSS_MESSAGE,
  },
  {
    selector: "CallExpression[callee.property.name='createElementNS'][arguments.1.value=/(^|:)style$/i]",
    message: CSS_MESSAGE,
  },
];
const CODE_LOADING = [...DYNAMIC_IMPORT, ...NAVIGATION];

/** @type {import('eslint').Linter.Config[]} */
export default [
  {
    ignores: [
      'node_modules/',
      'dev-dist/',
      'dist/',
      'examples/',
      '.local/',
      '**/.local/',
      'test-playwright.js',
      'test-visual.js',
    ],
  },
  {
    languageOptions: {
      globals: {
        ...globals.browser,
        __FLOCK_SES_SRI__: 'readonly',
      },
    },
  },
  {
    files: ['tests/**/*.test.js'],
    languageOptions: {
      globals: {
        ...globals.chai,
        ...globals.mocha,
        chai: 'readonly',
      },
    },
  },
  {
    files: ['scripts/**/*.mjs', 'scripts/**/*.js', '**/scripts/**/*.js'],
    languageOptions: {
      globals: {
        ...globals.node,
      },
    },
  },
  {
    files: [
      '*.config.js',
      '*.config.mjs',
      '*.config.cjs',
      '**/*.config.js',
      '**/*.config.mjs',
      '**/*.config.cjs',
    ],
    languageOptions: {
      globals: {
        ...globals.node,
      },
    },
  },
  pluginJs.configs.recommended,
  {
    rules: {
      'no-unused-vars': ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_' }],
    },
  },
  {
    ignores: ['tests/**', 'scripts/**'],
    rules: { 'no-eval': 'error', 'no-new-func': 'error', 'no-implied-eval': 'error' },
  },
  {
    ignores: ['tests/**', 'scripts/**', 'main/domReady.js', 'ui/authoredContent.js'],
    rules: {
      'no-restricted-syntax': [
        'error',
        DOM_CONTENT_LOADED,
        ...HTML_STRINGS,
        DOM_PARSER,
        ...SCRIPT_CREATION,
        ...DYNAMIC_TAGS,
        ...CODE_LOADING,
        ...CSS_TEXT,
      ],
    },
  },
  {
    files: ['ui/dom.js'],
    rules: {
      'no-restricted-syntax': [
        'error',
        DOM_CONTENT_LOADED,
        ...HTML_STRINGS,
        DOM_PARSER,
        ...SCRIPT_CREATION,
        ...CODE_LOADING,
        ...CSS_TEXT,
      ],
    },
  },
  {
    files: ['main/export.js'],
    rules: {
      'no-restricted-syntax': [
        'error',
        DOM_CONTENT_LOADED,
        ...HTML_STRINGS,
        DOM_PARSER,
        ...SCRIPT_CREATION,
        ...DYNAMIC_TAGS,
        ...CODE_LOADING,
      ],
    },
  },
  {
    files: ['runtime/sandbox.js', 'runtime/dracoWorkers.js'],
    rules: {
      'no-restricted-syntax': [
        'error',
        DOM_CONTENT_LOADED,
        ...HTML_STRINGS,
        DOM_PARSER,
        ...DYNAMIC_TAGS,
        ...CODE_LOADING,
        ...CSS_TEXT,
      ],
    },
  },
  {
    files: ['main/domReady.js'],
    rules: {
      'no-restricted-syntax': [
        'error',
        ...HTML_STRINGS,
        DOM_PARSER,
        ...SCRIPT_CREATION,
        ...DYNAMIC_TAGS,
        ...CODE_LOADING,
        ...CSS_TEXT,
      ],
    },
  },
  {
    files: ['ui/authoredContent.js'],
    rules: {
      'no-restricted-syntax': [
        'error',
        DOM_CONTENT_LOADED,
        ...HTML_STRINGS,
        ...SCRIPT_CREATION,
        ...DYNAMIC_TAGS,
        ...CODE_LOADING,
        ...CSS_TEXT,
      ],
    },
  },
];
