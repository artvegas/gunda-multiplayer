'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { REPO_ROOT, createIsolatedServer, httpJson, connectWsClient } = require('./helpers');

/**
 * Validates Broadcast Mode scenario launching, TV Display + Phone WebSocket connections,
 * and Auto-Complete Phones auto-advance via the debugger API + debugger.html script syntax.
 */
async function run() {
    // 1. Validate debugger.html <script> parses cleanly
    const dbgHtml = fs.readFileSync(path.join(REPO_ROOT, 'debugger.html'), 'utf8');
    const lastOpen = dbgHtml.lastIndexOf('<script>');
    const lastClose = dbgHtml.lastIndexOf('</script>');
    assert.ok(lastOpen !== -1 && lastClose > lastOpen, 'Could not locate <script> in debugger.html');
    new Function(dbgHtml.slice(lastOpen + '<script>'.length, lastClose));

    // Check required Broadcast & iPhone layout UI hooks exist in debugger.html
    for (const marker of ['sc-broadcast-mode', 'btn-complete-pending', 'broadcast_lobby_qr', 'role-broadcast', 'iphone-std', 'iphone-pro', 'iphone-max', 'btn-vp-iphone-pro']) {
        assert.ok(dbgHtml.includes(marker), `debugger.html missing '${marker}'`);
    }

    const srv = await createIsolatedServer({ timerScale: 0.01 });
    const openClients = [];
    try {
        // 2. Authenticate debugger
        const authRes = await httpJson(srv.baseUrl, '/api/debugger/auth', {
            method: 'POST',
            body: { password: process.env.DEBUGGER_PASSWORD || 'aritra2027' }
        });
        assert.strictEqual(authRes.status, 200, `Debugger auth failed: ${authRes.text}`);
        const dbgToken = authRes.json.token;
        assert.ok(dbgToken, 'Debugger token missing');

        const dbgPost = async (urlPath, bodyObj) => {
            const res = await fetch(`${srv.baseUrl}${urlPath}`, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'X-Debugger-Token': dbgToken
                },
                body: JSON.stringify(bodyObj || {})
            });
            const json = await res.json();
            return { status: res.status, ok: res.ok, json };
        };

        // 3. Launch 5-player Broadcast Lobby scenario
        const lobbyRes = await dbgPost('/api/debugger/scenario', {
            broadcastMode: true,
            totalPlayers: 5,
            startPhase: 'lobby',
            forcedRoles: ['gunda', 'detective', 'medic', 'citizen', 'citizen']
        });
        assert.strictEqual(lobbyRes.status, 201, 'Broadcast lobby scenario failed');
        assert.strictEqual(lobbyRes.json.broadcastMode, true);
        assert.ok(lobbyRes.json.broadcastDisplay?.sessionToken, 'Broadcast TV token missing');
        assert.strictEqual(lobbyRes.json.seats.length, 5);
        assert.ok(lobbyRes.json.seats.every(s => !s.isBot && s.sessionToken), 'All Broadcast seats must have phone tokens');

        const tvLobbyWs = await connectWsClient(srv.wsBaseUrl, lobbyRes.json.roomCode, lobbyRes.json.broadcastDisplay.sessionToken, 'Dbg-TV-Lobby');
        openClients.push(tvLobbyWs);
        const tvView = await tvLobbyWs.waitFor(v => v.phase === 'lobby' && v.isBroadcastDisplay, 'TV Broadcast lobby view');
        assert.strictEqual(tvView.lobby.length, 5, 'TV Broadcast lobby should see all 5 joined phones');

        // Auto-complete from lobby -> starts match into intro/role_pick
        const startLobbyRes = await dbgPost(`/api/debugger/rooms/${lobbyRes.json.roomCode}/complete-pending`, {});
        assert.strictEqual(startLobbyRes.status, 200);
        assert.notStrictEqual(startLobbyRes.json.to, 'lobby', 'Broadcast TV should leave lobby when started');

        // 4. Launch 10-player Broadcast scenario at role_pick and step through with Auto-Complete
        const partyRes = await dbgPost('/api/debugger/scenario', {
            broadcastMode: true,
            totalPlayers: 10,
            startPhase: 'role_pick',
            forcedRoles: ['gunda', 'detective', 'medic', 'citizen', 'gunda', 'detective', 'medic', 'citizen', 'citizen', 'citizen'],
            pauseTimers: false
        });
        assert.strictEqual(partyRes.status, 201, '10p Broadcast scenario failed');
        assert.strictEqual(partyRes.json.seats.length, 10);
        assert.strictEqual(partyRes.json.inspector.broadcastMode, true);

        const tvPartyWs = await connectWsClient(srv.wsBaseUrl, partyRes.json.roomCode, partyRes.json.broadcastDisplay.sessionToken, 'Dbg-TV-10P');
        openClients.push(tvPartyWs);
        const phoneWs0 = await connectWsClient(srv.wsBaseUrl, partyRes.json.roomCode, partyRes.json.seats[0].sessionToken, 'Dbg-Phone-1');
        openClients.push(phoneWs0);

        await tvPartyWs.waitFor(v => v.phase === 'role_pick' && v.isBroadcastDisplay && v.match?.me === null, 'TV 10p role_pick');
        await phoneWs0.waitFor(v => v.phase === 'role_pick' && v.match?.roleDeck?.length === 10, 'Phone 1 sees 10-card roleDeck');

        // Phone 1 claims card 0 manually; Auto-Complete fills remaining 9 phones -> enters briefing
        phoneWs0.send({ type: 'pick_role_card', cardIndex: 0 });
        await phoneWs0.waitFor(v => Boolean(v.match?.me?.role), 'Phone 1 claims card 0');

        const compPick = await dbgPost(`/api/debugger/rooms/${partyRes.json.roomCode}/complete-pending`, {});
        assert.strictEqual(compPick.status, 200);
        assert.strictEqual(compPick.json.actedCount, 9, 'Auto-complete should only finish the 9 unpicked phones');
        await tvPartyWs.waitFor(v => v.phase === 'briefing', 'Auto-complete role_pick transitions TV to briefing');

        // Auto-complete briefing -> night_actions (via coverup/nightfall with timerScale=0.01)
        const compBrief = await dbgPost(`/api/debugger/rooms/${partyRes.json.roomCode}/complete-pending`, {});
        assert.strictEqual(compBrief.status, 200);
        await tvPartyWs.waitFor(v => v.phase === 'night_actions', 'TV reaches night_actions after briefing complete-pending');
        assert.strictEqual(tvPartyWs.view.match.me, null, 'TV keeps match.me === null in night_actions');

        // Auto-complete night_actions -> advances out of night_actions toward discussion
        const compNight = await dbgPost(`/api/debugger/rooms/${partyRes.json.roomCode}/complete-pending`, {});
        assert.strictEqual(compNight.status, 200);
        await tvPartyWs.waitFor(v => v.phase === 'discussion', 'TV advances through morning stages into discussion');
    } finally {
        openClients.forEach(c => c.close());
        await srv.cleanup();
    }

    return { checks: 4 };
}

module.exports = { run };

if (require.main === module) {
    run().then(r => console.log('DEBUGGER_BROADCAST_TESTS_OK', r)).catch(err => {
        console.error(err);
        process.exit(1);
    });
}
