// Node smoke test runner for the cartoon renderer.
//
//   node tests/smoke.js                 # test the source
//   node tests/smoke.js py2Dmol/resources/bundles/py2Dmol.notebook.min.js
'use strict';
const { getFailures } = require('./smoke/harness.js');

const SUITES = [
    './smoke/core_and_ribbons.js',
    './smoke/ligand_sticks.js',
    './smoke/sidechains_and_contacts.js',
    './smoke/ink_and_tube.js',
];
for (const mod of SUITES) require(mod)();
process.exit(getFailures() ? 1 : 0);
