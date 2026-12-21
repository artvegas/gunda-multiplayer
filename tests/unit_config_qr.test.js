'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const serverMod = require('../server');
const storiesMod = require('../stories');
const { REPO_ROOT } = require('./helpers');

function assertConfigBounds() {
    // 1. Broadcast Mode allows enabling AI bots OR playing phones-only
    const bBotsCfg = serverMod.normalizeConfig({
        broadcastMode: true,
        botMode: true,
        humanRole: 'detective',
        gundaCount: 2,
        detectiveCount: 2,
        medicCount: 1,
        totalPlayers: 10
    }, 10);
    assert.strictEqual(bBotsCfg.broadcastMode, true);
    assert.strictEqual(bBotsCfg.botMode, true, 'Broadcast Mode must support AI bots');
    assert.strictEqual(bBotsCfg.humanRole, 'detective', 'Broadcast Mode + bots preserves solo phone role preference');
    assert.strictEqual(bBotsCfg.totalPlayers, 10);

    // Syncing bots on an empty Broadcast+Bots lobby fills seats cleanly up to totalPlayers
    const fakeRoom = { lobby: [], config: bBotsCfg };
    serverMod.syncBotsInLobby(fakeRoom);
    assert.strictEqual(fakeRoom.lobby.length, 10, 'syncBotsInLobby should fill 10 AI bots when 0 humans joined');
    assert.strictEqual(serverMod.validateRoomStart(fakeRoom).ok, true, 'Broadcast+Bots lobby should validate start ready');

    // Broadcast Phones-Only preserves botMode=false
    const bPhonesOnly = serverMod.normalizeConfig({
        broadcastMode: true,
        botMode: false,
        gundaCount: 2,
        detectiveCount: 2,
        medicCount: 1,
        totalPlayers: 10
    }, 10);
    assert.strictEqual(bPhonesOnly.broadcastMode, true);
    assert.strictEqual(bPhonesOnly.botMode, false);
    assert.strictEqual(bPhonesOnly.hostPickGundas, false, 'hostPickGundas defaults to false');
    assert.strictEqual(bPhonesOnly.avatarTheme, 'desi', 'avatarTheme defaults to desi');

    const hostPickClassic = serverMod.normalizeConfig({ hostPickGundas: true, avatarTheme: 'classic' }, 6);
    assert.strictEqual(hostPickClassic.hostPickGundas, true);
    assert.strictEqual(hostPickClassic.avatarTheme, 'classic');
    const invalidTheme = serverMod.normalizeConfig({ avatarTheme: 'unknown' }, 6);
    assert.strictEqual(invalidTheme.avatarTheme, 'desi', 'Invalid avatarTheme falls back safely to desi');

    // 2. Role caps allow up to 6 each and clamp totalPlayers up to 20
    const maxed = serverMod.normalizeConfig({
        broadcastMode: true,
        gundaCount: 99,
        detectiveCount: 99,
        medicCount: 99,
        totalPlayers: 99
    }, 20);
    assert.strictEqual(maxed.gundaCount, 6);
    assert.strictEqual(maxed.detectiveCount, 6);
    assert.strictEqual(maxed.medicCount, 6);
    assert.strictEqual(maxed.totalPlayers, 20);

    // 3. Lower bounds enforce >= 1 Gunda, >= 0 Detective/Medic, minNeeded >= max(5, sum, 2G+1)
    const low = serverMod.normalizeConfig({
        gundaCount: 0,
        detectiveCount: -2,
        medicCount: -5,
        totalPlayers: 2
    }, 5);
    assert.strictEqual(low.gundaCount, 1);
    assert.strictEqual(low.detectiveCount, 0);
    assert.strictEqual(low.medicCount, 0);
    assert.strictEqual(low.totalPlayers, 5);

    // 4. Ability auto-scaling respects abilities and preserves explicit overrides
    const smallAbs = serverMod.computeRecommendedAbilities({ totalPlayers: 5, gundaCount: 1, detectiveCount: 1, medicCount: 1 });
    const largeAbs = serverMod.computeRecommendedAbilities({ totalPlayers: 20, gundaCount: 5, detectiveCount: 3, medicCount: 3 });
    assert.strictEqual(typeof smallAbs.shapeshift, 'boolean');
    assert.strictEqual(smallAbs.citizenPuzzle, true, 'At least 1 Citizen should enable citizenPuzzle by default');
    assert.ok(serverMod.ABILITY_KEYS.includes('citizenPuzzle'), 'ABILITY_KEYS must include citizenPuzzle');
    assert.strictEqual(largeAbs.doubleStrike, true, '20p with multiple Gundas should recommend doubleStrike');
    assert.strictEqual(largeAbs.medicGodMode, true);

    const overridden = serverMod.normalizeConfig({
        broadcastMode: true,
        gundaCount: 4,
        detectiveCount: 3,
        medicCount: 3,
        abilities: { shapeshift: false, jammer: true },
        abilityOverrides: { shapeshift: true, jammer: true }
    }, 20);
    assert.strictEqual(overridden.abilities.shapeshift, false);
    assert.strictEqual(overridden.abilities.jammer, true);
}

function assertValidationAcrossPlayerCounts() {
    const validCases = [
        { count: 5, gundaCount: 1, detectiveCount: 1, medicCount: 1 },
        { count: 6, gundaCount: 2, detectiveCount: 1, medicCount: 1 },
        { count: 8, gundaCount: 2, detectiveCount: 1, medicCount: 1 },
        { count: 10, gundaCount: 2, detectiveCount: 2, medicCount: 2 },
        { count: 12, gundaCount: 3, detectiveCount: 2, medicCount: 2 },
        { count: 15, gundaCount: 3, detectiveCount: 3, medicCount: 2 },
        { count: 18, gundaCount: 4, detectiveCount: 3, medicCount: 3 },
        { count: 20, gundaCount: 4, detectiveCount: 3, medicCount: 3 },
        { count: 20, gundaCount: 5, detectiveCount: 3, medicCount: 2 },
        { count: 20, gundaCount: 6, detectiveCount: 4, medicCount: 3 }
    ];

    for (const c of validCases) {
        const lobby = Array.from({ length: c.count }, (_, i) => ({ id: `p_${i}`, name: `Player ${i}`, isBot: false }));
        const cfg = serverMod.normalizeConfig({ ...c, broadcastMode: true }, c.count);
        const res = serverMod.validateRoomStart({ config: cfg, lobby });
        assert.strictEqual(res.ok, true, `Expected ${c.count}p (${c.gundaCount}G/${c.detectiveCount}D/${c.medicCount}M) to validate, got: ${res.reason}`);
        assert.strictEqual(res.citizenCount, c.count - c.gundaCount - c.detectiveCount - c.medicCount);
    }

    // Over 20 players rejected cleanly
    const overLobby = Array.from({ length: 21 }, (_, i) => ({ id: `p_${i}`, name: `P${i}` }));
    const overRes = serverMod.validateRoomStart({
        config: serverMod.normalizeConfig({ broadcastMode: true, gundaCount: 4, detectiveCount: 3, medicCount: 3 }, 20),
        lobby: overLobby
    });
    assert.strictEqual(overRes.ok, false);
    assert.ok(overRes.reason.includes('20'), `Expected 20-player limit message, got: ${overRes.reason}`);

    // Parity Gundas >= Town rejected
    const parityLobby = Array.from({ length: 6 }, (_, i) => ({ id: `p_${i}`, name: `P${i}` }));
    const parityRes = serverMod.validateRoomStart({
        config: serverMod.normalizeConfig({ broadcastMode: true, gundaCount: 3, detectiveCount: 1, medicCount: 1 }, 6),
        lobby: parityLobby
    });
    assert.strictEqual(parityRes.ok, false);
    assert.ok(parityRes.minPlayers >= 7);

    // Broadcast insufficient seats message specifically mentions phones/browsers
    const smallLobby = Array.from({ length: 4 }, (_, i) => ({ id: `p_${i}`, name: `P${i}` }));
    const smallRes = serverMod.validateRoomStart({
        config: serverMod.normalizeConfig({ broadcastMode: true, gundaCount: 1, detectiveCount: 1, medicCount: 1 }, 4),
        lobby: smallLobby
    });
    assert.strictEqual(smallRes.ok, false);
    assert.ok(smallRes.reason.toLowerCase().includes('phone/browser'), `Expected broadcast guidance, got: ${smallRes.reason}`);
}

function assert20PlayerAssetsAndQr() {
    assert.ok(serverMod.PLAYER_AVATAR_ICONS.length >= 20, 'Need >= 20 unique avatar icons');
    assert.strictEqual(new Set(serverMod.PLAYER_AVATAR_ICONS).size, serverMod.PLAYER_AVATAR_ICONS.length, 'Avatar icons must be unique');
    assert.ok(serverMod.SHIRTS.length >= 20, 'Need >= 20 unique shirt colors');
    assert.strictEqual(new Set(serverMod.SHIRTS).size, serverMod.SHIRTS.length, 'Shirt colors must be unique');

    // Extract pure-JS QR generator from index.html and test SVG matrix output
    const html = fs.readFileSync(path.join(REPO_ROOT, 'index.html'), 'utf8');
    const fnStart = html.indexOf('const renderQRCodeSVG = (() => {');
    const fnEnd = html.indexOf('})();', fnStart);
    assert.ok(fnStart !== -1 && fnEnd > fnStart, 'Could not find renderQRCodeSVG in index.html');
    const qrSrc = html.slice(fnStart, fnEnd + 5);
    const ctx = vm.createContext({ Math, Array, Uint8Array, Int8Array, TextEncoder, String, Number });
    vm.runInContext(`${qrSrc}; this.renderQRCodeSVG = renderQRCodeSVG;`, ctx);

    for (const url of ['http://localhost:3000/?room=ABC123', 'https://gunda.example.com/?room=ZZ99XX']) {
        const svg = ctx.renderQRCodeSVG(url, 'w-28 h-28');
        assert.ok(svg.startsWith('<svg ') && svg.includes('<rect '), 'QR output must render valid SVG with modules');
        assert.ok((svg.match(/<rect /g) || []).length > 100, 'QR SVG must contain dense module matrix');
    }
}

function assertNightStoryCatalog() {
    const scenarios = ['murder', 'save', 'double_strike', 'medic_fail'];
    for (const kind of scenarios) {
        const out = storiesMod.formatNightStory(kind, {
            victim: 'Maya',
            victim2: 'Rohan',
            target: 'Aarav',
            medic: 'Dr. Zayn',
            weapon: 'Cricket Bat',
            weapon2: 'Pistol',
            category: 'Blunt Object'
        }, 0);
        assert.ok(typeof out === 'string' && out.length > 15, `Night story ${kind} empty`);
        const details = storiesMod.formatNightStoryDetails(kind, {
            victim: 'Maya',
            victim2: 'Rohan',
            target: 'Aarav',
            weapon: 'Cricket Bat',
            weapon2: 'Pistol'
        }, 0);
        assert.ok(details && typeof details === 'object', `Details missing for ${kind}`);
    }
}

function assertCitizenPuzzleLogic() {
    const cb = serverMod.createCitizenCodebreakerPuzzle();
    assert.strictEqual(cb.type, 'codebreaker');
    assert.strictEqual(typeof cb.secret, 'string');
    assert.strictEqual(cb.secret.length, 4);
    assert.strictEqual(cb.solved, false);
    const exactEval = serverMod.evaluateCodebreakerGuess(cb.secret, cb.secret);
    assert.deepStrictEqual(exactEval, { code: cb.secret, marks: ['green', 'green', 'green', 'green'] });

    const mixEval = serverMod.evaluateCodebreakerGuess('1234', '1356');
    assert.deepStrictEqual(mixEval, { code: '1356', marks: ['green', 'amber', 'gray', 'gray'] });

    const fb = serverMod.createCitizenFuseboxPuzzle();
    assert.strictEqual(fb.type, 'fusebox');
    assert.strictEqual(fb.cells.length, 9);
    assert.strictEqual(fb.solved, false, 'Initial Fusebox board must not already be solved');
    const flow0 = serverMod.checkFuseboxFlow(fb.cells);
    assert.strictEqual(flow0.solved, false);
    assert.ok(Array.isArray(flow0.litIndices));
}

function assertPwaIosManifestAndIcons() {
    const html = fs.readFileSync(path.join(REPO_ROOT, 'index.html'), 'utf8');
    assert.ok(html.includes('name="apple-mobile-web-app-capable" content="yes"'), 'Missing apple-mobile-web-app-capable');
    assert.ok(html.includes('name="apple-mobile-web-app-status-bar-style" content="black-translucent"'), 'Missing black-translucent status bar');
    assert.ok(html.includes('rel="apple-touch-icon"'), 'Missing apple-touch-icon link');
    assert.ok(html.includes('rel="manifest" href="/manifest.webmanifest"'), 'Missing manifest link');

    const manifestRaw = fs.readFileSync(path.join(REPO_ROOT, 'public', 'manifest.webmanifest'), 'utf8');
    const manifest = JSON.parse(manifestRaw);
    assert.strictEqual(manifest.display, 'standalone', 'Manifest display must be standalone');
    assert.strictEqual(manifest.start_url, '/', 'Manifest start_url must be /');

    for (const iconName of ['apple-touch-icon.png', 'icon-192.png', 'icon-512.png']) {
        const buf = fs.readFileSync(path.join(REPO_ROOT, 'public', iconName));
        assert.ok(buf.length > 1000 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4E && buf[3] === 0x47, `Invalid PNG icon: ${iconName}`);
    }
}

async function run() {
    assertConfigBounds();
    assertValidationAcrossPlayerCounts();
    assert20PlayerAssetsAndQr();
    assertNightStoryCatalog();
    assertCitizenPuzzleLogic();
    assertPwaIosManifestAndIcons();
    return { checks: 6 };
}

module.exports = { run };

if (require.main === module) {
    run().then(r => console.log('UNIT_TESTS_OK', r)).catch(err => {
        console.error(err);
        process.exit(1);
    });
}
