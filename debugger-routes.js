'use strict';

module.exports = function registerDebuggerRoutes(ctx) {
    const {
        app,
        path,
        crypto,
        rooms,
        roomSockets,
        db,
        constants,
        helpers,
        stories
    } = ctx;

    const EXPECTED_PASSWORD = String(process.env.DEBUGGER_PASSWORD || 'aritra2027');
    const TOKEN_SECRET = crypto
        .createHash('sha256')
        .update(`${EXPECTED_PASSWORD}|gunda_debugger_token_secret_v1`)
        .digest();
    const TOKEN_TTL_MS = 24 * 60 * 60 * 1000;

    function parseCookies(cookieHeader) {
        const out = {};
        if (!cookieHeader || typeof cookieHeader !== 'string') return out;
        cookieHeader.split(';').forEach(part => {
            const idx = part.indexOf('=');
            if (idx === -1) return;
            const key = part.slice(0, idx).trim();
            const val = decodeURIComponent(part.slice(idx + 1).trim());
            out[key] = val;
        });
        return out;
    }

    function constantTimeMatch(candidate, expected) {
        const h1 = crypto.createHash('sha256').update(String(candidate || '')).digest();
        const h2 = crypto.createHash('sha256').update(String(expected || '')).digest();
        return crypto.timingSafeEqual(h1, h2);
    }

    function issueDebuggerToken() {
        const payload = {
            iat: Date.now(),
            exp: Date.now() + TOKEN_TTL_MS,
            nonce: crypto.randomBytes(8).toString('hex')
        };
        const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
        const sig = crypto.createHmac('sha256', TOKEN_SECRET).update(encoded).digest('base64url');
        return `${encoded}.${sig}`;
    }

    function verifyDebuggerToken(token) {
        if (!token || typeof token !== 'string') return false;
        const dot = token.indexOf('.');
        if (dot <= 0) return false;
        const encoded = token.slice(0, dot);
        const sig = token.slice(dot + 1);
        const expectedSig = crypto.createHmac('sha256', TOKEN_SECRET).update(encoded).digest('base64url');
        const b1 = Buffer.from(sig, 'utf8');
        const b2 = Buffer.from(expectedSig, 'utf8');
        if (b1.length !== b2.length || !crypto.timingSafeEqual(b1, b2)) return false;
        try {
            const parsed = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8'));
            return Boolean(parsed && parsed.exp && Date.now() < Number(parsed.exp));
        } catch (_) {
            return false;
        }
    }

    function extractDebuggerToken(req) {
        const hdr = req.headers['x-debugger-token'];
        if (typeof hdr === 'string' && hdr.trim()) return hdr.trim();
        const cookies = parseCookies(req.headers.cookie);
        if (cookies.gunda_dbg) return cookies.gunda_dbg;
        return '';
    }

    function setDebuggerCookie(res, token, clear = false) {
        const maxAge = clear ? 0 : Math.floor(TOKEN_TTL_MS / 1000);
        const val = clear ? '' : encodeURIComponent(token);
        res.setHeader(
            'Set-Cookie',
            `gunda_dbg=${val}; Path=/; Max-Age=${maxAge}; SameSite=Lax; HttpOnly`
        );
    }

    function requireDebuggerAuth(req, res, next) {
        const tok = extractDebuggerToken(req);
        if (!verifyDebuggerToken(tok)) {
            return res.status(401).json({ error: 'Debugger authentication required.' });
        }
        next();
    }

    function isPlayerSocketOnline(roomCode, playerId) {
        const byPlayer = roomSockets.get(roomCode);
        const set = byPlayer?.get(playerId);
        if (!set) return false;
        for (const ws of set) {
            if (ws.readyState === 1) return true;
        }
        return false;
    }

    function buildInspectorSnapshot(room) {
        if (!room) return null;
        const m = room.match;
        const broadcastMode = Boolean(room.config?.broadcastMode);
        return {
            roomCode: room.roomCode,
            status: room.status,
            phase: room.phase,
            round: room.round,
            paused: Boolean(room._simPaused),
            phaseEndsAt: room.phaseEndsAt,
            broadcastMode,
            broadcastHostId: broadcastMode ? room.hostPlayerId : null,
            broadcastHostConnected: broadcastMode ? isPlayerSocketOnline(room.roomCode, room.hostPlayerId) : false,
            config: room.config,
            lobby: (room.lobby || []).map(l => ({
                id: l.id,
                name: l.name,
                isBot: Boolean(l.isBot),
                avatarEmoji: l.avatarEmoji
            })),
            match: m ? {
                players: (m.players || []).map(p => ({
                    id: p.id,
                    name: p.name,
                    role: p.role,
                    alive: p.alive,
                    isBot: Boolean(p.isBot),
                    avatarEmoji: p.avatarEmoji,
                    revealedRolePublic: Boolean(p.revealedRolePublic),
                    weapon: p.weapon,
                    traits: p.traits,
                    usedTraitSwap: Boolean(p.usedTraitSwap),
                    usedWeaponSwap: Boolean(p.usedWeaponSwap),
                    usedDoubleVote: Boolean(p.usedDoubleVote),
                    connected: isPlayerSocketOnline(room.roomCode, p.id)
                })),
                coverings: m.coverings,
                itemVoteCountdown: m.itemVoteCountdown,
                itemVoteDoneRound: m.itemVoteDoneRound,
                gundaAbilityHolderId: m.gundaAbilityHolderId,
                gundaReverseScannerId: m.gundaReverseScannerId,
                usedJammer: Boolean(m.usedJammer),
                jammedRound: m.jammedRound || 0,
                detectiveJammedRounds: m.detectiveJammedRounds || [],
                reverseScanNextRound: m.reverseScanNextRound || 2,
                gundaReverseScanThisNightBy: m.gundaReverseScanThisNightBy || null,
                reverseScanHistory: m.reverseScanHistory || [],
                medicSaveCount: m.medicSaveCount || 0,
                lastSavedId: m.lastSavedId || null,
                godModeActivated: Boolean(m.godModeActivated),
                godModeRound: m.godModeRound || 0,
                godModeExposedGundaId: m.godModeExposedGundaId || null,
                doubleVoteUsedRound: m.doubleVoteUsedRound || 0,
                roundDoubleVote: m.roundDoubleVote || null,
                nightVotes: m.nightVotes,
                nightResolvedTargets: m.nightResolvedTargets,
                itemVotes: m.itemVotes,
                lockedVotes: m.lockedVotes,
                clues: m.clues || [],
                detectiveHistory: m.detectiveHistory || [],
                lastMorningEvents: m.lastMorningEvents || null,
                lastVoteResult: m.lastVoteResult || null,
                chatCounts: {
                    alive: (m.aliveChat || []).length,
                    dead: (m.deadChat || []).length,
                    gunda: (m.factionChat?.gunda || []).length,
                    detective: (m.factionChat?.detective || []).length,
                    medic: (m.factionChat?.medic || []).length
                },
                gameover: m.gameover || null
            } : null
        };
    }

    function advanceRoomOneStep(room) {
        if (!room) return { ok: false, error: 'Room not found' };
        helpers.clearRoomTimer(room.roomCode);
        const phase = room.phase;

        if (phase === 'lobby') {
            const started = helpers.startMatchInRoom(room);
            if (started?.error) return { ok: false, error: started.error };
            return { ok: true, from: phase, to: room.phase };
        }
        if (room._simPendingHandler) {
            const fn = room._simPendingHandler;
            room._simPendingHandler = null;
            fn(room);
            return { ok: true, from: phase, to: room.phase };
        }
        if (phase === 'intro') {
            if (room.match?.roleDeckEnabled) helpers.enterRolePickPhase(room);
            else helpers.enterBriefingPhase(room);
        } else if (phase === 'role_pick') {
            helpers.finalizeRolePickToBriefing(room);
        } else if (phase === 'briefing') {
            helpers.enterCoverUpPhase(room);
        } else if (phase === 'coverup') {
            helpers.enterNightfallPhase(room);
        } else if (phase === 'nightfall') {
            const m = room.match;
            const needItemVote = m && m.itemVoteCountdown <= 0 &&
                helpers.getRemainingCoverings(m.coverings).length > 0 &&
                m.itemVoteDoneRound !== room.round;
            if (needItemVote) helpers.enterItemVotePhase(room);
            else helpers.enterNightActionsPhase(room);
        } else if (phase === 'item_vote') {
            helpers.resolveItemVote(room);
        } else if (phase === 'item_strip_reveal') {
            helpers.enterNightActionsPhase(room);
        } else if (phase === 'night_actions') {
            helpers.resolveNightActionsOnTimeout(room);
        } else if (phase === 'detective_inspect') {
            helpers.advanceFromDetectiveInspect(room);
        } else if (phase === 'dawn_sunrise' || phase === 'morning_eliminated' || phase === 'morning_saved') {
            helpers.completeMorningOutcome(room);
        } else if (phase === 'morning_death_scan') {
            helpers.completePostDeathScan(room);
        } else if (phase === 'morning_weapon_clue') {
            helpers.advanceFromWeaponClue(room);
        } else if (phase === 'morning_trait_clue') {
            helpers.enterDiscussionPhase(room);
        } else if (phase === 'discussion') {
            helpers.resolveDiscussionVotes(room);
        } else if (['ballot_count', 'exec_impact', 'gunda_killed', 'innocent_executed', 'item_accel'].includes(phase)) {
            helpers.enterVoteResultPhase(room);
        } else if (phase === 'vote_result') {
            helpers.enterNightfallPhase(room);
        } else {
            return { ok: false, error: `Cannot advance from phase "${phase}"` };
        }
        return { ok: true, from: phase, to: room.phase };
    }

    function applyForcedMatchRoles(room, forcedRoles) {
        const m = room.match;
        if (!m || !Array.isArray(forcedRoles) || !forcedRoles.length) return;
        const valid = new Set(['gunda', 'detective', 'medic', 'citizen']);
        m.roleDeckEnabled = false;
        m.roleDeck = [];
        m.players.forEach((p, idx) => {
            const desired = forcedRoles[idx];
            if (valid.has(desired)) p.role = desired;
            else if (!p.role) p.role = 'citizen';
            p.pickedCardIndex = null;
        });

        // Sync role counts in room.config so UI badges stay accurate
        room.config.gundaCount = m.players.filter(p => p.role === 'gunda').length;
        room.config.detectiveCount = m.players.filter(p => p.role === 'detective').length;
        room.config.medicCount = m.players.filter(p => p.role === 'medic').length;

        helpers.rebalanceTownCoverForMatch(m);
        helpers.assignFactionSpecialists(m);

        // Prefer first human Gunda as specialist so user panes hold Jammer/Shapeshift/Reverse Scan directly
        const humanGunda = m.players.find(p => p.role === 'gunda' && !p.isBot && p.alive);
        if (humanGunda) {
            m.gundaAbilityHolderId = humanGunda.id;
            const secondHumanGunda = m.players.find(p => p.role === 'gunda' && !p.isBot && p.alive && p.id !== humanGunda.id);
            m.gundaReverseScannerId = secondHumanGunda ? secondHumanGunda.id : humanGunda.id;
        }
    }

    app.get('/debugger', (req, res) => {
        res.setHeader('X-Robots-Tag', 'noindex, nofollow');
        res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
        res.sendFile(path.join(__dirname, 'debugger.html'));
    });

    app.get('/debugger/mockups', requireDebuggerAuth, (req, res) => {
        res.setHeader('X-Robots-Tag', 'noindex, nofollow');
        res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
        res.sendFile(path.join(__dirname, 'death-mockup.html'));
    });

    app.get('/api/debugger/status', (req, res) => {
        res.json({ authenticated: verifyDebuggerToken(extractDebuggerToken(req)) });
    });

    app.post('/api/debugger/auth', (req, res) => {
        const candidate = String(req.body?.password || '');
        if (!constantTimeMatch(candidate, EXPECTED_PASSWORD)) {
            return res.status(401).json({ ok: false, error: 'Incorrect password.' });
        }
        const token = issueDebuggerToken();
        setDebuggerCookie(res, token, false);
        return res.json({ ok: true, token });
    });

    app.post('/api/debugger/logout', (req, res) => {
        setDebuggerCookie(res, '', true);
        res.json({ ok: true });
    });

    app.get('/api/debugger/catalog', requireDebuggerAuth, (req, res) => {
        const existingRooms = [];
        for (const [code, room] of rooms.entries()) {
            existingRooms.push({
                roomCode: code,
                status: room.status,
                phase: room.phase,
                round: room.round,
                paused: Boolean(room._simPaused),
                seatCount: (room.match?.players || room.lobby || []).length,
                updatedAt: room.updatedAt || 0
            });
        }
        existingRooms.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));

        res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
        res.json({
            weapons: constants.WEAPONS,
            hairOptions: constants.HAIR_OPTIONS,
            eyeColors: constants.EYE_COLORS,
            beards: constants.BEARDS,
            abilityKeys: constants.ABILITY_KEYS,
            coveringKeys: constants.COVERING_KEYS,
            killStories: stories.KILL_STORIES || [],
            saveStories: stories.SAVE_STORIES || [],
            quietStories: stories.QUIET_STORIES || [],
            killAnimCatalog: stories.KILL_ANIM_CATALOG || {},
            killStoryAnims: stories.KILL_STORY_ANIMS || [],
            killStoryBeats: stories.KILL_STORY_BEATS || [],
            existingRooms: existingRooms.slice(0, 20)
        });
    });

    app.post('/api/debugger/scenario', requireDebuggerAuth, async (req, res) => {
        try {
            const body = req.body || {};
            const maxPlayers = constants.MAX_ROOM_PLAYERS || 20;
            const broadcastMode = Boolean(body.broadcastMode);
            const totalPlayers = Math.max(5, Math.min(maxPlayers, parseInt(body.totalPlayers, 10) || 6));
            // Broadcast Mode defaults to full human phones, or fills open seats with AI bots if fewer humans specified
            const hasExplicitHumans = body.humanSeatCount !== undefined && body.humanSeatCount !== null && body.humanSeatCount !== '';
            const humanSeatCount = broadcastMode
                ? (hasExplicitHumans ? Math.max(0, Math.min(totalPlayers, parseInt(body.humanSeatCount, 10) || 0)) : totalPlayers)
                : Math.max(1, Math.min(Math.min(8, totalPlayers), parseInt(body.humanSeatCount, 10) || 4));
            const maxPanePhones = humanSeatCount;
            const forcedRoles = Array.isArray(body.forcedRoles) ? body.forcedRoles.slice(0, totalPlayers) : [];

            const roleCounts = {
                gunda: forcedRoles.filter(r => r === 'gunda').length,
                detective: forcedRoles.filter(r => r === 'detective').length,
                medic: forcedRoles.filter(r => r === 'medic').length
            };
            const gundaCount = Math.max(1, parseInt(body.gundaCount, 10) || roleCounts.gunda || (totalPlayers >= 10 ? 3 : 2));
            const detectiveCount = body.detectiveCount !== undefined ? Math.max(0, parseInt(body.detectiveCount, 10) || 0) : (roleCounts.detective || 1);
            const medicCount = body.medicCount !== undefined ? Math.max(0, parseInt(body.medicCount, 10) || 0) : (roleCounts.medic || 1);

            let broadcastDisplayPlayer = null;
            if (broadcastMode) {
                broadcastDisplayPlayer = await db.resolveOrCreatePlayer({
                    sessionToken: '',
                    ipAddress: '127.0.0.1',
                    preferredName: 'Broadcast TV Host'
                });
            }

            const seatTemplates = [];
            const roleLabelMap = { gunda: 'Gunda', detective: 'Detective', medic: 'Medic', citizen: 'Citizen' };
            for (let i = 0; i < humanSeatCount; i++) {
                const roleTag = roleLabelMap[forcedRoles[i]] || `Phone ${i + 1}`;
                const preferredName = String(body.seatNames?.[i] || (broadcastMode ? `P${i + 1} ${roleTag}` : `Sim ${roleTag}`)).trim().slice(0, 18);
                const player = await db.resolveOrCreatePlayer({
                    sessionToken: '',
                    ipAddress: '127.0.0.1',
                    preferredName
                });
                seatTemplates.push({
                    player,
                    desiredRole: forcedRoles[i] || null
                });
            }

            const rawConfig = {
                gundaCount,
                detectiveCount,
                medicCount,
                nightTimeoutSec: parseInt(body.nightTimeoutSec, 10) || 60,
                discussionTimeoutSec: parseInt(body.discussionTimeoutSec, 10) || 240,
                disguiseVoteIntervalRounds: parseInt(body.disguiseVoteIntervalRounds, 10) || 2,
                weaponRevealRound: body.weaponRevealRound === 0 || body.weaponRevealRound === '0' ? 0 : (parseInt(body.weaponRevealRound, 10) || 3),
                aiNarrationEnabled: body.aiNarrationEnabled !== false,
                broadcastMode,
                botMode: Boolean(body.botMode) || totalPlayers > humanSeatCount,
                totalPlayers,
                humanRole: 'random',
                abilities: body.abilities && typeof body.abilities === 'object' ? body.abilities : undefined,
                abilityOverrides: body.abilityOverrides && typeof body.abilityOverrides === 'object' ? body.abilityOverrides : undefined
            };
            const config = helpers.normalizeConfig(rawConfig, totalPlayers);

            const roomCode = helpers.generateRoomCode();
            const lobby = [];
            seatTemplates.forEach(({ player }) => {
                lobby.push({
                    id: player.id,
                    name: player.displayName,
                    avatarEmoji: helpers.pickUniquePlayerIcon(lobby),
                    isBot: false,
                    joinedAt: Date.now()
                });
            });

            const room = {
                roomCode,
                hostPlayerId: broadcastMode ? broadcastDisplayPlayer.id : seatTemplates[0].player.id,
                status: 'lobby',
                locked: false,
                phase: 'lobby',
                round: 1,
                _simPaused: body.pauseTimers !== false,
                config,
                lobby,
                lobbyChat: [],
                match: null,
                phaseStartedAt: Date.now(),
                phaseEndsAt: null,
                createdAt: Date.now(),
                updatedAt: Date.now()
            };

            if (config.botMode || totalPlayers > humanSeatCount) {
                helpers.syncBotsInLobby(room);
            }

            rooms.set(roomCode, room);
            const startPhase = String(body.startPhase || 'night_actions');

            if (startPhase !== 'lobby') {
                const startRes = helpers.startMatchInRoom(room);
                if (startRes?.error) {
                    return res.status(400).json({ error: startRes.error });
                }

                // Build a clean complete role list filling any unforced slots
                const fullRoles = forcedRoles.slice();
                if (fullRoles.length < room.match.players.length) {
                    const needG = Math.max(0, config.gundaCount - fullRoles.filter(r => r === 'gunda').length);
                    const needD = Math.max(0, config.detectiveCount - fullRoles.filter(r => r === 'detective').length);
                    const needM = Math.max(0, config.medicCount - fullRoles.filter(r => r === 'medic').length);
                    const pool = [];
                    for (let i = 0; i < needG; i++) pool.push('gunda');
                    for (let i = 0; i < needD; i++) pool.push('detective');
                    for (let i = 0; i < needM; i++) pool.push('medic');
                    while (fullRoles.length + pool.length < room.match.players.length) pool.push('citizen');
                    while (fullRoles.length < room.match.players.length && pool.length) fullRoles.push(pool.shift());
                }

                if (startPhase !== 'role_pick') {
                    applyForcedMatchRoles(room, fullRoles);
                }

                const startRound = Math.max(1, Math.min(10, parseInt(body.startRound, 10) || 1));
                room.round = startRound;
                const m = room.match;

                if (body.coverings && typeof body.coverings === 'object') {
                    ['hat', 'sunglasses', 'mask'].forEach(k => {
                        if (typeof body.coverings[k] === 'boolean') m.coverings[k] = body.coverings[k];
                    });
                }

                if (body.itemVoteCountdown !== undefined && body.itemVoteCountdown !== null) {
                    m.itemVoteCountdown = Math.max(0, Math.min(6, parseInt(body.itemVoteCountdown, 10) || 0));
                }

                const saveCount = Math.max(0, Math.min(5, parseInt(body.medicSaveCount, 10) || 0));
                m.medicSaveCount = saveCount;
                const aliveGundas = m.players.filter(p => p.alive && p.role === 'gunda');
                if (saveCount >= 2 && room.config.abilities?.medicGodMode && aliveGundas.length >= 2) {
                    m.godModeActivated = true;
                    m.godModeRound = startRound;
                    m.godModeNoticeRound = startRound;
                    m.godModeExposedGundaId = aliveGundas[0].id;
                    m.morningText = `⚡ GOD MODE ACTIVE! Medics can inspect unmasked Gunda ${aliveGundas[0].name}.`;
                }

                helpers.clearRoomTimer(roomCode);
                if (startPhase === 'intro') {
                    // already in intro
                } else if (startPhase === 'role_pick') {
                    helpers.enterRolePickPhase(room);
                } else if (startPhase === 'briefing') {
                    helpers.enterBriefingPhase(room);
                } else if (startPhase === 'item_vote') {
                    m.itemVoteCountdown = 0;
                    m.itemVoteDoneRound = 0;
                    helpers.enterItemVotePhase(room);
                } else if (startPhase === 'night_actions') {
                    helpers.enterNightActionsPhase(room);
                } else if (startPhase === 'discussion') {
                    helpers.enterDiscussionPhase(room);
                }
            }

            await db.saveRoom(room);

            const tokenById = new Map(seatTemplates.map(s => [s.player.id, s.player.sessionToken]));
            const seats = (room.match?.players || room.lobby).map((p, idx) => ({
                seatIndex: idx,
                id: p.id,
                name: p.name,
                role: p.role || null,
                isBot: Boolean(p.isBot),
                avatarEmoji: p.avatarEmoji,
                sessionToken: tokenById.get(p.id) || null
            }));

            return res.status(201).json({
                ok: true,
                roomCode,
                broadcastMode,
                broadcastDisplay: broadcastDisplayPlayer ? {
                    id: broadcastDisplayPlayer.id,
                    name: broadcastDisplayPlayer.displayName,
                    sessionToken: broadcastDisplayPlayer.sessionToken
                } : null,
                seats,
                maxPanePhones,
                inspector: buildInspectorSnapshot(room)
            });
        } catch (err) {
            console.error('[debugger] create scenario error:', err);
            return res.status(500).json({ error: err.message || 'Failed to build scenario' });
        }
    });

    app.get('/api/debugger/rooms/:code/state', requireDebuggerAuth, (req, res) => {
        const code = String(req.params.code || '').trim().toUpperCase();
        const room = rooms.get(code);
        if (!room) return res.status(404).json({ error: 'Room not found' });
        return res.json({ ok: true, inspector: buildInspectorSnapshot(room) });
    });

    app.post('/api/debugger/rooms/:code/pause', requireDebuggerAuth, (req, res) => {
        const code = String(req.params.code || '').trim().toUpperCase();
        const room = rooms.get(code);
        if (!room) return res.status(404).json({ error: 'Room not found' });
        const nextPaused = req.body?.paused === undefined ? !room._simPaused : Boolean(req.body.paused);
        room._simPaused = nextPaused;
        if (nextPaused) {
            helpers.clearRoomTimer(code);
            room.phaseEndsAt = Date.now() + 99 * 60 * 1000;
        } else if (room._simPendingHandler && room.status === 'active') {
            helpers.schedulePhaseTimer(room, 15000, room._simPendingHandler);
        }
        helpers.broadcastRoom(room);
        return res.json({ ok: true, paused: nextPaused, inspector: buildInspectorSnapshot(room) });
    });

    app.post('/api/debugger/rooms/:code/advance', requireDebuggerAuth, (req, res) => {
        const code = String(req.params.code || '').trim().toUpperCase();
        const room = rooms.get(code);
        if (!room) return res.status(404).json({ error: 'Room not found' });
        const result = advanceRoomOneStep(room);
        if (!result.ok) return res.status(400).json(result);
        return res.json({ ok: true, result, inspector: buildInspectorSnapshot(room) });
    });

    app.post('/api/debugger/rooms/:code/mutate', requireDebuggerAuth, (req, res) => {
        const code = String(req.params.code || '').trim().toUpperCase();
        const room = rooms.get(code);
        if (!room) return res.status(404).json({ error: 'Room not found' });
        const m = room.match;
        const body = req.body || {};

        if (typeof body.round === 'number' && body.round >= 1 && body.round <= 20) {
            room.round = Math.floor(body.round);
        }
        if (m) {
            if (body.resetCooldowns) {
                m.usedJammer = false;
                m.jammedRound = 0;
                m.gundaReverseScanThisNightBy = null;
                m.reverseScanNextRound = room.round;
                m.doubleVoteUsedRound = 0;
                m.roundDoubleVote = null;
                m.players.forEach(p => {
                    p.usedTraitSwap = false;
                    p.usedWeaponSwap = false;
                    p.usedDoubleVote = false;
                });
            }
            if (body.coverings && typeof body.coverings === 'object') {
                ['hat', 'sunglasses', 'mask'].forEach(k => {
                    if (typeof body.coverings[k] === 'boolean') m.coverings[k] = body.coverings[k];
                });
            }
            if (typeof body.medicSaveCount === 'number') {
                m.medicSaveCount = Math.max(0, Math.min(10, Math.floor(body.medicSaveCount)));
                const aliveGundas = m.players.filter(p => p.alive && p.role === 'gunda');
                if (m.medicSaveCount >= 2 && room.config.abilities?.medicGodMode && aliveGundas.length >= 2 && !m.godModeActivated) {
                    m.godModeActivated = true;
                    m.godModeRound = room.round;
                    m.godModeNoticeRound = room.round;
                    m.godModeExposedGundaId = aliveGundas[0].id;
                }
            }
            if (body.reviveAll) {
                m.players.forEach(p => { p.alive = true; });
            }
        }
        helpers.broadcastRoom(room);
        return res.json({ ok: true, inspector: buildInspectorSnapshot(room) });
    });

    /**
     * Simulates completion for any remaining unsubmitted player devices in the current phase
     * so debugger users testing Broadcast Mode (especially 6-20 player rooms) can trigger auto-advance cleanly.
     */
    app.post('/api/debugger/rooms/:code/complete-pending', requireDebuggerAuth, (req, res) => {
        const code = String(req.params.code || '').trim().toUpperCase();
        const room = rooms.get(code);
        if (!room) return res.status(404).json({ error: 'Room not found' });
        const m = room.match;
        if (!m) {
            if (room.phase === 'lobby' && room.config?.broadcastMode) {
                helpers.handleWsAction(room, room.hostPlayerId, { type: 'start_match' });
                return res.json({ ok: true, actedCount: 1, from: 'lobby', to: room.phase, inspector: buildInspectorSnapshot(room) });
            }
            return res.status(400).json({ error: 'Match not active yet' });
        }

        const startPhase = room.phase;
        let actedCount = 0;

        if (startPhase === 'role_pick') {
            const unclaimed = (m.roleDeck || []).filter(s => !s.claimed).map(s => s.index);
            for (const p of m.players) {
                if (room.phase !== 'role_pick') break;
                if (p.pickedCardIndex === null || p.pickedCardIndex === undefined) {
                    const idx = unclaimed.shift();
                    if (idx !== undefined) {
                        helpers.handleWsAction(room, p.id, { type: 'pick_role_card', cardIndex: idx });
                        actedCount += 1;
                    }
                }
            }
        } else if (startPhase === 'briefing') {
            for (const p of m.players) {
                if (room.phase !== 'briefing') break;
                if (!m.readyMap?.[p.id]) {
                    helpers.handleWsAction(room, p.id, { type: 'ready_for_night' });
                    actedCount += 1;
                }
            }
        } else if (startPhase === 'item_vote') {
            const remaining = helpers.getRemainingCoverings(m.coverings);
            const pickItem = remaining[0];
            if (pickItem) {
                for (const p of m.players) {
                    if (room.phase !== 'item_vote') break;
                    if (p.alive && ['citizen', 'detective', 'medic'].includes(p.role) && !m.itemVotes?.[p.id]) {
                        helpers.handleWsAction(room, p.id, { type: 'cast_item_vote', itemKey: pickItem });
                        actedCount += 1;
                    }
                }
            }
        } else if (startPhase === 'night_actions') {
            const isDouble = helpers.isDoubleStrikeRound(room.round, m, room.config);
            ['gunda', 'detective', 'medic'].forEach(role => {
                if (room.phase !== 'night_actions') return;
                const eligible = helpers.getEligibleNightTargets(m, role);
                if (!eligible.length) return;
                const existingPick = m.nightResolvedTargets?.[role] ||
                    Object.values(m.nightVotes?.[role] || {}).find(Boolean) ||
                    eligible[0].id;
                const existingPick2 = isDouble && role === 'gunda'
                    ? (m.nightResolvedTargets?.gunda2 || Object.values(m.nightVotes?.gunda2 || {}).find(Boolean) || (eligible[1]?.id || existingPick))
                    : null;

                for (const p of m.players) {
                    if (room.phase !== 'night_actions') break;
                    if (!p.alive || p.role !== role) continue;
                    const alreadyVoted = isDouble && role === 'gunda'
                        ? Boolean(m.nightVotes?.gunda?.[p.id] && m.nightVotes?.gunda2?.[p.id])
                        : Boolean(m.nightVotes?.[role]?.[p.id]);
                    if (!alreadyVoted) {
                        if (isDouble && role === 'gunda' && existingPick2 && existingPick2 !== existingPick) {
                            helpers.handleWsAction(room, p.id, { type: 'cast_night_vote', targetIds: [existingPick, existingPick2] });
                        } else {
                            helpers.handleWsAction(room, p.id, { type: 'cast_night_vote', targetId: existingPick });
                        }
                        actedCount += 1;
                    }
                }
            });
            if (room.phase === 'night_actions') {
                for (const p of m.players) {
                    if (room.phase !== 'night_actions') break;
                    if (p.alive && p.role === 'gunda' && !m.gundaSwapDecided?.[p.id]) {
                        helpers.handleWsAction(room, p.id, { type: 'gunda_powerup_done' });
                        actedCount += 1;
                    }
                }
            }
        } else if (startPhase === 'detective_inspect') {
            for (const p of m.players) {
                if (room.phase !== 'detective_inspect') break;
                if (p.alive && p.role === 'detective' && !m.readyMap?.[p.id]) {
                    helpers.handleWsAction(room, p.id, { type: 'ready_reveal' });
                    actedCount += 1;
                }
            }
        } else if (['morning_death_scan', 'morning_weapon_clue', 'morning_trait_clue'].includes(startPhase)) {
            for (const p of m.players) {
                if (room.phase !== startPhase) break;
                if (p.alive && !m.readyMap?.[p.id]) {
                    helpers.handleWsAction(room, p.id, { type: 'ready_reveal' });
                    actedCount += 1;
                }
            }
        } else if (startPhase === 'discussion') {
            const firstTown = m.players.find(p => p.alive)?.id || 'abstain';
            const voteChoice = req.body?.targetId || 'abstain';
            const safeChoice = voteChoice === 'abstain' || m.players.some(p => p.alive && p.id === voteChoice)
                ? voteChoice
                : firstTown;
            for (const p of m.players) {
                if (room.phase !== 'discussion') break;
                if (p.alive && !m.lockedVotes?.[p.id]) {
                    helpers.handleWsAction(room, p.id, { type: 'lock_vote', targetId: safeChoice });
                    actedCount += 1;
                }
            }
        } else if (startPhase === 'vote_result') {
            for (const p of m.players) {
                if (room.phase !== 'vote_result') break;
                if (p.alive && !m.readyMap?.[p.id]) {
                    helpers.handleWsAction(room, p.id, { type: 'ready_next_night' });
                    actedCount += 1;
                }
            }
        } else {
            const stepped = advanceRoomOneStep(room);
            if (stepped.ok) actedCount = 1;
        }

        return res.json({
            ok: true,
            actedCount,
            from: startPhase,
            to: room.phase,
            inspector: buildInspectorSnapshot(room)
        });
    });
};
