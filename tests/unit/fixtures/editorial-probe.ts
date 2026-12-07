/**
 * The editorial protocol's modules as one script for a browser page (tests/unit/editorial-browser.test.ts): the
 * same code the browser writer will run, put on the page's global for the test to call.
 */
import * as bootstrap from '../../../src/shared/editorial/bootstrap';
import * as bytes from '../../../src/shared/editorial/bytes';
import * as envelope from '../../../src/shared/editorial/envelope';
import * as hpke from '../../../src/shared/editorial/hpke';
import * as signatures from '../../../src/shared/editorial/signatures';

(globalThis as Record<string, unknown>).editorial = { bootstrap, bytes, envelope, hpke, signatures };
