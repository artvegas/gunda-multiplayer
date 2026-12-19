'use strict';

const assert = require('assert');
const { createIsolatedServer, httpJson, connectWsClient } = require('./helpers');

/**
 * Verifies that a Broadcast Display snapshot never reveals secret roles, night whispers, or hidden weapons/team chats.
 */
function assertBroadcastDisplayPrivacy(tvView, scenarioLabel) {
    assert.strictEqual(tvView.isBroadcastDisplay, true, `${scenarioLabel}: expected isBroadcastDisplay=true`);
    assert.strictEqual(tvView.isHost, true, `${scenarioLabel}: expected TV to be host`);
    if (!tvView.match) return;

    assert.strictEqual(tvView.match.me, null, `${scenarioLabel}: TV must have match.me === null`);
    assert.strictEqual(tvView.match.night, null, `${scenarioLabel}: TV must have match.night === null`);

    const phase = tvView.phase;
    if (phase !== 'gameover') {
        for (const p of tvView.match.players || []) {
            if (p.alive) {
                assert.strictEqual(
                    p.role,
                    null,
                    `${scenarioLabel}: TV leaked role '${p.role}' for living player ${p.name} in phase '${phase}'`
                );
            }
        }
    }

    const chatObj = tvView.match.chat || {};
    if (phase !== 'gameover') {
        assert.deepStrictEqual(chatObj.deadMessages || [], [], `${scenarioLabel}: TV leaked deadMessages in phase '${phase}'`);
    }
    assert.deepStrictEqual(chatObj.teamMessages || [], [], `${scenarioLabel}: TV leaked teamMessages in phase '${phase}'`);
    assert.strictEqual(chatObj.teamRole || null, null, `${scenarioLabel}: TV leaked teamRole in phase '${phase}'`);
}

/**
 * Verifies role distribution and ensures no Gunda begins with a completely unshared trait or weapon.
 */
function assertMatchRosterInvariants(playerViews, cfg, scenarioLabel) {
    const selfProfiles = playerViews.map(v => ({
        me: v.match.me,
        selfRow: (v.match.players || []).find(p => p.isMe)
    }));
    const counts = { gunda: 0, detective: 0, medic: 0, citizen: 0 };
    for (const item of selfProfiles) {
        counts[item.me.role] = (counts[item.me.role] || 0) + 1;
    }
    assert.strictEqual(counts.gunda, cfg.g, `${scenarioLabel}: Gunda count mismatch`);
    assert.strictEqual(counts.detective, cfg.d, `${scenarioLabel}: Detective count mismatch`);
    assert.strictEqual(counts.medic, cfg.m, `${scenarioLabel}: Medic count mismatch`);
    assert.strictEqual(counts.citizen, cfg.count - cfg.g - cfg.d - cfg.m, `${scenarioLabel}: Citizen count mismatch`);

    const townProfiles = selfProfiles.filter(x => x.me.role !== 'gunda');
    const gundaProfiles = selfProfiles.filter(x => x.me.role === 'gunda');
    assert.ok(townProfiles.length > gundaProfiles.length, `${scenarioLabel}: Town must outnumber Gundas initially`);

    for (const g of gundaProfiles) {
        const av = g.selfRow?.avatar;
        const wKey = g.selfRow?.weapon?.key;
        assert.ok(av && av.hairLabel && av.eyeLabel && av.beardLabel && wKey, `${scenarioLabel}: Missing self traits on Gunda ${g.me.name}`);
        assert.ok(townProfiles.some(t => t.selfRow.avatar.hairLabel === av.hairLabel), `${scenarioLabel}: Gunda ${g.me.name} has unshared hair ${av.hairLabel}`);
        assert.ok(townProfiles.some(t => t.selfRow.avatar.eyeLabel === av.eyeLabel), `${scenarioLabel}: Gunda ${g.me.name} has unshared eye ${av.eyeLabel}`);
        assert.ok(townProfiles.some(t => t.selfRow.avatar.beardLabel === av.beardLabel), `${scenarioLabel}: Gunda ${g.me.name} has unshared beard ${av.beardLabel}`);
        assert.ok(townProfiles.some(t => t.selfRow.weapon?.key === wKey), `${scenarioLabel}: Gunda ${g.me.name} has unshared weapon ${wKey}`);
    }
}

/**
 * Simulates an entire Broadcast Mode match from room creation through Game Over for any configuration.
 */
async function simulateBroadcastScenario(srv, scenario, capturedSnapshots) {
    const { count, g, d, m, goal, testCardCollision, testMedicSave, testReconnect, testCapacityCap, testAbilities, captureSnapshots } = scenario;
    const label = `${count}p[${g}G/${d}D/${m}M]`;

    // 1. Create Broadcast Room
    const created = await httpJson(srv.baseUrl, '/api/rooms', {
        method: 'POST',
        body: {
            displayName: 'Living Room TV',
            config: {
                broadcastMode: true,
                botMode: false,
                humanRole: 'random',
                gundaCount: g,
                detectiveCount: d,
                medicCount: m,
                totalPlayers: count,
                disguiseVoteIntervalRounds: scenario.disguiseInterval || 1,
                weaponRevealRound: scenario.weaponRevealRound || 2,
                abilities: scenario.abilities || undefined,
                abilityOverrides: scenario.abilityOverrides || undefined
            }
        }
    });
    assert.strictEqual(created.status, 201, `${label}: failed room creation: ${created.text}`);
    const { roomCode, sessionToken: tvToken } = created.json;
    const tvClient = await connectWsClient(srv.wsBaseUrl, roomCode, tvToken, `${label}-TV`);
    const players = [];

    // Collect snapshots & verify Broadcast privacy on every state frame pushed to TV
    const recordSnapshot = (view, roleTag = 'tv') => {
        if (roleTag === 'tv') assertBroadcastDisplayPrivacy(view, label);
        if (captureSnapshots && capturedSnapshots) {
            const key = `${roleTag}:${view.phase}`;
            if (!capturedSnapshots.has(key)) {
                capturedSnapshots.set(key, JSON.parse(JSON.stringify(view)));
            }
        }
    };

    try {
        await tvClient.waitFor(v => v.phase === 'lobby', 'TV lobby state');
        assert.strictEqual(tvClient.view.lobby.length, 0, `${label}: Broadcast host must not consume a player seat`);
        assert.strictEqual(tvClient.view.config.botMode, false, `${label}: Broadcast scenario expects botMode=false`);
        recordSnapshot(tvClient.view, 'tv');

        // 2. Join all N mobile/browser players
        for (let i = 0; i < count; i++) {
            const joined = await httpJson(srv.baseUrl, `/api/rooms/${roomCode}/join`, {
                method: 'POST',
                body: { displayName: `Player${String(i + 1).padStart(2, '0')}` }
            });
            assert.strictEqual(joined.status, 200, `${label}: Player ${i + 1} join failed: ${joined.text}`);
            const client = await connectWsClient(srv.wsBaseUrl, roomCode, joined.json.sessionToken, `${label}-P${i + 1}`);
            await client.waitFor(v => v.phase === 'lobby' && v.lobby.some(mem => mem.isMe), `P${i + 1} in lobby`);
            players.push(client);
        }

        await tvClient.waitFor(v => v.lobby.length === count, `TV sees ${count} joined phones`);
        assert.strictEqual(tvClient.view.startValidation.ok, true, `${label}: Room should validate ok at ${count} players: ${tvClient.view.startValidation.reason}`);
        recordSnapshot(tvClient.view, 'tv');

        // Optional capacity cap verification on 20-player match
        if (testCapacityCap) {
            const infoRes = await httpJson(srv.baseUrl, `/api/rooms/${roomCode}`);
            assert.strictEqual(infoRes.status, 200);
            assert.strictEqual(infoRes.json.joinable, false, `${label}: full room must report joinable=false`);
            assert.strictEqual(infoRes.json.reason, 'full');
            assert.strictEqual(infoRes.json.maxPlayers, 20);

            const extraRes = await httpJson(srv.baseUrl, `/api/rooms/${roomCode}/join`, {
                method: 'POST',
                body: { displayName: 'Extra21st' }
            });
            assert.strictEqual(extraRes.status, 409, `${label}: 21st player must be rejected with 409`);
        }

        // 3. Verify only Broadcast Host can start match (non-host ignored safely)
        players[0].send({ type: 'start_match' });
        await new Promise(r => setTimeout(r, 30));
        assert.strictEqual(tvClient.view.phase, 'lobby', `${label}: Non-host cannot start match`);

        tvClient.send({ type: 'start_match' });
        await tvClient.waitFor(v => v.phase === 'role_pick', `${label}: enter role_pick`);
        recordSnapshot(tvClient.view, 'tv');

        // 4. Role Pick phase: draw cards (testing collision handling if requested)
        await Promise.all(players.map(p => p.waitFor(v => v.phase === 'role_pick' && v.match?.roleDeck?.length === count, `${p.label} roleDeck`)));
        recordSnapshot(players[0].view, 'phone_role_pick');

        if (testCardCollision && players.length >= 2) {
            players[0].send({ type: 'pick_role_card', cardIndex: 0 });
            players[1].send({ type: 'pick_role_card', cardIndex: 0 });
            await new Promise(r => setTimeout(r, 35));
        }

        // Complete all remaining picks safely without assuming who won index 0
        for (let idx = 0; idx < count; idx++) {
            const tvDeck = tvClient.view.match.roleDeck || [];
            if (tvDeck[idx]?.claimed) continue;
            const unpickedPlayer = players.find(p => !p.view?.match?.me?.role);
            if (!unpickedPlayer) break;
            unpickedPlayer.send({ type: 'pick_role_card', cardIndex: idx });
            await unpickedPlayer.waitFor(v => Boolean(v.match?.me?.role) || v.phase !== 'role_pick', `${unpickedPlayer.label} receives picked role`);
        }
        // Fallback loop in case collision player waited
        for (let idx = 0; idx < count; idx++) {
            const unpickedPlayer = players.find(p => !p.view?.match?.me?.role);
            if (!unpickedPlayer) break;
            const freeSlot = (tvClient.view.match?.roleDeck || []).find(s => !s.claimed);
            if (!freeSlot) break;
            unpickedPlayer.send({ type: 'pick_role_card', cardIndex: freeSlot.index });
            await unpickedPlayer.waitFor(v => Boolean(v.match?.me?.role) || v.phase !== 'role_pick', `${unpickedPlayer.label} fallback pick`);
        }

        // Wait auto-advance to briefing
        await tvClient.waitFor(v => v.phase === 'briefing', `${label}: auto-advance role_pick -> briefing`);
        await Promise.all(players.map(p => p.waitFor(v => v.phase === 'briefing' && v.match?.me?.role, `${p.label} briefing role`)));
        assertMatchRosterInvariants(players.map(p => p.view), scenario, label);
        recordSnapshot(tvClient.view, 'tv');

        // Capture one phone per role on snapshot scenarios
        if (captureSnapshots && capturedSnapshots) {
            for (const roleName of ['gunda', 'detective', 'medic', 'citizen']) {
                const matchP = players.find(p => p.view?.match?.me?.role === roleName);
                if (matchP) recordSnapshot(matchP.view, roleName);
            }
        }

        // All players confirm briefing -> server auto-advances without waiting 34s
        players.forEach(p => p.send({ type: 'ready_for_night' }));

        // Mid-match reconnect test if enabled
        if (testReconnect) {
            const targetIdx = players.length - 1;
            const reconTarget = players[targetIdx];
            const reconToken = reconTarget.token;
            reconTarget.close();
            await new Promise(r => setTimeout(r, 30));
            const reconnected = await connectWsClient(srv.wsBaseUrl, roomCode, reconToken, `${label}-Recon`);
            players[targetIdx] = reconnected;
            await reconnected.waitFor(v => Boolean(v.match?.me?.role), `${label}: reconnected client restored`);
        }

        // 5. Loop rounds dynamically until Game Over (max 12 rounds safety guard)
        let lastSeenPhase = '';
        let doubleVoteTested = false;
        let medicSavedRound1 = false;
        let reverseScanTested = false;
        let guardSteps = 0;

        while (tvClient.view.phase !== 'gameover' && guardSteps < 200) {
            guardSteps += 1;
            const curPhase = tvClient.view.phase;
            const curRound = tvClient.view.round;

            recordSnapshot(tvClient.view, 'tv');
            if (captureSnapshots && capturedSnapshots) {
                for (const roleName of ['gunda', 'detective', 'medic', 'citizen']) {
                    const mp = players.find(p => p.view?.match?.me?.role === roleName);
                    if (mp) recordSnapshot(mp.view, roleName);
                }
                const deadP = players.find(p => p.view?.match?.me && !p.view.match.me.alive);
                if (deadP) recordSnapshot(deadP.view, 'dead');
            }

            if (curPhase === 'item_vote') {
                // Alive Town (citizen/detective/medic) vote off a remaining covering -> auto-advance!
                const aliveTown = players.filter(p => {
                    const me = p.view?.match?.me;
                    return me && me.alive && me.role !== 'gunda';
                });
                const coverings = tvClient.view.match?.coverings || {};
                const pickKey = ['hat', 'sunglasses', 'mask'].find(k => coverings[k]) || 'hat';
                aliveTown.forEach(p => p.send({ type: 'cast_item_vote', itemKey: pickKey }));
                await tvClient.waitFor(v => v.phase !== 'item_vote', `${label} r${curRound}: leave item_vote`);
                continue;
            }

            if (curPhase === 'night_actions') {
                await Promise.all(players.map(p => p.waitFor(v => v.phase === 'night_actions' || v.phase === 'gameover', `${p.label} sees night_actions`)));
                if (tvClient.view.phase === 'gameover') break;

                if (captureSnapshots && capturedSnapshots) {
                    for (const roleName of ['gunda', 'detective', 'medic', 'citizen']) {
                        const mp = players.find(p => p.view?.phase === 'night_actions' && p.view?.match?.me?.alive && p.view.match.me.role === roleName);
                        if (mp) recordSnapshot(mp.view, roleName);
                    }
                }

                const aliveViews = players.map(p => ({ c: p, me: p.view.match.me, night: p.view.match.night, playersList: p.view.match.players || [] })).filter(x => x.me?.alive);
                const aliveGundas = aliveViews.filter(x => x.me.role === 'gunda');
                const aliveDetectives = aliveViews.filter(x => x.me.role === 'detective');
                const aliveMedics = aliveViews.filter(x => x.me.role === 'medic');

                const nonGundaTargets = aliveViews.filter(x => x.me.role !== 'gunda').map(x => x.me);
                const townPref = nonGundaTargets.filter(t => t.role === 'citizen');
                const gundaTarget1 = (townPref[0] || nonGundaTargets[0])?.id;
                const gundaTarget2 = (townPref[1] || nonGundaTargets[1] || nonGundaTargets[0])?.id;

                const isDoubleStrike = Boolean(aliveGundas[0]?.night?.isDoubleStrike);
                for (const gObj of aliveGundas) {
                    if (isDoubleStrike && gundaTarget1 && gundaTarget2 && gundaTarget1 !== gundaTarget2) {
                        gObj.c.send({ type: 'cast_night_vote', targetIds: [gundaTarget1, gundaTarget2] });
                    } else if (gundaTarget1) {
                        gObj.c.send({ type: 'cast_night_vote', targetId: gundaTarget1 });
                    }
                }

                // Detective targets (alive & not already inspected)
                if (aliveDetectives.length) {
                    const inspectedIds = new Set((aliveDetectives[0].c.view?.match?.detectiveHistory || []).map(h => h.id));
                    const detEligible = aliveViews.filter(x => x.me.role !== 'detective' && !inspectedIds.has(x.me.id)).map(x => x.me);
                    const preferredDetTarget = detEligible.find(t => t.role === 'gunda') || detEligible[0];
                    if (preferredDetTarget) {
                        aliveDetectives.forEach(dObj => dObj.c.send({ type: 'cast_night_vote', targetId: preferredDetTarget.id }));
                    }
                }

                // Medic targets: save Gunda target ONLY on testMedicSave round 1, else pick non-target so match resolves swiftly
                if (aliveMedics.length) {
                    const lastSavedId = aliveMedics[0].night?.lastSavedId || null;
                    const aliveIds = aliveViews.map(x => x.me);
                    const notLastSaved = aliveIds.filter(t => t.id !== lastSavedId);
                    const medEligible = notLastSaved.length ? notLastSaved : aliveIds;
                    let saveTarget = null;
                    if (testMedicSave && curRound === 1 && !medicSavedRound1) {
                        saveTarget = medEligible.find(t => t.id === gundaTarget1) || medEligible[0];
                        medicSavedRound1 = true;
                    } else {
                        saveTarget = medEligible.find(t => t.id !== gundaTarget1 && t.id !== gundaTarget2) || medEligible[0];
                    }
                    if (saveTarget) {
                        aliveMedics.forEach(mObj => mObj.c.send({ type: 'cast_night_vote', targetId: saveTarget.id }));
                    }
                }

                // Wait brief tick for unanimity resolution, then use optional Reverse Scan OR finish powerups cleanly
                await new Promise(r => setTimeout(r, 25));
                for (const gObj of aliveGundas) {
                    const nInfo = gObj.c.view?.match?.night;
                    const scannedSet = new Set((nInfo?.reverseScanHistory || []).map(h => h.id));
                    const canRev = nInfo && nInfo.isGundaReverseScanner && !nInfo.gundaReverseScanThisNightBy && curRound >= (nInfo.reverseScanNextRound || 2);
                    if (scenario.testReverseScan && !reverseScanTested && canRev && gObj.c.view?.phase === 'night_actions') {
                        const revTargets = nonGundaTargets.filter(t => !scannedSet.has(t.id));
                        if (revTargets.length) {
                            reverseScanTested = true;
                            gObj.c.send({ type: 'gunda_reverse_scan', targetId: revTargets[0].id });
                            await new Promise(r => setTimeout(r, 20));
                        }
                    }
                    if (gObj.c.view?.phase === 'night_actions') {
                        gObj.c.send({ type: 'gunda_powerup_done' });
                    }
                }

                await tvClient.waitFor(v => v.phase !== 'night_actions', `${label} r${curRound}: auto-advance out of night_actions`);
                continue;
            }

            if (curPhase === 'detective_inspect') {
                const aliveDets = players.filter(p => p.view?.match?.me?.alive && p.view.match.me.role === 'detective');
                aliveDets.forEach(p => p.send({ type: 'ready_reveal' }));
                await tvClient.waitFor(v => v.phase !== 'detective_inspect', `${label} r${curRound}: leave detective_inspect`);
                continue;
            }

            if (curPhase === 'morning_death_scan' || curPhase === 'morning_weapon_clue' || curPhase === 'morning_trait_clue' || curPhase === 'morning_citizen_reward') {
                const alivePlayers = players.filter(p => p.view?.match?.me?.alive);
                alivePlayers.forEach(p => p.send({ type: 'ready_reveal' }));
                await tvClient.waitFor(v => v.phase !== curPhase, `${label} r${curRound}: leave ${curPhase}`);
                continue;
            }

            if (curPhase === 'discussion') {
                await Promise.all(players.map(p => p.waitFor(v => v.phase === 'discussion' || v.phase === 'gameover', `${p.label} sees discussion`)));
                if (tvClient.view.phase === 'gameover') break;

                const aliveClients = players.filter(p => p.view?.match?.me?.alive);
                const aliveGundaIds = aliveClients.filter(p => p.view.match.me.role === 'gunda').map(p => p.view.match.me.id);
                const aliveCitizenIds = aliveClients.filter(p => p.view.match.me.role !== 'gunda').map(p => p.view.match.me.id);

                // Pick deterministic execution target based on test goal so both Town Win & Gunda Takeover finish predictably
                let voteTargetId = 'abstain';
                if (goal === 'town_win' && aliveGundaIds.length > 0) {
                    voteTargetId = aliveGundaIds[0];
                } else if (goal === 'gunda_win' && aliveCitizenIds.length > 0) {
                    voteTargetId = aliveCitizenIds[0];
                }

                let juryUsed = false;
                for (const c of aliveClients) {
                    const me = c.view.match.me;
                    if (
                        testAbilities &&
                        !doubleVoteTested &&
                        !juryUsed &&
                        me.role === 'citizen' &&
                        !me.usedDoubleVote &&
                        c.view.config?.abilities?.citizenDoubleVote &&
                        voteTargetId !== 'abstain'
                    ) {
                        doubleVoteTested = true;
                        juryUsed = true;
                        c.send({ type: 'citizen_double_vote', targetId: voteTargetId });
                    } else {
                        c.send({ type: 'lock_vote', targetId: voteTargetId });
                    }
                }

                await tvClient.waitFor(v => v.phase !== 'discussion', `${label} r${curRound}: auto-advance discussion (${aliveClients.length} votes)`);
                continue;
            }

            if (curPhase === 'vote_result') {
                // Force immediate transition or let alive phones tap ready_next_night
                const aliveClients = players.filter(p => p.view?.match?.me?.alive);
                aliveClients.forEach(c => c.send({ type: 'ready_next_night' }));
                await tvClient.waitFor(v => v.phase !== 'vote_result', `${label} r${curRound}: leave vote_result`);
                continue;
            }

            // Wait for transient animated/cinematic phases to transition naturally (scaled by test timerScale)
            lastSeenPhase = curPhase;
            await tvClient.waitFor(v => v.phase !== lastSeenPhase, `${label} r${curRound}: leave transient phase ${lastSeenPhase}`);
        }

        assert.strictEqual(tvClient.view.phase, 'gameover', `${label}: expected gameover, stopped at ${tvClient.view.phase}`);
        recordSnapshot(tvClient.view, 'tv');
        if (captureSnapshots && capturedSnapshots) {
            const gundaEnd = players.find(p => p.view?.match?.me?.role === 'gunda');
            if (gundaEnd) recordSnapshot(gundaEnd.view, 'gunda');
        }

        const expectedWinner = goal === 'town_win' ? 'town' : 'gunda';
        const actualSide = tvClient.view.match.gameover?.side;
        assert.strictEqual(
            actualSide,
            expectedWinner,
            `${label}: expected winner='${expectedWinner}', got '${actualSide}' (${tvClient.view.match.gameover?.desc})`
        );
        if (testMedicSave) {
            assert.strictEqual(medicSavedRound1, true, `${label}: Medic save path was not exercised`);
        }

        return {
            label,
            rounds: tvClient.view.round,
            winner: actualSide
        };
    } finally {
        tvClient.close();
        players.forEach(p => p.close());
    }
}

async function simulateBroadcastWithBots(srv) {
    const label = '6p[1G/1D/1M+Bots]';
    const created = await httpJson(srv.baseUrl, '/api/rooms', {
        method: 'POST',
        body: {
            displayName: 'Living Room TV',
            config: {
                broadcastMode: true,
                botMode: true,
                humanRole: 'detective',
                gundaCount: 1,
                detectiveCount: 1,
                medicCount: 1,
                totalPlayers: 6,
                disguiseVoteIntervalRounds: 1,
                weaponRevealRound: 2
            }
        }
    });
    assert.strictEqual(created.status, 201, `${label}: room creation failed: ${created.text}`);
    const { roomCode, sessionToken: tvToken } = created.json;
    const tvClient = await connectWsClient(srv.wsBaseUrl, roomCode, tvToken, `${label}-TV`);
    let humanPhone = null;

    try {
        await tvClient.waitFor(v => v.phase === 'lobby' && v.lobby.length === 6, `${label}: TV sees 6 AI bots in lobby`);
        assert.strictEqual(tvClient.view.lobby.every(m => m.isBot), true);
        assert.strictEqual(tvClient.view.config.botMode, true);
        assert.strictEqual(tvClient.view.startValidation.ok, true);

        const joined = await httpJson(srv.baseUrl, `/api/rooms/${roomCode}/join`, {
            method: 'POST',
            body: { displayName: 'SoloPhone' }
        });
        assert.strictEqual(joined.status, 200, `${label}: human phone join failed`);
        humanPhone = await connectWsClient(srv.wsBaseUrl, roomCode, joined.json.sessionToken, `${label}-Human`);
        await tvClient.waitFor(v => v.lobby.filter(m => !m.isBot).length === 1 && v.lobby.length === 6, `${label}: 1 human replaced 1 bot cleanly`);

        tvClient.send({ type: 'start_match' });
        await tvClient.waitFor(v => v.phase !== 'lobby' && v.phase !== 'intro', `${label}: leave intro`);

        let guard = 0;
        while (tvClient.view.phase !== 'gameover' && guard < 120) {
            guard += 1;
            const curPhase = tvClient.view.phase;
            assertBroadcastDisplayPrivacy(tvClient.view, label);
            if (curPhase === 'gameover') break;

            if (curPhase === 'briefing') {
                await humanPhone.waitFor(v => v.phase === 'briefing' || v.phase === 'gameover', `${label}: human sees briefing`);
                if (tvClient.view.phase === 'gameover') break;
                assert.strictEqual(humanPhone.view.match.me.role, 'detective', `${label}: sole human phone should receive selected detective role`);
                humanPhone.send({ type: 'ready_for_night' });
                await tvClient.waitFor(v => v.phase !== 'briefing', `${label}: bots + human complete briefing`);
                continue;
            }
            if (curPhase === 'item_vote') {
                await humanPhone.waitFor(v => v.phase === 'item_vote' || v.phase === 'gameover', `${label}: human sees item_vote`);
                if (tvClient.view.phase === 'gameover') break;
                if (humanPhone.view?.match?.me?.alive) {
                    const rem = ['hat', 'sunglasses', 'mask'].filter(k => humanPhone.view.match.coverings?.[k]);
                    if (rem.length) humanPhone.send({ type: 'cast_item_vote', itemKey: rem[0] });
                }
                await tvClient.waitFor(v => v.phase !== 'item_vote', `${label}: bots + human complete item_vote`);
                continue;
            }
            if (curPhase === 'night_actions') {
                await humanPhone.waitFor(v => v.phase === 'night_actions' || v.phase === 'gameover', `${label}: human sees night`);
                if (tvClient.view.phase === 'gameover') break;
                if (humanPhone.view?.match?.me?.alive && humanPhone.view?.match?.me?.role === 'detective') {
                    const targets = (humanPhone.view.match.players || []).filter(p => p.alive && !p.isMe);
                    const inspected = new Set((humanPhone.view.match.detectiveHistory || []).map(h => h.id));
                    const pick = targets.find(t => !inspected.has(t.id)) || targets[0];
                    if (pick) humanPhone.send({ type: 'cast_night_vote', targetId: pick.id });
                }
                await tvClient.waitFor(v => v.phase !== 'night_actions', `${label}: bots + human complete night_actions`);
                continue;
            }
            if (curPhase === 'detective_inspect') {
                await humanPhone.waitFor(v => v.phase === 'detective_inspect' || v.phase !== curPhase, `${label}: sync detective_inspect`);
                if (tvClient.view.phase !== curPhase) continue;
                if (humanPhone.view?.match?.me?.alive && humanPhone.view?.match?.me?.role === 'detective') {
                    humanPhone.send({ type: 'ready_reveal' });
                }
                await tvClient.waitFor(v => v.phase !== 'detective_inspect', `${label}: advance from detective_inspect`);
                continue;
            }
            if (curPhase === 'morning_death_scan' || curPhase === 'morning_weapon_clue' || curPhase === 'morning_trait_clue' || curPhase === 'morning_citizen_reward') {
                await humanPhone.waitFor(v => v.phase === curPhase || v.phase !== curPhase, `${label}: sync ${curPhase}`);
                if (tvClient.view.phase !== curPhase) continue;
                if (humanPhone.view?.match?.me?.alive) humanPhone.send({ type: 'ready_reveal' });
                await tvClient.waitFor(v => v.phase !== curPhase, `${label}: leave ${curPhase}`);
                continue;
            }
            if (curPhase === 'discussion') {
                await humanPhone.waitFor(v => v.phase === 'discussion' || v.phase === 'gameover', `${label}: human sees discussion`);
                if (tvClient.view.phase === 'gameover') break;
                if (humanPhone.view?.match?.me?.alive) {
                    const target = (humanPhone.view?.match?.players || []).find(p => p.alive && !p.isMe);
                    humanPhone.send({ type: 'lock_vote', targetId: target ? target.id : 'abstain' });
                }
                await tvClient.waitFor(v => v.phase !== 'discussion', `${label}: bots + human finish discussion`);
                continue;
            }
            if (curPhase === 'vote_result') {
                await humanPhone.waitFor(v => v.phase === 'vote_result' || v.phase === 'gameover', `${label}: human sees vote_result`);
                if (tvClient.view.phase === 'gameover') break;
                if (humanPhone.view?.match?.me?.alive) humanPhone.send({ type: 'ready_next_night' });
                await tvClient.waitFor(v => v.phase !== 'vote_result', `${label}: bots + human leave vote_result`);
                continue;
            }
            await tvClient.waitFor(v => v.phase !== curPhase, `${label}: leave transient phase ${curPhase}`);
        }

        assert.strictEqual(tvClient.view.phase, 'gameover', `${label}: expected gameover, ended at ${tvClient.view.phase}`);
        return { label, rounds: tvClient.view.round, winner: tvClient.view.match.gameover?.side };
    } finally {
        tvClient.close();
        if (humanPhone) humanPhone.close();
    }
}

async function simulateHostPickGundas(srv) {
    const label = '5p[HostPick2G/1D/1M]';
    const created = await httpJson(srv.baseUrl, '/api/rooms', {
        method: 'POST',
        body: {
            displayName: 'HostBoss',
            config: {
                broadcastMode: false,
                botMode: false,
                hostPickGundas: true,
                avatarTheme: 'desi',
                gundaCount: 2,
                detectiveCount: 1,
                medicCount: 1
            }
        }
    });
    assert.strictEqual(created.ok, true, `Host room creation failed: ${created.text}`);
    const roomCode = created.json.roomCode;
    const hostClient = await connectWsClient(srv.wsBaseUrl, roomCode, created.json.sessionToken, 'Host');
    const guests = [];
    try {
        for (let i = 1; i <= 4; i++) {
            const joined = await httpJson(srv.baseUrl, `/api/rooms/${roomCode}/join`, {
                method: 'POST',
                body: { displayName: `Friend${i}` }
            });
            assert.strictEqual(joined.status, 200, `Friend${i} join failed: ${joined.text}`);
            const gClient = await connectWsClient(srv.wsBaseUrl, roomCode, joined.json.sessionToken, `Friend${i}`);
            await gClient.waitFor(v => v.phase === 'lobby', `Friend${i} in lobby`);
            guests.push({ ...joined.json, client: gClient });
        }
        await hostClient.waitFor(v => (v.lobby || []).length === 5 && v.startValidation?.ok, 'Host sees all 5 players');
        assert.strictEqual(hostClient.view.config.hostPickGundas, true, 'Host sees hostPickGundas=true');
        assert.strictEqual(guests[0].client.view.config.hostPickGundas, false, 'Non-host must NOT see hostPickGundas=true in lobby');

        hostClient.send({ type: 'start_match' });
        await hostClient.waitFor(v => v.phase === 'host_assign' && v.hostAssign, 'Host enters private host_assign phase');
        await Promise.all(guests.map(g => g.client.waitFor(v => v.phase === 'preparing', `${g.displayName} enters preparing`)));

        for (const g of guests) {
            assert.strictEqual(g.client.view.hostAssign, undefined, 'Non-host must never receive hostAssign payload');
            assert.strictEqual(g.client.view.phase, 'preparing', 'Non-host must see preparing phase, not host_assign');
        }

        // Non-host spoof attempt must be ignored
        guests[0].client.send({ type: 'confirm_host_gundas', gundaIds: [guests[0].playerId, guests[1].playerId] });
        await new Promise(r => setTimeout(r, 40));
        assert.strictEqual(hostClient.view.phase, 'host_assign', 'Spoofed non-host confirm must not advance phase');

        // Host locks Friend2 and Friend4 as Gundas
        const pickedGundas = [guests[1].playerId, guests[3].playerId];
        hostClient.send({ type: 'confirm_host_gundas', gundaIds: pickedGundas });

        await hostClient.waitFor(v => v.phase === 'briefing' && v.match?.me?.role, 'Host advances to briefing');
        await Promise.all(guests.map(g => g.client.waitFor(v => v.phase === 'briefing' && v.match?.me?.role, `${g.displayName} briefing`)));

        const allViews = [hostClient.view, ...guests.map(g => g.client.view)];
        assertMatchRosterInvariants(allViews, { count: 5, g: 2, d: 1, m: 1 }, label);
        assert.strictEqual(guests[1].client.view.match.me.role, 'gunda', 'Friend2 must be assigned Gunda');
        assert.strictEqual(guests[3].client.view.match.me.role, 'gunda', 'Friend4 must be assigned Gunda');
        assert.notStrictEqual(hostClient.view.match.me.role, 'gunda', 'Unpicked Host must be Town');
        return { label, rounds: 1, winner: 'host_assign_verified' };
    } finally {
        hostClient.close();
        guests.forEach(g => g.client.close());
    }
}

async function simulateCitizenPuzzleAndRevive(srv) {
    const label = 'citizen-puzzle-and-revive-e2e';
    const roomRes = await httpJson(srv.baseUrl, '/api/rooms', {
        method: 'POST',
        body: {
            displayName: 'HostCit',
            config: {
                broadcastMode: false,
                botMode: false,
                totalPlayers: 6,
                gundaCount: 1,
                detectiveCount: 1,
                medicCount: 1,
                nightTimeoutSec: 30,
                discussionTimeoutSec: 60,
                abilities: { citizenPuzzle: true, shapeshift: false, jammer: false, reverseScan: false, doubleStrike: false, medicGodMode: false, citizenDoubleVote: false, factionChat: false },
                abilityOverrides: { citizenPuzzle: true, shapeshift: true, jammer: true, reverseScan: true, doubleStrike: true, medicGodMode: true, citizenDoubleVote: true, factionChat: true }
            }
        }
    });
    assert.strictEqual(roomRes.ok, true, `Room create failed: ${roomRes.text}`);
    const { roomCode, sessionToken: hostTok } = roomRes.json;
    const hostClient = await connectWsClient(srv.wsBaseUrl, roomCode, hostTok, 'HostCit');
    const guests = [];

    try {
        await hostClient.waitFor(v => v.phase === 'lobby', 'HostCit in lobby');
        for (let i = 2; i <= 6; i++) {
            const jr = await httpJson(srv.baseUrl, `/api/rooms/${roomCode}/join`, {
                method: 'POST',
                body: { displayName: `CitP${i}` }
            });
            assert.strictEqual(jr.status, 200);
            const jc = await connectWsClient(srv.wsBaseUrl, roomCode, jr.json.sessionToken, `CitP${i}`);
            await jc.waitFor(v => v.phase === 'lobby', `CitP${i} in lobby`);
            guests.push(jc);
        }
        const allClients = [hostClient, ...guests];
        await hostClient.waitFor(v => (v.lobby || []).length === 6 && v.startValidation?.ok, '6 players ready in lobby');
        hostClient.send({ type: 'start_match' });

        await Promise.all(allClients.map(c => c.waitFor(v => v.phase === 'role_pick', `${c.label} role_pick`)));
        for (let idx = 0; idx < allClients.length; idx++) {
            allClients[idx].send({ type: 'pick_role_card', cardIndex: idx });
        }
        await Promise.all(allClients.map(c => c.waitFor(v => v.phase === 'briefing' && v.match?.me?.role, `${c.label} briefing`)));
        allClients.forEach(c => c.send({ type: 'ready_for_night' }));
        await Promise.all(allClients.map(c => c.waitFor(v => v.phase === 'night_actions', `${c.label} night_actions R1`)));

        // Round 1 -> Codebreaker for Citizens, null for Gundas/Det/Medic
        const citizensR1 = allClients.filter(c => c.view.match.me.role === 'citizen');
        const gundaC = allClients.find(c => c.view.match.me.role === 'gunda');
        const detC = allClients.find(c => c.view.match.me.role === 'detective');
        const medC = allClients.find(c => c.view.match.me.role === 'medic');
        assert.strictEqual(citizensR1.length, 3, 'Expected 3 Citizens');
        assert.strictEqual(gundaC.view.match.citizenNight, null, 'Gunda must NEVER see citizenNight');
        assert.strictEqual(detC.view.match.citizenNight, null, 'Detective must NEVER see citizenNight');
        assert.strictEqual(citizensR1[0].view.match.citizenNight.puzzleType, 'codebreaker', 'Odd Round 1 must be codebreaker');

        // Inspect server secret to solve cleanly in E2E test (also test 1 wrong guess first!)
        const roomObj = srv.rooms.get(roomCode);
        const secret0 = String(roomObj.match.citizenNight.puzzles[citizensR1[0].view.match.me.id].secret);
        const wrong0 = secret0.split('').map(d => String((Number(d) % 6) + 1)).join('');
        citizensR1[0].send({ type: 'citizen_puzzle_action', action: 'guess', code: wrong0 });
        await citizensR1[0].waitFor(v => v.match.citizenNight?.myPuzzle?.guesses?.length === 1, 'Citizen 0 sees wrong guess feedback');
        assert.strictEqual(citizensR1[0].view.match.citizenNight.allSolved, false, 'Must not be allSolved after partial guess');

        // Solve all 3 Citizens' Codebreakers
        for (let i = 0; i < citizensR1.length; i++) {
            const c = citizensR1[i];
            const sec = String(roomObj.match.citizenNight.puzzles[c.view.match.me.id].secret);
            c.send({ type: 'citizen_puzzle_action', action: 'guess', code: sec });
        }
        await citizensR1[0].waitFor(v => v.match.citizenNight?.allSolved === true, 'All 3 Citizens solved unlocks Reward Vote');
        assert.strictEqual(citizensR1[0].view.match.citizenNight.canRevive, false, 'Revive must stay locked with 0 dead players');

        // Citizens vote to strip Hat disguise
        citizensR1.forEach(c => c.send({ type: 'citizen_reward_vote', choice: 'disguise:hat' }));
        await citizensR1[0].waitFor(v => v.match.citizenNight?.allVoted === true, 'All Citizens voted for disguise:hat');

        // Kill Detective N1 (Medic heals self so kill lands)
        const detId = detC.view.match.me.id;
        gundaC.send({ type: 'cast_night_vote', targetId: detId });
        detC.send({ type: 'cast_night_vote', targetId: gundaC.view.match.me.id });
        medC.send({ type: 'cast_night_vote', targetId: medC.view.match.me.id });

        // Walk through R1 morning phases until morning_citizen_reward (Hat Stripped!)
        let guard = 0;
        let sawR1CitizenReward = false;
        while (guard++ < 30 && hostClient.view.phase !== 'discussion') {
            const cur = hostClient.view.phase;
            if (cur === 'morning_citizen_reward') {
                sawR1CitizenReward = true;
                assert.strictEqual(hostClient.view.match.morningReveal?.citizenReward?.type, 'disguise');
                assert.strictEqual(hostClient.view.match.morningReveal?.citizenReward?.itemKey, 'hat');
            }
            if (['detective_inspect', 'morning_death_scan', 'morning_weapon_clue', 'morning_trait_clue', 'morning_citizen_reward'].includes(cur)) {
                const senders = cur === 'detective_inspect' ? [detC] : allClients.filter(c => c.view?.match?.me?.alive);
                senders.forEach(c => c.send({ type: 'ready_reveal' }));
            }
            await hostClient.waitFor(v => v.phase !== cur, `R1 leave ${cur}`);
        }
        assert.strictEqual(sawR1CitizenReward, true, 'Must enter morning_citizen_reward in R1');
        assert.strictEqual(hostClient.view.match.coverings.hat, false, 'Hat covering must be stripped at start of R1 Discussion');

        // Execute Medic in D1 Discussion so deadPlayers.length reaches 2 (Detective + Medic)
        const medId = medC.view.match.me.id;
        allClients.filter(c => c.view.match.me.alive).forEach(c => c.send({ type: 'lock_vote', targetId: medId }));
        await hostClient.waitFor(v => v.phase === 'vote_result', 'D1 reaches vote_result');
        allClients.filter(c => c.view.match.me.alive).forEach(c => c.send({ type: 'ready_next_night' }));
        await Promise.all(allClients.map(c => c.waitFor(v => v.phase === 'night_actions' && v.round === 2, `${c.label} reaches R2 night`)));

        // Round 2 -> Must alternate to FUSEBOX & unlock canRevive (2 dead: Det + Med)
        const citizensR2 = allClients.filter(c => c.view.match.me.alive && c.view.match.me.role === 'citizen');
        assert.strictEqual(citizensR2[0].view.match.citizenNight.puzzleType, 'fusebox', 'Even Round 2 must switch to fusebox');
        assert.strictEqual(citizensR2[0].view.match.citizenNight.canRevive, true, 'Revive must unlock with 2 dead players');
        assert.ok(citizensR2[0].view.match.citizenNight.deadPlayers.some(d => d.id === detId), 'Dead detective listed as revive target');

        // Solve each Citizen's Fusebox via real rotate clicks
        for (const c of citizensR2) {
            const puzCells = c.view.match.citizenNight.myPuzzle.cells;
            // Solve minimal path clicks by flipping through checkFuseboxFlow until lit reaches (2,2) bottom!
            // Brute force only rotations needed on a simple BFS path over actual cell types:
            const cellsCopy = puzCells.map(x => ({ ...x }));
            const order = ['N', 'E', 'S', 'W'];
            const getOpen = (type, rot) => (type === 'I' ? ['N', 'S'] : (type === 'L' ? ['N', 'E'] : ['N', 'E', 'S'])).map(d => order[(order.indexOf(d) + rot) % 4]);
            const deltas = { N: [-1, 0], S: [1, 0], E: [0, 1], W: [0, -1] };
            const opp = { N: 'S', S: 'N', E: 'W', W: 'E' };
            const used = Array(9).fill(false);
            const targetRots = cellsCopy.map(x => x.rot);
            function findSol(idx, needSide) {
                const r = Math.floor(idx / 3);
                const col = idx % 3;
                for (let rot = 0; rot < 4; rot++) {
                    const ds = getOpen(cellsCopy[idx].shape || cellsCopy[idx].type, rot);
                    if (!ds.includes(needSide)) continue;
                    targetRots[idx] = rot;
                    if (idx === 8 && ds.includes('S')) return true;
                    used[idx] = true;
                    for (const d of ds) {
                        if (d === needSide) continue;
                        const [dr, dc] = deltas[d];
                        const nr = r + dr;
                        const nc = col + dc;
                        if (nr < 0 || nr >= 3 || nc < 0 || nc >= 3) continue;
                        const nIdx = nr * 3 + nc;
                        if (used[nIdx]) continue;
                        if (findSol(nIdx, opp[d])) {
                            used[idx] = false;
                            return true;
                        }
                    }
                    used[idx] = false;
                }
                return false;
            }
            assert.strictEqual(findSol(0, 'N'), true, 'Every generated Fusebox must be solvable');
            for (let i = 0; i < 9; i++) {
                const clicks = (targetRots[i] - puzCells[i].rot + 4) % 4;
                for (let k = 0; k < clicks; k++) {
                    c.send({ type: 'citizen_puzzle_action', action: 'rotate', index: i });
                }
            }
        }
        await citizensR2[0].waitFor(v => v.match.citizenNight?.allSolved === true, 'All Citizens solved R2 Fusebox');
        citizensR2.forEach(c => c.send({ type: 'citizen_reward_vote', choice: `revive:${detId}` }));
        await citizensR2[0].waitFor(v => v.match.citizenNight?.allVoted === true, 'All Citizens voted to revive Detective');

        // Resolve R2 Night -> Gunda kills Cit0 while Citizens revive Detective!
        gundaC.send({ type: 'cast_night_vote', targetId: citizensR2[0].view.match.me.id });

        let sawR2ReviveReward = false;
        let guard2 = 0;
        while (guard2++ < 30 && hostClient.view.phase !== 'discussion') {
            const cur = hostClient.view.phase;
            if (cur === 'morning_citizen_reward') {
                sawR2ReviveReward = true;
                const rev = hostClient.view.match.morningReveal?.citizenReward;
                assert.strictEqual(rev?.type, 'revive', 'R2 reward must be revive');
                assert.strictEqual(rev?.playerId, detId, 'Detective must be revived');
                assert.ok(rev?.traitClue?.key, 'Revive must leak 1 alive Gunda trait');
            }
            if (['detective_inspect', 'morning_death_scan', 'morning_weapon_clue', 'morning_trait_clue', 'morning_citizen_reward'].includes(cur)) {
                allClients.filter(c => c.view?.match?.me?.alive).forEach(c => c.send({ type: 'ready_reveal' }));
            }
            await hostClient.waitFor(v => v.phase !== cur, `R2 leave ${cur}`);
        }
        assert.strictEqual(sawR2ReviveReward, true, 'Must enter R2 morning_citizen_reward resurrection reveal');

        const revivedDetObj = hostClient.view.match.players.find(p => p.id === detId);
        assert.strictEqual(revivedDetObj?.alive, true, 'Revived Detective must be alive in R2 Discussion');
        const leakedClue = (hostClient.view.match.clues || []).find(c => c.unlockedImmediate === true);
        assert.ok(leakedClue, 'Alive Gunda trait clue must be pushed with unlockedImmediate=true');
        const gundaTraits = (roomObj.match.players.find(p => p.role === 'gunda')?.traits || []).map(t => t.key);
        assert.ok(gundaTraits.includes(leakedClue.key), 'Leaked clue must belong to the alive Gunda');

        return { label, rounds: 2, winner: 'citizen_puzzle_revive_verified', leakedClue: leakedClue.key };
    } finally {
        hostClient.close();
        guests.forEach(g => g.close());
    }
}

async function run({ capturedSnapshots = null } = {}) {
    const srv = await createIsolatedServer({ timerScale: 0.01 });
    const scenarios = [
        { count: 5, g: 1, d: 1, m: 1, goal: 'town_win', testCardCollision: true },
        { count: 6, g: 2, d: 1, m: 1, goal: 'town_win', testMedicSave: true },
        { count: 8, g: 2, d: 1, m: 1, goal: 'gunda_win' },
        { count: 10, g: 2, d: 2, m: 2, goal: 'town_win', testAbilities: true, abilities: { shapeshift: true, doubleStrike: true, jammer: true, medicGodMode: true, citizenDoubleVote: true, reverseScan: true }, abilityOverrides: { shapeshift: true, doubleStrike: true, jammer: true, medicGodMode: true, citizenDoubleVote: true, reverseScan: true } },
        { count: 12, g: 3, d: 2, m: 2, goal: 'town_win', testReconnect: true },
        { count: 15, g: 3, d: 3, m: 2, goal: 'gunda_win' },
        { count: 18, g: 4, d: 3, m: 3, goal: 'town_win' },
        { count: 20, g: 4, d: 3, m: 3, goal: 'town_win', testCapacityCap: true, captureSnapshots: true },
        { count: 20, g: 5, d: 3, m: 2, goal: 'gunda_win', testReverseScan: true, abilities: { reverseScan: true }, abilityOverrides: { reverseScan: true } }
    ];

    const results = [];
    try {
        for (const sc of scenarios) {
            const res = await simulateBroadcastScenario(srv, sc, capturedSnapshots);
            results.push(res);
        }
        results.push(await simulateBroadcastWithBots(srv));
        results.push(await simulateHostPickGundas(srv));
        results.push(await simulateCitizenPuzzleAndRevive(srv));
    } finally {
        await srv.cleanup();
    }
    return { simulations: results.length, details: results };
}

module.exports = { run, simulateBroadcastScenario, simulateCitizenPuzzleAndRevive };

if (require.main === module) {
    run().then(r => console.log('BROADCAST_SIM_OK', JSON.stringify(r))).catch(err => {
        console.error(err);
        process.exit(1);
    });
}
