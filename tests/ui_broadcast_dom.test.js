'use strict';

const assert = require('assert');
const { createIndexDomHarness } = require('./helpers');

/**
 * Validates Broadcast Mode UI/DOM rendering across Setup (up to 20 players), TV Broadcast View,
 * and Phone Player Views (Gunda, Detective, Medic, Citizen, Dead Spectator) using index.html's actual JS.
 */
async function run(capturedSnapshots) {
    assert.ok(capturedSnapshots && capturedSnapshots.size > 0, 'Expected live snapshots from broadcast_sim');

    // 1. Validate Setup Screen UI controls scaling cleanly up to 20 players / 6 special roles
    const setupHarness = createIndexDomHarness({ urlSearch: '' });
    try {
        const bChk = setupHarness.$('input-broadcast-mode');
        const botChk = setupHarness.$('input-bot-mode');
        const gEl = setupHarness.$('input-gunda-count');
        const dEl = setupHarness.$('input-detective-count');
        const mEl = setupHarness.$('input-medic-count');
        const tEl = setupHarness.$('input-total-players');

        assert.ok(bChk && gEl && dEl && mEl && tEl, 'Setup DOM controls missing');
        assert.strictEqual(tEl.max, '20', 'input-total-players max attribute must be 20');
        assert.strictEqual(gEl.max, '6', 'input-gunda-count max attribute must be 6');
        assert.strictEqual(dEl.max, '6', 'input-detective-count max attribute must be 6');
        assert.strictEqual(mEl.max, '6', 'input-medic-count max attribute must be 6');

        // Step Gunda count -> 5, Detective -> 3, Medic -> 3 with Broadcast ON
        bChk.checked = true;
        bChk.dispatchEvent({ type: 'change' });
        assert.strictEqual(botChk.checked, false, 'Broadcast mode must uncheck bot mode in UI');

        gEl.value = '5';
        gEl.dispatchEvent({ type: 'change' });
        dEl.value = '3';
        dEl.dispatchEvent({ type: 'change' });
        mEl.value = '3';
        mEl.dispatchEvent({ type: 'change' });

        const summary = setupHarness.$('setup-squad-summary').textContent;
        assert.ok(summary.includes('20'), `Broadcast setup summary must show max 20 players, got: ${summary}`);
        assert.ok(setupHarness.$('btn-create-room-label').textContent.includes('Broadcast Lobby & QR Code'));

        // Turn off Broadcast, turn ON Bots, verify Total Table Size accepts 20
        bChk.checked = false;
        bChk.dispatchEvent({ type: 'change' });
        botChk.checked = true;
        botChk.dispatchEvent({ type: 'change' });
        tEl.value = '20';
        tEl.dispatchEvent({ type: 'change' });
        assert.strictEqual(tEl.value, '20', 'Setup total table size must retain 20 when bots enabled');
    } finally {
        setupHarness.destroy();
    }

    // 2. Render captured Phone Role-Pick snapshot (verifies 20 interactive cards render in #role-pick-grid)
    const phonePickSnap = capturedSnapshots.get('phone_role_pick:role_pick');
    if (phonePickSnap) {
        const pickHarness = createIndexDomHarness({ urlSearch: '?simEmbed=1&simMute=1' });
        try {
            pickHarness.applyStateView(phonePickSnap);
            const visualHtml = pickHarness.$('briefing-deal-visual').innerHTML;
            assert.ok(visualHtml.includes('id="role-pick-grid"'), 'Phone role_pick must render #role-pick-grid');
            const cardCount = (visualHtml.match(/Card #|Pick #/g) || []).length;
            assert.strictEqual(cardCount, 20, `Phone role pick grid must render 20 cards, saw ${cardCount}`);
        } finally {
            pickHarness.destroy();
        }
    }

    // 3. Render every captured TV Display snapshot from 20-player Broadcast game
    const tvHarness = createIndexDomHarness({ urlSearch: '?simEmbed=1&simMute=1' });
    let tvRenderedPhases = 0;
    try {
        for (const [key, view] of capturedSnapshots.entries()) {
            if (!key.startsWith('tv:')) continue;
            const phase = view.phase;
            tvHarness.applyStateView(view);
            tvRenderedPhases += 1;

            if (phase === 'lobby') {
                assert.strictEqual(tvHarness.$('lobby-broadcast-hero').classList.contains('hidden'), false, 'TV lobby hero must be visible');
                assert.strictEqual(tvHarness.$('lobby-broadcast-phone-banner').classList.contains('hidden'), true, 'TV must hide phone banner');
                const qrHtml = tvHarness.$('lobby-broadcast-qr').innerHTML;
                assert.ok(qrHtml.includes('<svg') && qrHtml.includes('<rect'), 'TV lobby must render SVG QR code');
                if ((view.lobby || []).length === 20) {
                    const countTxt = tvHarness.$('lobby-players-count').textContent;
                    assert.ok(countTxt.includes('20 / 20'), `Expected 20 / 20 Joined, got '${countTxt}'`);
                    const rowMatches = tvHarness.$('lobby-players-list').innerHTML.match(/Connected/g) || [];
                    assert.strictEqual(rowMatches.length, 20, 'Lobby DOM must render all 20 player rows');
                }
            } else if (phase === 'role_pick') {
                const visualHtml = tvHarness.$('briefing-deal-visual').innerHTML;
                const playerChipCount = (visualHtml.match(/Player\d+/g) || []).length;
                assert.strictEqual(playerChipCount, 20, `TV role_pick must show 20 player chips, saw ${playerChipCount}`);
                assert.ok(!visualHtml.includes('data-pick-role-card'), 'TV must not show interactive pickable card buttons');
            } else if (phase === 'briefing') {
                const visualHtml = tvHarness.$('briefing-deal-visual').innerHTML;
                assert.ok(visualHtml.length > 50, 'TV briefing status panel must render');
                assert.strictEqual(tvHarness.$('briefing-reveal-stage').classList.contains('hidden'), true, 'TV must keep personal role card hidden');
            } else if (phase === 'item_vote') {
                assert.strictEqual(tvHarness.$('btn-submit-item-vote').classList.contains('hidden'), true, 'TV must hide item vote submit button');
            } else if (phase === 'night_actions') {
                assert.strictEqual(tvHarness.$('night-waiting-panel').classList.contains('hidden'), false, 'TV must show night waiting screen');
                assert.strictEqual(tvHarness.$('night-active-view').classList.contains('hidden'), true, 'TV must hide private night target selector');
                assert.strictEqual(tvHarness.$('ingame-chat-drawer').classList.contains('hidden'), true, 'TV must hide chat drawer during night actions');
            } else if (phase === 'discussion') {
                assert.strictEqual(tvHarness.$('btn-lock-vote').classList.contains('hidden'), true, 'TV must hide lock vote button');
                assert.strictEqual(tvHarness.$('ingame-chat-tabs').classList.contains('hidden'), true, 'TV must never show private faction chat tabs');
            } else if (phase === 'vote_result') {
                const tallyHtml = tvHarness.$('vote-tally-box').innerHTML;
                assert.ok(tallyHtml.length > 0, 'Vote result tally must render');
            } else if (phase === 'gameover') {
                const rosterHtml = tvHarness.$('gameover-roles-list').innerHTML;
                const revealCount = (rosterHtml.match(/Gunda|Detective|Medic|Citizen/g) || []).length;
                assert.ok(revealCount >= 20, `Gameover roster must display all 20 players with roles, got ${revealCount}`);
            }
        }
        assert.ok(tvRenderedPhases >= 6, `Expected >= 6 TV phases rendered, got ${tvRenderedPhases}`);
    } finally {
        tvHarness.destroy();
    }

    // 4. Render phone views (Gunda, Detective, Medic, Citizen, Dead Spectator) in 20p Broadcast match
    let phoneRenderedChecks = 0;
    for (const [key, view] of capturedSnapshots.entries()) {
        if (key.startsWith('tv:') || key.startsWith('phone_role_pick:')) continue;
        const phoneHarness = createIndexDomHarness({ urlSearch: '?simEmbed=1&simMute=1' });
        try {
            phoneHarness.applyStateView(view);
            phoneRenderedChecks += 1;

            const me = view.match?.me;
            if (me) {
                const badgeText = phoneHarness.$('hud-role-label')?.textContent || '';
                assert.ok(badgeText.length > 0, `${key}: HUD role label missing`);
            }
            if (view.phase === 'briefing' && me) {
                assert.strictEqual(phoneHarness.$('briefing-reveal-stage').classList.contains('hidden'), false, `${key}: Phone must see secret role briefing`);
            }
            if (view.phase === 'night_actions' && me && me.alive && ['gunda', 'detective', 'medic'].includes(me.role)) {
                if (me.role === 'gunda' && view.match?.night?.isUnanimous) {
                    const swapVis = !phoneHarness.$('gunda-swap-panel')?.classList.contains('hidden');
                    const waitVis = !phoneHarness.$('night-waiting-panel')?.classList.contains('hidden');
                    assert.ok(swapVis || waitVis, `${key}: Locked gunda must see powerup or waiting panel`);
                } else {
                    const rosterHtml = phoneHarness.$('night-target-grid')?.innerHTML || '';
                    assert.ok(rosterHtml.length > 20, `${key}: Phone night targets grid must render for ${me.role}`);
                }
            }
            if (view.phase === 'discussion' && me && me.alive) {
                assert.strictEqual(phoneHarness.$('btn-lock-vote').classList.contains('hidden'), false, `${key}: Phone must see Lock Vote button`);
            }
        } finally {
            phoneHarness.destroy();
        }
    }
    assert.ok(phoneRenderedChecks >= 5, `Expected >= 5 phone role UI snapshots checked, got ${phoneRenderedChecks}`);

    // 5. Regression check: clicking "Ready & Put On Disguise" marks player ready in BOTH Phone CTA and TV status panel
    const tvBriefSnap = capturedSnapshots.get('tv:briefing');
    const phoneBriefSnap = capturedSnapshots.get('gunda:briefing') || capturedSnapshots.get('citizen:briefing') || capturedSnapshots.get('detective:briefing');
    assert.ok(tvBriefSnap && phoneBriefSnap, 'Expected briefing snapshots for ready regression test');

    const readyMeId = phoneBriefSnap.match.me.id;
    const readyTvCopy = JSON.parse(JSON.stringify(tvBriefSnap));
    readyTvCopy.match.readyPlayerIds = [readyMeId];
    const readyPhoneCopy = JSON.parse(JSON.stringify(phoneBriefSnap));
    readyPhoneCopy.match.readyPlayerIds = [readyMeId];

    const regTvHarness = createIndexDomHarness({ urlSearch: '?simEmbed=1&simMute=1' });
    const regPhoneHarness = createIndexDomHarness({ urlSearch: '?simEmbed=1&simMute=1' });
    try {
        regTvHarness.applyStateView(readyTvCopy);
        const tvVisual = regTvHarness.$('briefing-deal-visual').innerHTML;
        assert.ok(tvVisual.includes('✓'), 'TV briefing status must show checkmark once a player marks Ready');
        assert.ok(tvVisual.includes('⏳'), 'TV briefing status must still show pending icon for unready players');

        // Also test unready first -> then ready transition on Phone
        const unreadyPhone = JSON.parse(JSON.stringify(phoneBriefSnap));
        unreadyPhone.match.readyPlayerIds = [];
        regPhoneHarness.applyStateView(unreadyPhone);
        assert.strictEqual(regPhoneHarness.$('btn-begin-night').disabled, false, 'Unready phone must keep Ready & Put On Disguise enabled');

        regPhoneHarness.applyStateView(readyPhoneCopy);
        assert.strictEqual(regPhoneHarness.$('btn-begin-night').disabled, true, 'Ready phone must disable Ready & Put On Disguise button');
        assert.ok(
            regPhoneHarness.$('btn-begin-night').textContent.includes('✓ Ready (1/'),
            `Ready phone button must display Ready count, got: ${regPhoneHarness.$('btn-begin-night').textContent}`
        );
    } finally {
        regTvHarness.destroy();
        regPhoneHarness.destroy();
    }

    // 6. Verify highlighted Shapeshift card ("1 Use Left") expands characteristic editor on click
    assertGundaShapeshiftExpandableCard(capturedSnapshots.get('gunda:night_actions'));

    // 7. Verify Host-Only secret Gunda picker privacy & reversible Desi/Classic avatar rendering
    assertHostPickAndReversibleAvatars(capturedSnapshots.get('gunda:discussion'));

    return { tvRenderedPhases, phoneRenderedChecks, readyRegressionChecked: true, shapeshiftToggleChecked: true, hostPickAndDesiAvatarsChecked: true };
}

function assertHostPickAndReversibleAvatars(discSnap) {
    const seats = [
        { id: 'p1', name: 'HostAarav', avatarEmoji: '🐼', isHost: true, isBot: false, isConnected: true, isMe: true },
        { id: 'p2', name: 'Maya', avatarEmoji: '🦊', isHost: false, isBot: false, isConnected: true, isMe: false },
        { id: 'p3', name: 'Rohan', avatarEmoji: '🦁', isHost: false, isBot: false, isConnected: true, isMe: false },
        { id: 'p4', name: 'Zayn', avatarEmoji: '🐯', isHost: false, isBot: true, isConnected: true, isMe: false },
        { id: 'p5', name: 'Nadia', avatarEmoji: '🐸', isHost: false, isBot: true, isConnected: true, isMe: false }
    ];

    const hostDom = createIndexDomHarness({ urlSearch: '?simEmbed=1&simMute=1' });
    const guestDom = createIndexDomHarness({ urlSearch: '?simEmbed=1&simMute=1' });
    try {
        hostDom.applyStateView({
            roomCode: 'HOST12',
            isHost: true,
            isBroadcastDisplay: false,
            status: 'active',
            phase: 'host_assign',
            round: 1,
            serverNow: Date.now(),
            config: { gundaCount: 2, detectiveCount: 1, medicCount: 1, hostPickGundas: true, avatarTheme: 'desi' },
            lobby: seats,
            hostAssign: { gundaCount: 2, detectiveCount: 1, medicCount: 1, seats },
            match: null
        });
        assert.strictEqual(hostDom.$('screen-host-assign').classList.contains('hidden'), false, 'Host must see screen-host-assign');
        assert.strictEqual(hostDom.$('screen-preparing').classList.contains('hidden'), true);
        assert.strictEqual(hostDom.$('btn-host-assign-confirm').disabled, true, 'Confirm stays disabled before picking 2 Gundas');

        const cardButtons = hostDom.$('host-assign-grid').querySelectorAll('[data-host-gunda-id]');
        assert.strictEqual(cardButtons.length, 5, 'Host assign grid must render all 5 lobby seats');
        const clickHostCard = (cardEl) => {
            hostDom.$('host-assign-grid').dispatchEvent({
                type: 'click',
                target: { closest: (sel) => (sel === '[data-host-gunda-id]' ? cardEl : null) }
            });
        };
        clickHostCard(cardButtons[1]);
        assert.strictEqual(hostDom.$('btn-host-assign-confirm').disabled, true, 'Still disabled at 1/2 picked');
        clickHostCard(hostDom.$('host-assign-grid').querySelectorAll('[data-host-gunda-id]')[3]);
        assert.strictEqual(hostDom.$('btn-host-assign-confirm').disabled, false, 'Enabled once exact 2/2 picked');
        assert.ok(hostDom.$('host-assign-grid').innerHTML.includes('#991b1b'), 'Desi avatar mode should render Kurta/Pagdi styling');

        guestDom.applyStateView({
            roomCode: 'HOST12',
            isHost: false,
            isBroadcastDisplay: false,
            status: 'active',
            phase: 'preparing',
            round: 1,
            serverNow: Date.now(),
            config: { gundaCount: 2, detectiveCount: 1, medicCount: 1, hostPickGundas: false, avatarTheme: 'desi' },
            lobby: seats,
            match: null
        });
        assert.strictEqual(guestDom.$('screen-host-assign').classList.contains('hidden'), true, 'Guest must NEVER see screen-host-assign');
        assert.strictEqual(guestDom.$('screen-preparing').classList.contains('hidden'), false, 'Guest must see calm preparing wait screen');

        if (discSnap) {
            const desiView = JSON.parse(JSON.stringify(discSnap));
            desiView.config = { ...(desiView.config || {}), avatarTheme: 'desi' };
            hostDom.applyStateView(desiView);
            assert.ok(hostDom.$('roster-grid').innerHTML.includes('#e7b185'), 'Desi mode must render warm Desi skin tone');

            const classicView = JSON.parse(JSON.stringify(discSnap));
            classicView.config = { ...(classicView.config || {}), avatarTheme: 'classic' };
            hostDom.applyStateView(classicView);
            assert.ok(hostDom.$('roster-grid').innerHTML.includes('#fde6d2'), 'Reverting avatarTheme=classic must restore classic skin & assets');
        }
    } finally {
        hostDom.destroy();
        guestDom.destroy();
    }
}

function assertGundaShapeshiftExpandableCard(gundaNightSnap) {
    assert.ok(gundaNightSnap, 'Expected gunda:night_actions snapshot');
    const lockedGunda = JSON.parse(JSON.stringify(gundaNightSnap));
    const meId = lockedGunda.match.me.id;
    const victimId = (lockedGunda.match.players || []).find(p => p.alive && p.role !== 'gunda')?.id;
    assert.ok(victimId, 'Expected non-gunda victim for Shapeshift lab check');

    lockedGunda.match.night.isUnanimous = true;
    lockedGunda.match.night.unanimousTargetId = victimId;
    lockedGunda.match.night.isGundaAbilityHolder = true;
    lockedGunda.match.night.gundaAbilityHolderId = meId;
    lockedGunda.match.night.usedTraitSwap = false;
    lockedGunda.match.night.usedWeaponSwap = false;
    lockedGunda.match.night.swapDecided = false;

    const h = createIndexDomHarness({ urlSearch: '?simEmbed=1&simMute=1' });
    try {
        h.applyStateView(lockedGunda);
        assert.strictEqual(h.$('gunda-swap-panel').classList.contains('hidden'), false, 'Gunda Tactical Lab must open after kill lock');
        assert.strictEqual(h.$('gunda-shapeshift-card').classList.contains('hidden'), false, 'Shapeshift card must be visible');
        assert.ok(h.$('gunda-shapeshift-card').className.includes('border-rose-400'), 'Shapeshift card must be highlighted');
        assert.strictEqual(h.$('gunda-shapeshift-status-pill').textContent, '1 Use Left', 'Shapeshift pill must display 1 Use Left');
        assert.strictEqual(h.$('gunda-shapeshift-workspace').classList.contains('hidden'), true, 'Characteristics editor must stay hidden before clicking Shapeshift card');

        h.$('btn-gunda-open-shapeshift').click();
        assert.strictEqual(h.$('gunda-shapeshift-workspace').classList.contains('hidden'), false, 'Clicking Shapeshift must reveal characteristics editor');
        assert.ok((h.$('gunda-trait-options').innerHTML || '').length > 20, 'Shapeshift trait options must render after expanding');
    } finally {
        h.destroy();
    }
}

module.exports = { run };

if (require.main === module) {
    const sim = require('./broadcast_sim.test');
    const snaps = new Map();
    sim.run({ capturedSnapshots: snaps })
        .then(() => run(snaps))
        .then(r => console.log('UI_DOM_TESTS_OK', r))
        .catch(err => {
            console.error(err);
            process.exit(1);
        });
}
