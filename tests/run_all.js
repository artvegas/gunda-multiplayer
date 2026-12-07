'use strict';

const fs = require('fs');
const path = require('path');

const unitTests = require('./unit_config_qr.test');
const broadcastSimTests = require('./broadcast_sim.test');
const uiDomTests = require('./ui_broadcast_dom.test');
const debuggerTests = require('./debugger_broadcast.test');

async function main() {
    const t0 = Date.now();
    const capturedSnapshots = new Map();

    // Verify client script parses cleanly with Node syntax validator
    const indexHtml = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
    const lastOpen = indexHtml.lastIndexOf('<script>');
    const lastClose = indexHtml.lastIndexOf('</script>');
    new Function(indexHtml.slice(lastOpen + '<script>'.length, lastClose));
    console.log('[1/5] index.html <script> syntax OK');

    const unitRes = await unitTests.run();
    console.log('[2/5] Unit / Config / QR / Story tests PASSED:', JSON.stringify(unitRes));

    const simRes = await broadcastSimTests.run({ capturedSnapshots });
    console.log(`[3/5] Broadcast Mode E2E Simulations (${simRes.simulations} configs, 5p..20p) PASSED:`);
    for (const d of simRes.details) {
        console.log(`      - ${d.label} => winner=${d.winner} in ${d.rounds} round(s)`);
    }

    const uiRes = await uiDomTests.run(capturedSnapshots);
    console.log('[4/5] UI / DOM Verification (20p Broadcast Display + All Phone Roles) PASSED:', JSON.stringify(uiRes));

    const dbgRes = await debuggerTests.run();
    console.log('[5/5] Debugger Broadcast Mode (TV + Phones + Auto-Complete) PASSED:', JSON.stringify(dbgRes));

    console.log(`ALL_TESTS_PASSED in ${((Date.now() - t0) / 1000).toFixed(2)}s`);
}

main().catch(err => {
    console.error('TEST_SUITE_FAILED:', err);
    process.exit(1);
});
