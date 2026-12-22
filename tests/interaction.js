// Gesture-degrade, rendering, side-chain, clip, capture, merge, and invariant tests.
//
//   node tests/interaction.js [suite-filter]
//
// Suites live in tests/interaction/*.js and share the lifted harness in
// tests/lib/lifted.js plus fixture helpers in tests/lib/interaction_helpers.js.
'use strict';

const { getCounts } = require('./lib/lifted.js');

const SUITES = [
    ['gesture_and_panel', './interaction/gesture_and_panel.js'],
    ['sidechains_and_color', './interaction/sidechains_and_color.js'],
    ['halo_and_clip', './interaction/halo_and_clip.js'],
    ['selection_and_contacts', './interaction/selection_and_contacts.js'],
    ['capture_and_state', './interaction/capture_and_state.js'],
    ['elements_and_toggles', './interaction/elements_and_toggles.js'],
    ['cost_and_merge', './interaction/cost_and_merge.js'],
    ['visibility_and_invariants', './interaction/visibility_and_invariants.js'],
];

const filter = process.argv[2] || '';
let ran = 0;
for (const [name, modPath] of SUITES) {
    if (filter && !name.includes(filter)) continue;
    require(modPath)();
    ran++;
}
if (!ran) {
    console.error('No interaction suite matching: ' + filter);
    process.exit(2);
}
const { pass, fail } = getCounts();
console.log(fail ? ('FAILURES ' + fail) : 'all ' + pass + ' checks passed');
process.exit(fail ? 1 : 0);
