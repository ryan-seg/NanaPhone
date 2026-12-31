// Catches names that are used but never declared or imported. A syntax check passes those, and they only fail on the tablet.
import globals from 'globals';

export default [{
  files: ['**/*.js'],
  languageOptions: {
    ecmaVersion: 2023,
    sourceType: 'module',
    globals: { ...globals.browser, ...globals.serviceworker }
  },
  linterOptions: { reportUnusedDisableDirectives: false },
  rules: {
    'no-undef': 'error',
    'no-const-assign': 'error',
    'no-import-assign': 'error',
    'no-dupe-keys': 'error',
    'no-redeclare': 'error'
  }
}];
