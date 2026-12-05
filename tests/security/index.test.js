import { runColorValidationTests } from './color-validation.test.js';
import { runTextFieldValidationTests } from './free-text-validation.test.js';
import { runDropdownInjectionTests } from './dropdown-injection.test.js';
import { runGeneratedCodeCheckTests } from './generated-code-check.test.js';
import { runAuthoredContentTests } from './authored-content.test.js';
import { runAssetRequestTests } from './asset-requests.test.js';
import { runEngineDropdownLookupTests } from './engine-dropdown-lookups.test.js';

export function runSecurityTests(flock) {
  runColorValidationTests();
  runTextFieldValidationTests();
  runDropdownInjectionTests();
  runGeneratedCodeCheckTests();
  runAuthoredContentTests();
  runAssetRequestTests(flock);
  runEngineDropdownLookupTests();
}
