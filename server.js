'use strict';

const fs = require('fs');
const http = require('http');
const path = require('path');
const crypto = require('crypto');
const express = require('express');
const { WebSocketServer } = require('ws');
const db = require('./db');
const { formatNightStory, formatNightStoryDetails } = require('./stories');

// Lightweight zero-dependency .env loader for local runs
try {
    const envPath = path.join(__dirname, '.env');
    if (fs.existsSync(envPath)) {
        for (const rawLine of fs.readFileSync(envPath, 'utf8').split(/\r?\n/)) {
            const line = rawLine.trim();
            if (!line || line.startsWith('#')) continue;
            const eq = line.indexOf('=');
            if (eq <= 0) continue;
            const key = line.slice(0, eq).trim();
            let val = line.slice(eq + 1).trim();
            if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
                val = val.slice(1, -1);
            }
            if (process.env[key] === undefined || process.env[key] === '') process.env[key] = val;
        }
    }
} catch (_) {}

const PORT = parseInt(process.env.PORT, 10) || 3000;
const BACKEND_VERSION = (() => {
    try { return require('./package.json').version || '1.12.0'; } catch (_) { return '1.12.0'; }
})();

const WEAPONS = [
    { key: 'cricket_bat', label: 'Cricket Bat', icon: '🏏', categoryKey: 'blunt', categoryLabel: 'Blunt Object', categoryIcon: '🪵' },
    { key: 'baseball_bat', label: 'Baseball Bat', icon: '⚾', categoryKey: 'blunt', categoryLabel: 'Blunt Object', categoryIcon: '🪵' },
    { key: 'pistol', label: 'Pistol', icon: '🔫', categoryKey: 'explosive', categoryLabel: 'Explosive Weapon', categoryIcon: '💥' },
    { key: 'rpg', label: 'RPG', icon: '🚀', categoryKey: 'explosive', categoryLabel: 'Explosive Weapon', categoryIcon: '💥' }
];
const HAIR_OPTIONS = [
    { key: 'black', hex: '#18181b', label: 'Black Hair', bald: false },
    { key: 'brown', hex: '#713f12', label: 'Brown Hair', bald: false },
    { key: 'auburn', hex: '#b91c1c', label: 'Auburn Hair', bald: false },
    { key: 'bald', hex: null, label: 'Bald', bald: true }
];
const EYE_COLORS = [
    { key: 'blue', hex: '#3b82f6', label: 'Blue Eyes' },
    { key: 'green', hex: '#22c55e', label: 'Green Eyes' },
    { key: 'brown', hex: '#92400e', label: 'Brown Eyes' }
];
const BEARDS = [
    { key: 'full', label: 'Full Beard' },
    { key: 'mustache', label: 'Mustache' },
    { key: 'none', label: 'No Beard' }
];
const COVERING_KEYS = ['hat', 'sunglasses', 'mask'];
const COVERING_META = {
    hat: { label: 'Hats', reveals: 'Hair Color / Baldness' },
    sunglasses: { label: 'Sunglasses', reveals: 'Eye Color' },
    mask: { label: 'Mouth Masks', reveals: 'Beard / No Beard' }
};
const MAX_ROOM_PLAYERS = 20;
const MAX_ROLE_COUNT = 6;
const PLAYER_AVATAR_ICONS = ['🦊', '🐼', '🦁', '🐯', '🐸', '🐙', '🦄', '🐢', '🦉', '🐳', '🐨', '🐝', '🦋', '🐧', '🦥', '🦔', '🐬', '🦩', '🦝', '🦚', '🦜', '🐘'];

function pickUniquePlayerIcon(existingMembers = []) {
    const used = new Set((existingMembers || []).map(m => m && m.avatarEmoji).filter(Boolean));
    const available = PLAYER_AVATAR_ICONS.filter(ic => !used.has(ic));
    const pool = available.length ? available : PLAYER_AVATAR_ICONS;
    return pool[Math.floor(Math.random() * pool.length)];
}
const SHIRTS = ['#e11d48', '#2563eb', '#059669', '#d97706', '#7c3aed', '#0891b2', '#db2777', '#4f46e5', '#65a30d', '#ea580c', '#0d9488', '#9333ea', '#dc2626', '#0284c7', '#16a34a', '#ca8a04', '#a21caf', '#0f766e', '#be123c', '#4338ca'];
const PANTS = ['#18181b', '#1e293b', '#27272a', '#172554', '#1f2937', '#292524'];
const ROOM_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

const rooms = new Map();       // roomCode -> room object
const roomTimers = new Map();  // roomCode -> timeout handle
const botTimers = new Map();   // roomCode -> bot automation timeout
const roomSockets = new Map(); // roomCode -> Map<playerId, Set<WebSocket>>
let activeTimerScale = 1;
const BOT_NAMES = ['Aarav', 'Maya', 'Zayn', 'Nadia', 'Rohan', 'Priya', 'Kabir', 'Elena', 'Vikram', 'Sonia', 'Arjun', 'Dev', 'Tara', 'Kiran', 'Meera', 'Samir', 'Ananya', 'Ishaan', 'Kavya', 'Neil'];
const ttsAudioCache = new Map(); // cacheKey -> Buffer (max 50)
const TTS_DRUSKI_INSTRUCTIONS = 'Speak with an authentic, charismatic New York City (NYC) hip-hop rapper and street comedy host voice — deep confident chesty cadence, laid-back NYC rhythmic flow, expressive "Yooo" and "Deadass?!" reactions, sharp comedic punchline drops, animated surprise, and natural swagger. Never sound flat or robotic.';

function shuffle(list) {
    const copy = list.slice();
    for (let i = copy.length - 1; i > 0; i--) {
        const j = crypto.randomInt(i + 1);
        [copy[i], copy[j]] = [copy[j], copy[i]];
    }
    return copy;
}

function pickRandom(arr) {
    if (!arr || !arr.length) return null;
    return arr[crypto.randomInt(arr.length)];
}

function generateRoomCode() {
    for (let attempt = 0; attempt < 40; attempt++) {
        let code = '';
        for (let i = 0; i < 6; i++) {
            code += ROOM_ALPHABET[crypto.randomInt(ROOM_ALPHABET.length)];
        }
        if (!rooms.has(code)) return code;
    }
    return crypto.randomBytes(3).toString('hex').toUpperCase();
}

function getClientIp(req) {
    const xff = req.headers['x-forwarded-for'];
    let ip = '';
    if (typeof xff === 'string' && xff.trim()) {
        ip = xff.split(',')[0].trim();
    } else if (Array.isArray(xff) && xff.length) {
        ip = String(xff[0]).trim();
    } else {
        ip = req.ip || (req.socket && req.socket.remoteAddress) || 'unknown';
    }
    return ip.replace(/^::ffff:/, '');
}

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

function extractSessionToken(req) {
    const headerTok = req.headers['x-session-token'];
    if (typeof headerTok === 'string' && headerTok.trim()) return headerTok.trim();
    const cookies = parseCookies(req.headers.cookie);
    if (cookies.gunda_token) return cookies.gunda_token;
    return '';
}

function setSessionCookie(res, token) {
    res.setHeader(
        'Set-Cookie',
        `gunda_token=${encodeURIComponent(token)}; Path=/; Max-Age=2592000; SameSite=Lax`
    );
}

const ABILITY_KEYS = [
    'shapeshift',
    'jammer',
    'reverseScan',
    'doubleStrike',
    'medicGodMode',
    'citizenDoubleVote',
    'citizenPuzzle',
    'factionChat'
];

function computeRecommendedAbilities({ totalPlayers, gundaCount, detectiveCount, medicCount }) {
    const t = Math.max(5, Number(totalPlayers || 5));
    const g = Math.max(1, Number(gundaCount || 1));
    const d = Math.max(0, Number(detectiveCount || 0));
    const m = Math.max(0, Number(medicCount || 0));
    const c = Math.max(0, t - g - d - m);
    return {
        shapeshift: g >= 1,
        jammer: d >= 1 && (g >= 2 || t >= 7 || d >= 2),
        reverseScan: g >= 2 || t >= 8,
        doubleStrike: g >= 2 && t >= 8,
        medicGodMode: m >= 1 && g >= 2,
        citizenDoubleVote: c >= 2,
        citizenPuzzle: c >= 1,
        factionChat: g >= 2 || d >= 2 || m >= 2
    };
}

function isAbilityEnabled(roomOrCfg, key) {
    const cfg = roomOrCfg?.config || roomOrCfg;
    if (!cfg || !cfg.abilities) return true;
    return cfg.abilities[key] !== false;
}

function normalizeConfig(raw = {}, lobbySeatCount = null) {
    let gundaCount = Math.max(1, Math.min(MAX_ROLE_COUNT, parseInt(raw.gundaCount, 10) || 1));
    let detectiveCount = Math.max(0, Math.min(MAX_ROLE_COUNT, raw.detectiveCount === undefined ? 1 : (parseInt(raw.detectiveCount, 10) || 0)));
    let medicCount = Math.max(0, Math.min(MAX_ROLE_COUNT, raw.medicCount === undefined ? 1 : (parseInt(raw.medicCount, 10) || 0)));
    const nightTimeoutSec = Math.max(20, Math.min(300, parseInt(raw.nightTimeoutSec, 10) || 60));
    const discussionTimeoutSec = Math.max(240, Math.min(600, parseInt(raw.discussionTimeoutSec, 10) || 240));
    const itemVoteTimeoutSec = Math.max(20, Math.min(120, parseInt(raw.itemVoteTimeoutSec, 10) || 45));
    const rawDisguiseInt = parseInt(raw.disguiseVoteIntervalRounds, 10);
    const disguiseVoteIntervalRounds = Number.isFinite(rawDisguiseInt) ? Math.max(1, Math.min(6, rawDisguiseInt)) : 2;
    const rawWeaponRound = (raw.weaponRevealRound === undefined || raw.weaponRevealRound === null || raw.weaponRevealRound === '')
        ? 3
        : parseInt(raw.weaponRevealRound, 10);
    const weaponRevealRound = Number.isFinite(rawWeaponRound)
        ? (rawWeaponRound <= 0 ? 0 : Math.max(1, Math.min(10, rawWeaponRound)))
        : 3;
    const aiNarrationEnabled = raw.aiNarrationEnabled === undefined ? true : Boolean(raw.aiNarrationEnabled);
    const broadcastMode = Boolean(raw.broadcastMode);
    const botMode = Boolean(raw.botMode);
    const hostPickGundas = Boolean(raw.hostPickGundas);
    const avatarTheme = (raw.avatarTheme === 'classic' || raw.avatarTheme === 'desi') ? raw.avatarTheme : 'desi';
    const humanRole = ['random', 'citizen', 'detective', 'medic', 'gunda'].includes(raw.humanRole) ? raw.humanRole : 'random';
    if (botMode) {
        if (humanRole === 'detective' && detectiveCount < 1) detectiveCount = 1;
        if (humanRole === 'medic' && medicCount < 1) medicCount = 1;
        if (humanRole === 'gunda' && gundaCount < 1) gundaCount = 1;
    }
    const minNeeded = Math.max(5, gundaCount + detectiveCount + medicCount + (botMode && humanRole === 'citizen' ? 1 : 0), gundaCount * 2 + 1);
    const totalPlayers = Math.max(minNeeded, Math.min(MAX_ROOM_PLAYERS, parseInt(raw.totalPlayers, 10) || minNeeded));
    const effectiveSize = botMode
        ? totalPlayers
        : Math.max(minNeeded, Math.min(MAX_ROOM_PLAYERS, Number(lobbySeatCount) || minNeeded));
    const recommendedAbilities = computeRecommendedAbilities({
        totalPlayers: effectiveSize,
        gundaCount,
        detectiveCount,
        medicCount
    });
    const rawAbilities = raw.abilities && typeof raw.abilities === 'object' ? raw.abilities : null;
    const rawOverrides = raw.abilityOverrides && typeof raw.abilityOverrides === 'object' ? raw.abilityOverrides : null;
    const abilityOverrides = {};
    const abilities = {};
    ABILITY_KEYS.forEach(k => {
        const hasExplicitOverride = rawOverrides
            ? Boolean(rawOverrides[k])
            : (rawAbilities && typeof rawAbilities[k] === 'boolean');
        if (hasExplicitOverride && rawAbilities && typeof rawAbilities[k] === 'boolean') {
            abilityOverrides[k] = true;
            abilities[k] = Boolean(rawAbilities[k]);
        } else {
            abilities[k] = Boolean(recommendedAbilities[k]);
        }
    });
    return {
        gundaCount,
        detectiveCount,
        medicCount,
        nightTimeoutSec,
        discussionTimeoutSec,
        itemVoteTimeoutSec,
        disguiseVoteIntervalRounds,
        weaponRevealRound,
        aiNarrationEnabled,
        broadcastMode,
        botMode,
        hostPickGundas,
        avatarTheme,
        totalPlayers,
        humanRole,
        abilities,
        abilityOverrides,
        recommendedAbilities
    };
}

function syncBotsInLobby(room) {
    if (!room) return;
    room.lobby = (room.lobby || []).filter(m => !m.isBot).map(m => ({
        ...m,
        avatarEmoji: m.avatarEmoji || pickUniquePlayerIcon(room.lobby)
    }));
    const humanSeatCount = room.lobby.length;
    if (room.config) {
        room.config = normalizeConfig(room.config, humanSeatCount);
    }
    if (!room.config || !room.config.botMode) return;

    const minNeeded = Math.max(5, (room.config.gundaCount || 1) + (room.config.detectiveCount || 0) + (room.config.medicCount || 0) + (room.lobby.length <= 1 && room.config.humanRole === 'citizen' ? 1 : 0), (room.config.gundaCount || 1) * 2 + 1);
    const targetTotal = Math.max(room.lobby.length, minNeeded, Math.min(MAX_ROOM_PLAYERS, room.config.totalPlayers || minNeeded));
    const takenNames = new Set(room.lobby.map(m => m.name.toLowerCase()));
    let poolIdx = 0;
    while (room.lobby.length < targetTotal && room.lobby.length < MAX_ROOM_PLAYERS) {
        let baseName = BOT_NAMES[poolIdx % BOT_NAMES.length];
        if (poolIdx >= BOT_NAMES.length) baseName = `${baseName} ${Math.floor(poolIdx / BOT_NAMES.length) + 1}`;
        poolIdx += 1;
        let label = baseName;
        if (takenNames.has(baseName.toLowerCase()) || takenNames.has(label.toLowerCase())) continue;
        takenNames.add(label.toLowerCase());
        room.lobby.push({
            id: `bot_${room.lobby.length + 1}_${crypto.randomBytes(2).toString('hex')}`,
            name: label,
            isBot: true,
            avatarEmoji: pickUniquePlayerIcon(room.lobby),
            joinedAt: Date.now()
        });
    }
}

function validateRoomStart(room) {
    const cfg = room.config;
    const count = room.lobby.length;
    const specialRoles = cfg.gundaCount + cfg.detectiveCount + cfg.medicCount;
    const minPlayers = Math.max(5, specialRoles, cfg.gundaCount * 2 + 1);
    const citizenCount = Math.max(0, count - specialRoles);

    if (count > MAX_ROOM_PLAYERS) {
        return { ok: false, minPlayers, citizenCount, reason: `Maximum ${MAX_ROOM_PLAYERS} players allowed per room.` };
    }
    if (count < minPlayers) {
        const need = minPlayers - count;
        return {
            ok: false,
            minPlayers,
            citizenCount,
            reason: cfg.broadcastMode
                ? (cfg.botMode
                    ? `Add at least ${need} more bot/phone player seat to satisfy role rules (min ${minPlayers} players on phone/browser or bots).`
                    : `Need at least ${minPlayers} players to join via phone/browser (${need} more needed; enable AI bots or invite friends).`)
                : cfg.botMode
                    ? `Add at least ${need} more bot/player seat to satisfy role rules (min ${minPlayers} players).`
                    : `Need at least ${minPlayers} players to start (${need} more needed; enable AI bots or invite friends).`
        };
    }
    if (cfg.gundaCount >= count - cfg.gundaCount) {
        return {
            ok: false,
            minPlayers,
            citizenCount,
            reason: 'Mafia (Gunda) count must be strictly less than Town players.'
        };
    }
    return { ok: true, minPlayers, citizenCount, reason: 'Ready to launch match!' };
}

function clearRoomTimer(roomCode) {
    const existing = roomTimers.get(roomCode);
    if (existing) {
        clearTimeout(existing);
        roomTimers.delete(roomCode);
    }
    const bt = botTimers.get(roomCode);
    if (bt) {
        clearTimeout(bt);
        botTimers.delete(roomCode);
    }
}

function schedulePhaseTimer(room, durationMs, handler) {
    clearRoomTimer(room.roomCode);
    room._simPendingHandler = handler;
    const interactiveWaitPhases = new Set(['role_pick', 'briefing', 'item_vote', 'night_actions', 'discussion']);
    const effectiveMs = (durationMs && activeTimerScale < 1 && (!interactiveWaitPhases.has(room.phase) || durationMs <= 5000))
        ? Math.max(15, Math.round(durationMs * activeTimerScale))
        : durationMs;
    const now = Date.now();
    room.phaseStartedAt = now;
    if (room._simPaused && effectiveMs && durationMs > 5000) {
        room.phaseEndsAt = now + 99 * 60 * 1000;
        return;
    }
    room.phaseEndsAt = effectiveMs ? (now + effectiveMs) : null;
    if (effectiveMs && effectiveMs > 0) {
        const tid = setTimeout(() => {
            roomTimers.delete(room.roomCode);
            const liveRoom = rooms.get(room.roomCode);
            if (!liveRoom) return;
            handler(liveRoom);
        }, effectiveMs);
        roomTimers.set(room.roomCode, tid);
    }
}

function isPlayerConnected(roomCode, playerId) {
    const byPlayer = roomSockets.get(roomCode);
    if (!byPlayer) return false;
    const set = byPlayer.get(playerId);
    if (!set || set.size === 0) return false;
    for (const ws of set) {
        if (ws.readyState === 1) return true;
    }
    return false;
}

function getRemainingCoverings(coverings) {
    return COVERING_KEYS.filter(k => coverings && coverings[k]);
}

function getPlayerTraits(player) {
    return [
        player.isBald
            ? { key: 'bald', label: 'Bald' }
            : { key: `hair:${player.hairKey}`, label: player.avatar.hairLabel },
        { key: `eye:${player.eyeKey}`, label: player.avatar.eyeLabel },
        { key: `beard:${player.beardKey}`, label: player.avatar.beardLabel }
    ];
}

function buildPublicVisibleTraitsText(player, coverings, revealAll) {
    const visible = [];
    if (revealAll || !coverings.hat) {
        visible.push(player.isBald ? 'Bald' : player.avatar.hairLabel);
    }
    if (revealAll || !coverings.sunglasses) {
        visible.push(player.avatar.eyeLabel);
    }
    if (revealAll || !coverings.mask) {
        visible.push(player.avatar.beardLabel);
    }
    return visible.length ? visible.join(' • ') : 'Disguised';
}

function sanitizeAvatarForViewer(targetPlayer, coverings, revealAll) {
    const av = targetPlayer.avatar || {};
    return {
        shirt: av.shirt,
        pants: av.pants,
        isBald: (revealAll || !coverings.hat) ? !!av.isBald : false,
        hairColor: (revealAll || !coverings.hat) ? av.hairColor : '#18181b',
        hairLabel: (revealAll || !coverings.hat) ? av.hairLabel : 'Hidden',
        eyeColor: (revealAll || !coverings.sunglasses) ? av.eyeColor : '#18181b',
        eyeLabel: (revealAll || !coverings.sunglasses) ? av.eyeLabel : 'Hidden',
        beard: (revealAll || !coverings.mask) ? av.beard : 'none',
        beardLabel: (revealAll || !coverings.mask) ? av.beardLabel : 'Hidden'
    };
}

function applyGundaTraitChange(gundaPlayer, traitType, traitValue) {
    if (!gundaPlayer || gundaPlayer.usedTraitSwap) return null;
    const validTypes = ['hair', 'eye', 'beard'];
    let category = validTypes.includes(traitType) ? traitType : pickRandom(validTypes);
    let categoryLabel = '';
    let beforeText = '';
    let afterText = '';

    if (category === 'hair') {
        categoryLabel = 'Hair';
        beforeText = gundaPlayer.isBald ? 'Bald' : gundaPlayer.avatar.hairLabel;
        const choices = HAIR_OPTIONS.filter(h => (gundaPlayer.isBald ? !h.bald : h.key !== gundaPlayer.hairKey));
        const requested = traitValue ? choices.find(h => h.key === traitValue) : null;
        const nextOpt = requested || pickRandom(choices);
        if (!nextOpt) return null;
        gundaPlayer.isBald = !!nextOpt.bald;
        gundaPlayer.hairKey = nextOpt.key;
        gundaPlayer.avatar.isBald = !!nextOpt.bald;
        gundaPlayer.avatar.hairColor = nextOpt.hex || '#18181b';
        gundaPlayer.avatar.hairLabel = nextOpt.label;
        afterText = nextOpt.label;
    } else if (category === 'eye') {
        categoryLabel = 'Eye Color';
        beforeText = gundaPlayer.avatar.eyeLabel;
        const choices = EYE_COLORS.filter(e => e.key !== gundaPlayer.eyeKey);
        const requested = traitValue ? choices.find(e => e.key === traitValue) : null;
        const nextOpt = requested || pickRandom(choices);
        if (!nextOpt) return null;
        gundaPlayer.eyeKey = nextOpt.key;
        gundaPlayer.avatar.eyeColor = nextOpt.hex;
        gundaPlayer.avatar.eyeLabel = nextOpt.label;
        afterText = nextOpt.label;
    } else {
        categoryLabel = 'Facial Hair';
        beforeText = gundaPlayer.avatar.beardLabel;
        const choices = BEARDS.filter(b => b.key !== gundaPlayer.beardKey);
        const requested = traitValue ? choices.find(b => b.key === traitValue) : null;
        const nextOpt = requested || pickRandom(choices);
        if (!nextOpt) return null;
        gundaPlayer.beardKey = nextOpt.key;
        gundaPlayer.avatar.beard = nextOpt.key;
        gundaPlayer.avatar.beardLabel = nextOpt.label;
        afterText = nextOpt.label;
    }

    gundaPlayer.traits = getPlayerTraits(gundaPlayer);
    gundaPlayer.usedTraitSwap = true;
    return { category, categoryLabel, beforeText, afterText };
}

function applyGundaWeaponChange(gundaPlayer, weaponKey) {
    if (!gundaPlayer || gundaPlayer.usedWeaponSwap) return null;
    const choices = WEAPONS.filter(w => !gundaPlayer.weapon || w.key !== gundaPlayer.weapon.key);
    const requested = weaponKey ? choices.find(w => w.key === weaponKey) : null;
    if (weaponKey && !requested) return null;
    const nextWeapon = requested || pickRandom(choices);
    if (!nextWeapon) return null;

    const prev = gundaPlayer.weapon;
    gundaPlayer.weapon = nextWeapon;
    gundaPlayer.usedWeaponSwap = true;
    return {
        beforeLabel: prev ? `${prev.icon} ${prev.label}` : 'None',
        afterLabel: `${nextWeapon.icon} ${nextWeapon.label}`,
        afterKey: nextWeapon.key
    };
}

function assignFactionSpecialists(match) {
    if (!match || !Array.isArray(match.players)) return;
    const gundas = match.players.filter(p => p.role === 'gunda');
    if (!gundas.length) {
        match.gundaAbilityHolderId = null;
        match.gundaReverseScannerId = null;
        return;
    }
    const humanGundas = gundas.filter(g => !g.isBot);
    const holder = humanGundas.length ? pickRandom(humanGundas) : pickRandom(gundas);
    match.gundaAbilityHolderId = holder.id;
    if (humanGundas.length >= 2) {
        const secondHuman = humanGundas.find(g => g.id !== holder.id);
        match.gundaReverseScannerId = secondHuman ? secondHuman.id : holder.id;
    } else if (humanGundas.length === 1) {
        match.gundaReverseScannerId = holder.id;
    } else {
        const secondBot = gundas.find(g => g.id !== holder.id);
        match.gundaReverseScannerId = secondBot ? secondBot.id : holder.id;
    }
}

function isDoubleStrikeRound(round, match, cfg = null) {
    if (!match || !(round > 0 && round % 3 === 0)) return false;
    if (cfg && !isAbilityEnabled(cfg, 'doubleStrike')) return false;
    return getEligibleNightTargets(match, 'gunda').length >= 2;
}

function getRequiredGundaKills(round, match, cfg = null) {
    return isDoubleStrikeRound(round, match, cfg) ? 2 : 1;
}

function hasUnusedNightGundaOption(match, player, round, cfg = null) {
    if (!match || !player || !player.alive || player.role !== 'gunda') return false;
    const isHolder = match.gundaAbilityHolderId === player.id;
    const isScanner = match.gundaReverseScannerId === player.id;
    const scannedThisNight = match.gundaReverseScanThisNightBy === player.id;
    const swappedThisNight = !!(match.gundaSwappedThisNight && match.gundaSwappedThisNight[player.id]);

    const canSwap = isAbilityEnabled(cfg, 'shapeshift') && isHolder && !scannedThisNight && (!player.usedTraitSwap || !player.usedWeaponSwap);
    const canJam = isAbilityEnabled(cfg, 'jammer') && isHolder && !match.usedJammer;
    const scannedSet = new Set((match.reverseScanHistory || []).map(h => h.id));
    const hasScanTargets = match.players.some(p => p.alive && p.role !== 'gunda' && !scannedSet.has(p.id));
    const canScan = isAbilityEnabled(cfg, 'reverseScan') && isScanner && !swappedThisNight && (round >= (match.reverseScanNextRound || 2)) && !match.gundaReverseScanThisNightBy && hasScanTargets;
    return canSwap || canJam || canScan;
}

function resolveFactionNightUnanimity(room, role) {
    if (!room || !room.match) return false;
    const match = room.match;
    const aliveFaction = match.players.filter(p => p.alive && p.role === role);
    if (!aliveFaction.length) return false;

    if (role === 'gunda' && isDoubleStrikeRound(room.round, match, room.config)) {
        const eligibleIds = new Set(getEligibleNightTargets(match, 'gunda').map(e => e.id));
        const pairKeys = [];
        let firstPair = null;
        for (const p of aliveFaction) {
            const p1 = match.nightVotes.gunda?.[p.id];
            const p2 = match.nightVotes.gunda2?.[p.id];
            if (!p1 || !p2 || p1 === p2 || !eligibleIds.has(p1) || !eligibleIds.has(p2)) {
                const changed = !!(match.nightResolvedTargets.gunda || match.nightResolvedTargets.gunda2);
                match.nightResolvedTargets.gunda = null;
                match.nightResolvedTargets.gunda2 = null;
                return changed;
            }
            const sorted = [p1, p2].sort();
            pairKeys.push(sorted.join('|'));
            if (!firstPair) firstPair = [p1, p2];
        }
        if (new Set(pairKeys).size === 1 && firstPair) {
            const changed = match.nightResolvedTargets.gunda !== firstPair[0] || match.nightResolvedTargets.gunda2 !== firstPair[1];
            match.nightResolvedTargets.gunda = firstPair[0];
            match.nightResolvedTargets.gunda2 = firstPair[1];
            return changed;
        }
        const changed = !!(match.nightResolvedTargets.gunda || match.nightResolvedTargets.gunda2);
        match.nightResolvedTargets.gunda = null;
        match.nightResolvedTargets.gunda2 = null;
        return changed;
    }

    const picks = aliveFaction.map(p => match.nightVotes[role]?.[p.id]).filter(Boolean);
    if (picks.length === aliveFaction.length && new Set(picks).size === 1) {
        const changed = match.nightResolvedTargets[role] !== picks[0] || (role === 'gunda' && match.nightResolvedTargets.gunda2 !== null);
        match.nightResolvedTargets[role] = picks[0];
        if (role === 'gunda') match.nightResolvedTargets.gunda2 = null;
        return changed;
    }
    const changed = !!(match.nightResolvedTargets[role] || (role === 'gunda' && match.nightResolvedTargets.gunda2));
    match.nightResolvedTargets[role] = null;
    if (role === 'gunda') match.nightResolvedTargets.gunda2 = null;
    return changed;
}

function buildSanitizedView(room, viewerId) {
    const startCheck = validateRoomStart(room);
    const lobbyMembers = room.lobby.map((m, idx) => ({
        id: m.id,
        name: m.name,
        avatarEmoji: m.avatarEmoji || PLAYER_AVATAR_ICONS[idx % PLAYER_AVATAR_ICONS.length],
        seatIndex: idx,
        isHost: m.id === room.hostPlayerId,
        isBot: !!m.isBot,
        isConnected: !!m.isBot || isPlayerConnected(room.roomCode, m.id),
        isMe: m.id === viewerId
    }));

    const viewerIsHost = room.hostPlayerId === viewerId;
    const isBroadcastDisplay = Boolean(room.config?.broadcastMode && viewerIsHost);
    const publicPhase = (room.phase === 'host_assign' && !viewerIsHost) ? 'preparing' : room.phase;
    const sanitizedConfig = {
        ...room.config,
        hostPickGundas: viewerIsHost ? Boolean(room.config?.hostPickGundas) : false
    };
    const base = {
        roomCode: room.roomCode,
        hostPlayerId: room.hostPlayerId,
        isHost: viewerIsHost,
        isBroadcastDisplay,
        broadcastConnected: room.config?.broadcastMode ? isPlayerConnected(room.roomCode, room.hostPlayerId) : false,
        status: room.status,
        locked: Boolean(room.locked || room.status !== 'lobby'),
        phase: publicPhase,
        round: room.round || 1,
        phaseStartedAt: room.phaseStartedAt || Date.now(),
        phaseEndsAt: room.phaseEndsAt || null,
        serverNow: Date.now(),
        config: sanitizedConfig,
        startValidation: startCheck,
        lobby: lobbyMembers,
        lobbyChat: room.lobbyChat || [],
        hostAssign: (room.phase === 'host_assign' && viewerIsHost) ? {
            gundaCount: room.config?.gundaCount || 1,
            detectiveCount: room.config?.detectiveCount || 0,
            medicCount: room.config?.medicCount || 0,
            seats: lobbyMembers
        } : undefined,
        meId: viewerId
    };

    if (!room.match) {
        return { ...base, match: null };
    }

    const match = room.match;
    const viewer = match.players.find(p => p.id === viewerId) || null;
    const isGameOver = room.phase === 'gameover';
    const isRolePickPhase = room.phase === 'role_pick';
    const isGundaViewer = !!(viewer && viewer.role === 'gunda');
    const isDetectiveViewer = !!(viewer && viewer.role === 'detective');
    const isMedicViewer = !!(viewer && viewer.role === 'medic');
    const detHistoryById = new Map((match.detectiveHistory || []).map(h => [h.id, h]));
    const reverseScannedSet = new Set((match.reverseScanHistory || []).map(h => h.id));
    const aliveGundasCount = match.players.filter(p => p.alive && p.role === 'gunda').length;
    const rawWeaponRound = room.config?.weaponRevealRound;
    const weaponRevealRound = (rawWeaponRound === undefined || rawWeaponRound === null) ? 3 : rawWeaponRound;
    const weaponsUnlocked = weaponRevealRound > 0 && room.round >= weaponRevealRound;

    const sanitizedPlayers = match.players.map((p, idx) => {
        const isSelf = p.id === viewerId;
        const detKnownGunda = isDetectiveViewer && detHistoryById.has(p.id) && detHistoryById.get(p.id).isGunda;
        const medicGodModeKnown = !isRolePickPhase && isMedicViewer && !!match.godModeActivated && p.id === match.godModeExposedGundaId;
        const gundaReverseScanned = !isRolePickPhase && isGundaViewer && reverseScannedSet.has(p.id);
        const revealAllTraits = isGameOver || isSelf || detKnownGunda || medicGodModeKnown || (p.deadTraitsScanned === true);
        const revealWeapon = isGameOver || isSelf || weaponsUnlocked || (p.revealedRolePublic === true) || (p.deadTraitsScanned === true);
        const showRole = isGameOver || isSelf || (!isRolePickPhase && isGundaViewer && (p.role === 'gunda' || gundaReverseScanned)) || medicGodModeKnown || (p.revealedRolePublic === true);

        const visibleTraits = [];
        if (revealAllTraits) {
            p.traits.forEach(t => visibleTraits.push(t.key));
        } else {
            if (!match.coverings.hat) visibleTraits.push(p.isBald ? 'bald' : `hair:${p.hairKey}`);
            if (!match.coverings.sunglasses) visibleTraits.push(`eye:${p.eyeKey}`);
            if (!match.coverings.mask) visibleTraits.push(`beard:${p.beardKey}`);
        }

        return {
            id: p.id,
            name: p.name,
            avatarEmoji: p.avatarEmoji || PLAYER_AVATAR_ICONS[idx % PLAYER_AVATAR_ICONS.length],
            seatIndex: idx,
            isHuman: !p.isBot,
            isBot: !!p.isBot,
            isMe: isSelf,
            isHost: p.id === room.hostPlayerId,
            isConnected: !!p.isBot || isPlayerConnected(room.roomCode, p.id),
            alive: p.alive,
            deadTraitsScanned: Boolean(p.deadTraitsScanned),
            role: showRole ? p.role : null,
            weapon: revealWeapon ? p.weapon : null,
            avatar: sanitizeAvatarForViewer(p, match.coverings, revealAllTraits),
            visibleTraitsText: (p.alive || p.deadTraitsScanned) ? buildPublicVisibleTraitsText(p, match.coverings, revealAllTraits) : 'Eliminated',
            visibleTraitKeys: visibleTraits
        };
    });

    // Unanimous faction state ONLY for the viewer's own secret role during night_actions
    let myFactionNight = null;
    if (viewer && viewer.alive && ['gunda', 'detective', 'medic'].includes(viewer.role)) {
        const role = viewer.role;
        const teammates = match.players.filter(p => p.alive && p.role === role);
        const proposals = match.nightVotes[role] || {};
        const proposals2 = role === 'gunda' ? (match.nightVotes.gunda2 || {}) : {};
        const isDoubleStrike = role === 'gunda' && isDoubleStrikeRound(room.round, match, room.config);
        const isUnanimousNow = role === 'gunda' && isDoubleStrike
            ? Boolean(match.nightResolvedTargets.gunda && match.nightResolvedTargets.gunda2)
            : Boolean(match.nightResolvedTargets[role]);
        const myPick2Id = role === 'gunda' ? (proposals2[viewerId] || null) : null;
        myFactionNight = {
            role,
            teammateIds: teammates.map(t => t.id),
            proposals,
            proposals2,
            isDoubleStrike,
            myPickId: proposals[viewerId] || null,
            myPick2Id,
            unanimousTargetId: match.nightResolvedTargets[role] || null,
            unanimousTarget2Id: role === 'gunda' ? (match.nightResolvedTargets.gunda2 || null) : null,
            isUnanimous: isUnanimousNow,
            usedTraitSwap: !!viewer.usedTraitSwap,
            lastTraitSwapResult: (match.gundaSwapResults && match.gundaSwapResults[viewerId]) || null,
            usedWeaponSwap: !!viewer.usedWeaponSwap,
            lastWeaponSwapResult: (match.gundaWeaponSwapResults && match.gundaWeaponSwapResults[viewerId]) || null,
            swapDecided: !!(match.gundaSwapDecided && match.gundaSwapDecided[viewerId]),
            isGundaAbilityHolder: role === 'gunda' && match.gundaAbilityHolderId === viewerId,
            gundaAbilityHolderId: role === 'gunda' ? match.gundaAbilityHolderId : null,
            isGundaReverseScanner: role === 'gunda' && match.gundaReverseScannerId === viewerId,
            gundaReverseScannerId: role === 'gunda' ? match.gundaReverseScannerId : null,
            usedJammer: role === 'gunda' ? !!match.usedJammer : false,
            jammedRound: role === 'gunda' ? (match.jammedRound || 0) : 0,
            reverseScanNextRound: role === 'gunda' ? (match.reverseScanNextRound || 2) : 2,
            reverseScanHistory: role === 'gunda' ? (match.reverseScanHistory || []) : [],
            gundaReverseScanThisNightBy: role === 'gunda' ? (match.gundaReverseScanThisNightBy || null) : null,
            gundaSwappedThisNight: role === 'gunda' ? !!(match.gundaSwappedThisNight && match.gundaSwappedThisNight[viewerId]) : false,
            lastReverseScanResult: role === 'gunda' ? (match.gundaLastReverseScanResult || null) : null,
            medicSaveCount: role === 'medic' ? (match.medicSaveCount || 0) : 0,
            aliveGundasCount,
            godModeActivated: !!match.godModeActivated,
            godModeExposedGundaId: role === 'medic' ? (match.godModeExposedGundaId || null) : null,
            lastSavedId: role === 'medic' ? match.lastSavedId : null
        };
    }

    const alivePlayers = match.players.filter(p => p.alive);
    const lockedVoterIds = alivePlayers.filter(p => Boolean(match.lockedVotes[p.id])).map(p => p.id);
    const itemVotedIds = alivePlayers
        .filter(p => ['citizen', 'detective', 'medic'].includes(p.role) && Boolean(match.itemVotes[p.id]))
        .map(p => p.id);

    return {
        ...base,
        match: {
            round: room.round,
            coverings: match.coverings,
            itemVoteCountdown: match.itemVoteCountdown,
            itemVoteBonusBank: match.itemVoteBonusBank,
            itemVoteDoneRound: match.itemVoteDoneRound,
            clues: match.clues,
            morningIcon: match.morningIcon,
            morningText: match.morningText,
            me: viewer ? {
                id: viewer.id,
                name: viewer.name,
                avatarEmoji: viewer.avatarEmoji || '🦊',
                role: viewer.role,
                pickedCardIndex: viewer.pickedCardIndex ?? null,
                alive: viewer.alive,
                weapon: viewer.weapon,
                avatar: viewer.avatar,
                isBald: viewer.isBald,
                traits: viewer.traits,
                usedTraitSwap: !!viewer.usedTraitSwap,
                usedWeaponSwap: !!viewer.usedWeaponSwap
            } : null,
            roleDeckEnabled: !!match.roleDeckEnabled,
            rolePickFinishing: !!match.rolePickFinishing,
            roleDeck: Array.isArray(match.roleDeck) ? match.roleDeck.map(slot => {
                const claimer = slot.claimedBy ? match.players.find(p => p.id === slot.claimedBy) : null;
                return {
                    index: slot.index,
                    claimed: slot.claimedBy !== null,
                    claimedBy: slot.claimedBy,
                    claimedByName: claimer ? claimer.name : null,
                    claimedByEmoji: claimer ? (claimer.avatarEmoji || '🦊') : null,
                    isMine: slot.claimedBy === viewerId,
                    // Never expose unpicked or another player's secret card role before gameover
                    role: (slot.claimedBy === viewerId || isGameOver) ? slot.role : null
                };
            }) : [],
            knownGundaIds: (!isRolePickPhase && (isGundaViewer || isGameOver))
                ? match.players.filter(p => p.role === 'gunda').map(p => p.id)
                : [],
            partyTeammates: (!isRolePickPhase && viewer && ['gunda', 'detective', 'medic'].includes(viewer.role))
                ? match.players.filter(p => p.role === viewer.role && p.id !== viewerId).map(p => ({ id: p.id, name: p.name, alive: p.alive }))
                : [],
            detectiveHistory: isDetectiveViewer ? (match.detectiveHistory || []) : [],
            detectiveLatestInspection: isDetectiveViewer ? (match.detectiveLatestInspection || null) : null,
            detectiveJammedRounds: isDetectiveViewer ? (match.detectiveJammedRounds || []) : [],
            doubleStrikeRound: isDoubleStrikeRound(room.round, match, room.config),
            abilities: {
                enabled: room.config?.abilities || computeRecommendedAbilities({ totalPlayers: match.players.length, gundaCount: room.config?.gundaCount, detectiveCount: room.config?.detectiveCount, medicCount: room.config?.medicCount }),
                gunda: isGundaViewer ? {
                    shapeshiftEnabled: isAbilityEnabled(room.config, 'shapeshift'),
                    jammerEnabled: isAbilityEnabled(room.config, 'jammer'),
                    reverseScanEnabled: isAbilityEnabled(room.config, 'reverseScan'),
                    abilityHolderId: match.gundaAbilityHolderId || null,
                    reverseScannerId: match.gundaReverseScannerId || null,
                    usedJammer: !!match.usedJammer,
                    jammedRound: match.jammedRound || 0,
                    reverseScanNextRound: match.reverseScanNextRound || 2,
                    reverseScanHistory: match.reverseScanHistory || [],
                    doubleStrikeRound: isDoubleStrikeRound(room.round, match, room.config)
                } : null,
                godMode: {
                    enabled: isAbilityEnabled(room.config, 'medicGodMode'),
                    activated: !!match.godModeActivated,
                    noticeRound: match.godModeNoticeRound || 0,
                    saveCount: isMedicViewer ? (match.medicSaveCount || 0) : null,
                    aliveGundasCount,
                    exposedGundaId: isMedicViewer ? (match.godModeExposedGundaId || null) : null
                },
                citizen: {
                    enabled: isAbilityEnabled(room.config, 'citizenDoubleVote'),
                    doubleVoteUsedRound: match.doubleVoteUsedRound || 0,
                    roundDoubleVote: (
                        match.roundDoubleVote &&
                        (
                            ['vote_result', 'exec_impact', 'gunda_killed', 'innocent_executed', 'item_accel', 'gameover'].includes(room.phase) ||
                            (viewer && match.roundDoubleVote.voterId === viewer.id)
                        )
                    ) ? match.roundDoubleVote : null,
                    myUsedDoubleVote: !!(viewer && viewer.usedDoubleVote)
                }
            },
            citizenNight: (() => {
                if (!viewer || !viewer.alive || viewer.role !== 'citizen' || room.phase !== 'night_actions') return null;
                if (!isAbilityEnabled(room.config, 'citizenPuzzle') || !match.citizenNight) return null;
                const cn = match.citizenNight;
                const puz = cn.puzzles?.[viewer.id];
                if (!puz) return null;
                const targets = getCitizenPuzzleTargetPlayers(room);
                const deadList = match.players
                    .filter(p => !p.alive)
                    .map(p => ({ id: p.id, name: p.name, avatarEmoji: p.avatarEmoji || '🦊' }));
                return {
                    puzzleType: cn.puzzleType,
                    allSolved: !!cn.allSolved,
                    allVoted: !!cn.allVoted,
                    solvedCount: targets.filter(t => Boolean(cn.puzzles[t.id]?.solved)).length,
                    totalCitizens: targets.length,
                    votedCount: targets.filter(t => Boolean(cn.votes[t.id])).length,
                    myVote: cn.votes[viewer.id] || null,
                    remainingCoverings: getRemainingCoverings(match.coverings),
                    deadPlayers: deadList,
                    canRevive: deadList.length >= 2,
                    myPuzzle: puz.type === 'codebreaker'
                        ? {
                            type: 'codebreaker',
                            guesses: puz.guesses || [],
                            maxAttempts: puz.maxAttempts || 5,
                            solved: !!puz.solved,
                            lastResetNotice: puz.lastResetNotice || '',
                            solvedCode: puz.solved ? puz.secret : null
                        }
                        : {
                            type: 'fusebox',
                            cells: puz.cells || [],
                            litIndices: puz.litIndices || [],
                            solved: !!puz.solved
                        }
                };
            })(),
            players: sanitizedPlayers,
            night: myFactionNight,
            readyPlayerIds: Object.keys(match.readyMap || {}).filter(id => Boolean(match.readyMap[id])),
            itemVote: {
                votedTownIds: itemVotedIds,
                myVoteKey: match.itemVotes[viewerId] || null,
                lastResult: match.lastItemVoteResult || null
            },
            discussion: {
                lockedVoterIds,
                myLockedChoice: match.lockedVotes[viewerId] || null,
                lastVoteResult: match.lastVoteResult || null,
                roundDoubleVote: (
                    match.roundDoubleVote &&
                    (
                        ['vote_result', 'exec_impact', 'gunda_killed', 'innocent_executed', 'item_accel', 'gameover'].includes(room.phase) ||
                        (viewer && match.roundDoubleVote.voterId === viewer.id)
                    )
                ) ? match.roundDoubleVote : null
            },
            morningReveal: match.lastMorningEvents || null,
            gameover: match.gameover || null,
            chat: {
                aliveMessages: match.aliveChat || [],
                deadMessages: ((viewer && !viewer.alive) || isGameOver) ? (match.deadChat || []) : [],
                teamMessages: (isAbilityEnabled(room.config, 'factionChat') && viewer && viewer.alive && !isRolePickPhase && ['gunda', 'detective', 'medic'].includes(viewer.role) && !isGameOver)
                    ? ((match.factionChat && match.factionChat[viewer.role]) || [])
                    : [],
                teamRole: (isAbilityEnabled(room.config, 'factionChat') && viewer && viewer.alive && !isRolePickPhase && ['gunda', 'detective', 'medic'].includes(viewer.role) && !isGameOver)
                    ? viewer.role
                    : null,
                isDeadOnly: !!(viewer && !viewer.alive && !isGameOver)
            }
        }
    };
}

function sendToPlayer(roomCode, playerId, payloadObj) {
    const byPlayer = roomSockets.get(roomCode);
    if (!byPlayer) return;
    const wsSet = byPlayer.get(playerId);
    if (!wsSet) return;
    const data = JSON.stringify(payloadObj);
    for (const ws of wsSet) {
        if (ws.readyState === 1) ws.send(data);
    }
}

function broadcastChatMessage(room, entry) {
    if (!room || !entry) return;
    const byPlayer = roomSockets.get(room.roomCode);
    if (!byPlayer) return;
    const payload = JSON.stringify({ type: 'chat_message', message: entry });
    for (const [playerId, wsSet] of byPlayer.entries()) {
        if (room.status === 'active' && room.match) {
            const target = room.match.players.find(p => p.id === playerId);
            if (entry.channel === 'dead') {
                if (!target || target.alive) continue;
            } else if (entry.channel === 'team') {
                if (!target || !target.alive || target.role !== entry.faction) continue;
            }
        }
        for (const ws of wsSet) {
            if (ws.readyState === 1) ws.send(payload);
        }
    }
    db.saveRoom(room).catch(err => console.error('[chat] persist error:', err));
}

function broadcastRoom(room) {
    if (!room) return;
    const byPlayer = roomSockets.get(room.roomCode);
    if (byPlayer) {
        for (const [playerId, wsSet] of byPlayer.entries()) {
            const payload = JSON.stringify({
                type: 'state',
                data: buildSanitizedView(room, playerId)
            });
            for (const ws of wsSet) {
                if (ws.readyState === 1) {
                    ws.send(payload);
                }
            }
        }
    }
    db.saveRoom(room).catch(err => console.error('[room] persist error:', err));
    scheduleBotActions(room);
}

function scheduleBotActions(room) {
    if (!room || !room.config || !room.config.botMode || !room.match) return;
    if (room.phase === 'lobby' || room.phase === 'gameover') return;
    const prev = botTimers.get(room.roomCode);
    if (prev) clearTimeout(prev);

    const roleDeckClaimedCount = (room.phase === 'role_pick' && Array.isArray(room.match.roleDeck))
        ? room.match.roleDeck.filter(c => c.claimedBy !== null).length
        : 0;
    const rawDelayMs = room.phase === 'role_pick'
        ? (roleDeckClaimedCount === 0 ? 4000 : 1600)
        : room.phase === 'briefing'
            ? 7500
            : (['vote_result', 'detective_inspect', 'morning_weapon_clue', 'morning_trait_clue'].includes(room.phase)
                ? 4200
                : (['night_actions', 'item_vote', 'discussion'].includes(room.phase) ? 3500 : 2800));
    const delayMs = activeTimerScale < 1 ? Math.max(15, Math.round(rawDelayMs * activeTimerScale)) : rawDelayMs;
    const tid = setTimeout(() => {
        botTimers.delete(room.roomCode);
        const live = rooms.get(room.roomCode);
        if (!live || !live.match || !live.config?.botMode) return;
        runBotTurn(live);
    }, delayMs);
    botTimers.set(room.roomCode, tid);
}

function runBotTurn(room) {
    const match = room.match;
    if (!match) return;
    const bots = match.players.filter(p => p.isBot);
    if (!bots.length) return;
    const aliveBots = bots.filter(b => b.alive);
    const connectedHumans = match.players.filter(p => !p.isBot && isPlayerConnected(room.roomCode, p.id));
    const aliveConnectedHumans = connectedHumans.filter(p => p.alive);

    if (room.phase === 'role_pick') {
        if (match.rolePickFinishing) return;
        const unpickedBots = bots.filter(b => !b.role);
        const unpickedHumans = connectedHumans.filter(h => !h.role);
        const unclaimedSlots = (match.roleDeck || []).filter(c => c.claimedBy === null);
        // Leave enough unclaimed cards for all unpicked connected humans while bots slowly draw
        if (unpickedBots.length > 0 && unclaimedSlots.length > unpickedHumans.length) {
            const bot = unpickedBots[0];
            const slot = pickRandom(unclaimedSlots);
            if (slot) {
                claimRoleCard(room, bot.id, slot.index);
            }
            checkRolePickCompletion(room);
        }
        return;
    }

    if (room.phase === 'briefing') {
        let changed = false;
        bots.forEach(b => {
            if (!match.readyMap[b.id]) {
                match.readyMap[b.id] = true;
                changed = true;
            }
        });
        const allHumansReady = connectedHumans.every(h => !!match.readyMap[h.id]);
        if (allHumansReady) {
            enterCoverUpPhase(room);
        } else if (changed) {
            broadcastRoom(room);
        }
        return;
    }

    if (room.phase === 'item_vote') {
        const remaining = getRemainingCoverings(match.coverings);
        if (!remaining.length) return;
        let changed = false;
        aliveBots.filter(b => ['citizen', 'detective', 'medic'].includes(b.role)).forEach(b => {
            if (!match.itemVotes[b.id]) {
                match.itemVotes[b.id] = pickRandom(remaining);
                changed = true;
            }
        });
        const aliveTown = match.players.filter(p => p.alive && ['citizen', 'detective', 'medic'].includes(p.role));
        if (aliveTown.length > 0 && aliveTown.every(p => Boolean(match.itemVotes[p.id]))) {
            resolveItemVote(room);
        } else if (changed) {
            broadcastRoom(room);
        }
        return;
    }

    if (room.phase === 'night_actions') {
        let changed = false;
        let needDelayedSuggestion = false;
        const elapsedMs = Date.now() - (room.phaseStartedAt || Date.now());
        ['gunda', 'detective', 'medic'].forEach(role => {
            const roleBots = aliveBots.filter(b => b.role === role);
            if (!roleBots.length) return;
            const roleHumans = match.players.filter(p => p.alive && !p.isBot && p.role === role && isPlayerConnected(room.roomCode, p.id));
            const eligible = getEligibleNightTargets(match, role);
            if (!eligible.length) return;

            if (role === 'gunda' && isDoubleStrikeRound(room.round, match, room.config)) {
                if (!match.nightVotes.gunda) match.nightVotes.gunda = {};
                if (!match.nightVotes.gunda2) match.nightVotes.gunda2 = {};
                let pick1 = null;
                let pick2 = null;
                if (roleHumans.length > 0) {
                    const humanPairs = roleHumans
                        .map(h => [match.nightVotes.gunda?.[h.id], match.nightVotes.gunda2?.[h.id]])
                        .filter(([a, b]) => a && b && a !== b && eligible.some(e => e.id === a) && eligible.some(e => e.id === b));
                    if (humanPairs.length === roleHumans.length && new Set(humanPairs.map(pr => [...pr].sort().join('|'))).size === 1) {
                        [pick1, pick2] = humanPairs[0];
                    } else if (humanPairs.length === 0 && elapsedMs >= 4500) {
                        const existing1 = roleBots.map(b => match.nightVotes.gunda?.[b.id]).find(v => eligible.some(e => e.id === v));
                        const existing2 = roleBots.map(b => match.nightVotes.gunda2?.[b.id]).find(v => v && v !== existing1 && eligible.some(e => e.id === v));
                        pick1 = existing1 || pickRandom(eligible).id;
                        const rest = eligible.filter(e => e.id !== pick1);
                        pick2 = existing2 || (rest.length ? pickRandom(rest).id : null);
                    } else {
                        if (humanPairs.length === 0 && elapsedMs < 4500) needDelayedSuggestion = true;
                        return;
                    }
                } else {
                    const existing1 = roleBots.map(b => match.nightVotes.gunda?.[b.id]).find(v => eligible.some(e => e.id === v));
                    const existing2 = roleBots.map(b => match.nightVotes.gunda2?.[b.id]).find(v => v && v !== existing1 && eligible.some(e => e.id === v));
                    pick1 = existing1 || pickRandom(eligible).id;
                    const rest = eligible.filter(e => e.id !== pick1);
                    pick2 = existing2 || (rest.length ? pickRandom(rest).id : null);
                }
                if (pick1 && pick2) {
                    roleBots.forEach(b => {
                        if (match.nightVotes.gunda[b.id] !== pick1) { match.nightVotes.gunda[b.id] = pick1; changed = true; }
                        if (match.nightVotes.gunda2[b.id] !== pick2) { match.nightVotes.gunda2[b.id] = pick2; changed = true; }
                    });
                    if (resolveFactionNightUnanimity(room, 'gunda')) changed = true;
                }
                return;
            }

            let targetId = null;
            if (roleHumans.length > 0) {
                const humanVotes = roleHumans.map(h => match.nightVotes[role]?.[h.id]).filter(v => v && eligible.some(e => e.id === v));
                if (humanVotes.length === roleHumans.length && new Set(humanVotes).size === 1) {
                    // All connected human partners agreed on a target -> bot partners lock in right with them
                    targetId = humanVotes[0];
                } else if (humanVotes.length === 0 && elapsedMs >= 4500) {
                    // Human partner hasn't picked yet -> bot gently proposes a candidate while still yielding if human picks later
                    const existingBotVote = roleBots.map(b => match.nightVotes[role]?.[b.id]).find(v => eligible.some(e => e.id === v));
                    targetId = existingBotVote || pickRandom(eligible).id;
                } else {
                    if (humanVotes.length === 0 && elapsedMs < 4500) needDelayedSuggestion = true;
                    return;
                }
            } else {
                const existingBotVote = roleBots.map(b => match.nightVotes[role]?.[b.id]).find(v => eligible.some(e => e.id === v));
                targetId = existingBotVote || pickRandom(eligible).id;
            }

            if (!match.nightVotes[role]) match.nightVotes[role] = {};
            roleBots.forEach(b => {
                if (match.nightVotes[role][b.id] !== targetId) {
                    match.nightVotes[role][b.id] = targetId;
                    changed = true;
                }
            });
            if (resolveFactionNightUnanimity(room, role)) changed = true;
        });

        // Gunda bots finalize optional power-up once target is locked
        if (match.nightResolvedTargets.gunda) {
            aliveBots.filter(b => b.role === 'gunda').forEach(b => {
                if (!match.gundaSwapDecided[b.id]) {
                    match.gundaSwapDecided[b.id] = true;
                    changed = true;
                }
            });
        }
        if (changed) broadcastRoom(room);
        else if (needDelayedSuggestion && !botTimers.has(room.roomCode)) {
            const suggestDelay = activeTimerScale < 1 ? Math.max(20, Math.round(4600 * activeTimerScale)) : 4600;
            const bt = setTimeout(() => {
                botTimers.delete(room.roomCode);
                const live = rooms.get(room.roomCode);
                if (live) runBotTurn(live);
            }, suggestDelay);
            botTimers.set(room.roomCode, bt);
        }
        checkNightFactionsComplete(room);
        return;
    }

    if (room.phase === 'detective_inspect' && aliveConnectedHumans.filter(p => p.role === 'detective').length === 0) {
        advanceFromDetectiveInspect(room);
        return;
    }
    if (room.phase === 'morning_weapon_clue' && aliveConnectedHumans.length === 0) {
        advanceFromWeaponClue(room);
        return;
    }
    if (room.phase === 'morning_trait_clue' && aliveConnectedHumans.length === 0) {
        advanceAfterMorningClues(room);
        return;
    }
    if (room.phase === 'morning_citizen_reward' && aliveConnectedHumans.length === 0) {
        enterDiscussionPhase(room);
        return;
    }
    if (room.phase === 'vote_result' && aliveConnectedHumans.length === 0) {
        enterNightfallPhase(room);
        return;
    }

    if (room.phase === 'discussion') {
        const humansReady = aliveConnectedHumans.every(h => Boolean(match.lockedVotes[h.id]));
        if (!humansReady) return;
        const aliveAll = match.players.filter(p => p.alive);
        let changed = false;
        aliveBots.forEach(b => {
            if (match.lockedVotes[b.id]) return;
            let pool = aliveAll.filter(p => p.id !== b.id && !(b.role === 'gunda' && p.role === 'gunda'));
            if (!pool.length) pool = aliveAll.filter(p => p.id !== b.id);
            const choice = pool.length ? pickRandom(pool).id : 'abstain';
            match.lockedVotes[b.id] = choice;
            changed = true;
        });
        if (aliveAll.every(p => Boolean(match.lockedVotes[p.id]))) {
            resolveDiscussionVotes(room);
        } else if (changed) {
            broadcastRoom(room);
        }
    }
}

function broadcastToast(room, message, tone = 'info') {
    const byPlayer = roomSockets.get(room.roomCode);
    if (!byPlayer) return;
    const payload = JSON.stringify({ type: 'toast', message, tone });
    for (const wsSet of byPlayer.values()) {
        for (const ws of wsSet) {
            if (ws.readyState === 1) ws.send(payload);
        }
    }
}

function startMatchInRoom(room, opts = {}) {
    if (room?.config) {
        room.config = normalizeConfig(room.config, (room.lobby || []).length);
    }
    const check = validateRoomStart(room);
    if (!check.ok) return { error: check.reason };

    const cfg = room.config;
    if (cfg.hostPickGundas && !opts.bypassHostAssign) {
        clearRoomTimer(room.roomCode);
        room.status = 'active';
        room.locked = true;
        room.phase = 'host_assign';
        room.phaseStartedAt = Date.now();
        room.phaseEndsAt = null;
        broadcastRoom(room);
        return { ok: true, awaitingHostAssign: true };
    }

    const forcedGundaSet = Array.isArray(opts.forcedGundaIds) && opts.forcedGundaIds.length === cfg.gundaCount
        ? new Set(opts.forcedGundaIds)
        : null;

    let shuffledRoles;
    let roleDeckEnabled;
    if (forcedGundaSet) {
        const remainingPool = [];
        for (let i = 0; i < cfg.detectiveCount; i++) remainingPool.push('detective');
        for (let i = 0; i < cfg.medicCount; i++) remainingPool.push('medic');
        while (remainingPool.length < Math.max(0, room.lobby.length - forcedGundaSet.size)) {
            remainingPool.push('citizen');
        }
        const shuffledRest = shuffle(remainingPool);
        let restIdx = 0;
        shuffledRoles = room.lobby.map(member => forcedGundaSet.has(member.id) ? 'gunda' : (shuffledRest[restIdx++] || 'citizen'));
        roleDeckEnabled = false;
    } else {
        const rolesPool = [];
        for (let i = 0; i < cfg.gundaCount; i++) rolesPool.push('gunda');
        for (let i = 0; i < cfg.detectiveCount; i++) rolesPool.push('detective');
        for (let i = 0; i < cfg.medicCount; i++) rolesPool.push('medic');
        while (rolesPool.length < room.lobby.length) rolesPool.push('citizen');
        shuffledRoles = shuffle(rolesPool);

        const humanCount = room.lobby.filter(m => !m.isBot).length;
        const hasFixedSoloRole = humanCount === 1 && cfg.botMode && cfg.humanRole && cfg.humanRole !== 'random';
        roleDeckEnabled = !hasFixedSoloRole;
        if (hasFixedSoloRole) {
            const soleHumanIdx = room.lobby.findIndex(m => !m.isBot);
            const matchRoleIdx = shuffledRoles.indexOf(cfg.humanRole);
            if (soleHumanIdx !== -1 && matchRoleIdx !== -1) {
                const tmp = shuffledRoles[soleHumanIdx];
                shuffledRoles[soleHumanIdx] = shuffledRoles[matchRoleIdx];
                shuffledRoles[matchRoleIdx] = tmp;
            }
        }
    }

    const total = room.lobby.length;

    // Helper: distribute options across `total` players so NO single-owner traits exist
    // and at least 3 characteristics across Hair/Eyes/Beard are duplicated for medium-difficulty deduction.
    function buildBalancedPool(options, desiredDistinct) {
        const distinctCount = Math.max(2, Math.min(options.length, desiredDistinct));
        const chosen = shuffle(options).slice(0, distinctCount);
        const pool = [];
        for (let i = 0; i < total; i++) {
            pool.push(chosen[i % chosen.length]);
        }
        return shuffle(pool);
    }

    // Weapons: floor(total / 3) (min 2) ensures at least 3 players share the same weapon on 6-12 players,
    // and guarantee both Blunt Object and Explosive Weapon categories appear in every match.
    const desiredWeaponDistinct = total <= 4 ? 2 : Math.max(2, Math.min(WEAPONS.length, Math.floor(total / 3)));
    const bluntPicked = pickRandom(WEAPONS.filter(w => w.categoryKey === 'blunt'));
    const expPicked = pickRandom(WEAPONS.filter(w => w.categoryKey === 'explosive'));
    const chosenWeapons = [bluntPicked, expPicked];
    if (desiredWeaponDistinct > 2) {
        const rest = shuffle(WEAPONS.filter(w => w.key !== bluntPicked.key && w.key !== expPicked.key));
        chosenWeapons.push(...rest.slice(0, desiredWeaponDistinct - 2));
    }
    const weaponPoolRaw = [];
    for (let i = 0; i < total; i++) {
        weaponPoolRaw.push(chosenWeapons[i % chosenWeapons.length]);
    }
    const weaponPool = shuffle(weaponPoolRaw);

    // Characteristics: cap distinct values so every chosen Hair, Eye Color, and Beard has >= 2 owners
    // (giving >= 6 duplicated traits across all 3 categories on 4+ players, scaling smoothly to 12 players)
    const hairDistinct = total <= 6 ? 2 : Math.min(HAIR_OPTIONS.length, Math.floor(total / 3) + 1);
    const eyeDistinct = total <= 6 ? 2 : Math.min(EYE_COLORS.length, Math.floor(total / 3) + 1);
    const beardDistinct = total <= 6 ? 2 : Math.min(BEARDS.length, Math.floor(total / 3) + 1);

    let hairPool = buildBalancedPool(HAIR_OPTIONS, hairDistinct);
    let eyePool = buildBalancedPool(EYE_COLORS, eyeDistinct);
    let beardPool = buildBalancedPool(BEARDS, beardDistinct);

    // Ensure every Gunda shares each trait AND weapon with at least one non-Gunda player
    // so a single clue narrows suspects instead of instantly exposing a Gunda on Round 1.
    function ensureTownCover(pool, keyFn, roles) {
        const gundaIndices = [];
        const townIndices = [];
        roles.forEach((r, idx) => {
            if (r === 'gunda') gundaIndices.push(idx);
            else townIndices.push(idx);
        });
        if (!townIndices.length || !gundaIndices.length) return pool;

        for (let attempt = 0; attempt < 8; attempt++) {
            const townKeys = new Set(townIndices.map(idx => keyFn(pool[idx])));
            const missingIdx = gundaIndices.find(idx => !townKeys.has(keyFn(pool[idx])));
            if (missingIdx === undefined) return pool;
            // Pick a town player whose current value appears most frequently among town
            const counts = {};
            townIndices.forEach(idx => {
                const k = keyFn(pool[idx]);
                counts[k] = (counts[k] || 0) + 1;
            });
            const swapTownIdx = townIndices.find(idx => counts[keyFn(pool[idx])] >= 2) ?? townIndices[0];
            const tmp = pool[missingIdx];
            pool[missingIdx] = pool[swapTownIdx];
            pool[swapTownIdx] = tmp;
        }
        return pool;
    }

    if (!roleDeckEnabled) {
        ensureTownCover(weaponPool, w => w.key, shuffledRoles);
        ensureTownCover(hairPool, h => h.key, shuffledRoles);
        ensureTownCover(eyePool, e => e.key, shuffledRoles);
        ensureTownCover(beardPool, b => b.key, shuffledRoles);
    }

    const roleDeck = roleDeckEnabled
        ? shuffledRoles.map((role, index) => ({
            index,
            role,
            claimedBy: null,
            claimedAt: null
        }))
        : [];

    const players = room.lobby.map((member, i) => {
        const hairOpt = hairPool[i];
        const eyeOpt = eyePool[i];
        const beardOpt = beardPool[i];
        const isBald = !!hairOpt.bald;
        const p = {
            id: member.id,
            name: member.name,
            avatarEmoji: member.avatarEmoji || pickUniquePlayerIcon(room.lobby),
            isBot: !!member.isBot,
            role: roleDeckEnabled ? null : shuffledRoles[i],
            pickedCardIndex: null,
            alive: true,
            revealedRolePublic: false,
            weapon: weaponPool[i],
            isBald,
            hairKey: hairOpt.key,
            eyeKey: eyeOpt.key,
            beardKey: beardOpt.key,
            usedTraitSwap: false,
            usedWeaponSwap: false,
            usedDoubleVote: false,
            avatar: {
                shirt: SHIRTS[i % SHIRTS.length],
                pants: PANTS[i % PANTS.length],
                isBald,
                hairColor: hairOpt.hex || '#18181b',
                hairLabel: hairOpt.label,
                eyeColor: eyeOpt.hex,
                eyeLabel: eyeOpt.label,
                beard: beardOpt.key,
                beardLabel: beardOpt.label
            }
        };
        p.traits = getPlayerTraits(p);
        return p;
    });

    room.status = 'active';
    room.locked = true;
    room.round = 1;
    room.match = {
        players,
        roleDeckEnabled,
        roleDeck,
        rolePickFinishing: false,
        coverings: { hat: true, sunglasses: true, mask: true },
        itemVoteCountdown: cfg.disguiseVoteIntervalRounds || 2,
        itemVoteBonusBank: 0,
        itemVoteDoneRound: 0,
        clues: [],
        roundKillSummaries: {},
        usedKillStoryIds: [],
        usedSaveStoryIds: [],
        usedQuietStoryIds: [],
        detectiveHistory: [],
        detectiveLatestInspection: null,
        detectiveJammedRounds: [],
        lastSavedId: null,
        medicSaveCount: 0,
        godModeActivated: false,
        godModeRound: 0,
        godModeExposedGundaId: null,
        godModeNoticeRound: 0,
        gundaAbilityHolderId: null,
        gundaReverseScannerId: null,
        usedJammer: false,
        jammedRound: 0,
        reverseScanNextRound: 2,
        reverseScanHistory: [],
        gundaSwappedThisNight: {},
        gundaReverseScanThisNightBy: null,
        gundaLastReverseScanResult: null,
        doubleVoteUsedRound: 0,
        roundDoubleVote: null,
        nightVotes: { gunda: {}, gunda2: {}, detective: {}, medic: {} },
        nightResolvedTargets: { gunda: null, gunda2: null, detective: null, medic: null },
        nightTimeoutPicked: { gunda: false, detective: false, medic: false },
        gundaSwapResults: {},
        gundaWeaponSwapResults: {},
        gundaSwapDecided: {},
        itemVotes: {},
        lastItemVoteResult: null,
        lockedVotes: {},
        lastVoteResult: null,
        lastMorningEvents: null,
        readyMap: {},
        morningIcon: '💀',
        morningText: '',
        aliveChat: [],
        deadChat: [],
        factionChat: { gunda: [], detective: [], medic: [] },
        gameover: null
    };
    if (!roleDeckEnabled) {
        assignFactionSpecialists(room.match);
    }

    room.phase = 'intro';
    schedulePhaseTimer(room, 7300, (r) => r.match?.roleDeckEnabled ? enterRolePickPhase(r) : enterBriefingPhase(r));
    broadcastRoom(room);
    return { ok: true };
}

function getRoleQuotaLimit(room, roleKey) {
    const cfg = room.config || {};
    const total = room.match?.players?.length || 0;
    if (roleKey === 'gunda') return Number(cfg.gundaCount || 0);
    if (roleKey === 'detective') return Number(cfg.detectiveCount || 0);
    if (roleKey === 'medic') return Number(cfg.medicCount || 0);
    return Math.max(0, total - Number(cfg.gundaCount || 0) - Number(cfg.detectiveCount || 0) - Number(cfg.medicCount || 0));
}

function rebalanceTownCoverForMatch(match) {
    if (!match || !Array.isArray(match.players)) return;
    const gundas = match.players.filter(p => p.role === 'gunda');
    const towns = match.players.filter(p => p.role && p.role !== 'gunda');
    if (!gundas.length || !towns.length) return;

    function ensureAttrCover(getKey, swapFn) {
        for (let attempt = 0; attempt < 8; attempt++) {
            const townKeys = new Set(towns.map(getKey));
            const missingGunda = gundas.find(g => !townKeys.has(getKey(g)));
            if (!missingGunda) return;
            const counts = {};
            towns.forEach(t => {
                const k = getKey(t);
                counts[k] = (counts[k] || 0) + 1;
            });
            const swapTown = towns.find(t => counts[getKey(t)] >= 2) || towns[0];
            swapFn(missingGunda, swapTown);
        }
    }

    ensureAttrCover(p => p.weapon?.key, (a, b) => {
        const tmp = a.weapon;
        a.weapon = b.weapon;
        b.weapon = tmp;
    });
    ensureAttrCover(p => p.hairKey, (a, b) => {
        const tmpKey = a.hairKey, tmpBald = a.isBald;
        const tmpAvBald = a.avatar.isBald, tmpColor = a.avatar.hairColor, tmpLabel = a.avatar.hairLabel;
        a.hairKey = b.hairKey; a.isBald = b.isBald;
        a.avatar.isBald = b.avatar.isBald; a.avatar.hairColor = b.avatar.hairColor; a.avatar.hairLabel = b.avatar.hairLabel;
        b.hairKey = tmpKey; b.isBald = tmpBald;
        b.avatar.isBald = tmpAvBald; b.avatar.hairColor = tmpColor; b.avatar.hairLabel = tmpLabel;
    });
    ensureAttrCover(p => p.eyeKey, (a, b) => {
        const tmpKey = a.eyeKey, tmpColor = a.avatar.eyeColor, tmpLabel = a.avatar.eyeLabel;
        a.eyeKey = b.eyeKey; a.avatar.eyeColor = b.avatar.eyeColor; a.avatar.eyeLabel = b.avatar.eyeLabel;
        b.eyeKey = tmpKey; b.avatar.eyeColor = tmpColor; b.avatar.eyeLabel = tmpLabel;
    });
    ensureAttrCover(p => p.beardKey, (a, b) => {
        const tmpKey = a.beardKey, tmpBeard = a.avatar.beard, tmpLabel = a.avatar.beardLabel;
        a.beardKey = b.beardKey; a.avatar.beard = b.avatar.beard; a.avatar.beardLabel = b.avatar.beardLabel;
        b.beardKey = tmpKey; b.avatar.beard = tmpBeard; b.avatar.beardLabel = tmpLabel;
    });

    match.players.forEach(p => {
        p.traits = getPlayerTraits(p);
    });
}

// Synchronous atomic card claim: Node's single-threaded event loop ensures that if two clients
// request the same slot concurrently, only the first call claims it and allocates that role quota.
function claimRoleCard(room, playerId, cardIndex) {
    if (!room || !room.match || room.phase !== 'role_pick') {
        return { ok: false, reason: 'wrong_phase', error: 'Card picking is not active right now.' };
    }
    const match = room.match;
    if (!match.roleDeckEnabled || !Array.isArray(match.roleDeck)) {
        return { ok: false, reason: 'disabled', error: 'Card picking is disabled for this lobby.' };
    }
    const player = match.players.find(p => p.id === playerId);
    if (!player) {
        return { ok: false, reason: 'not_found', error: 'Player not found in match.' };
    }

    const idx = Number(cardIndex);
    if (!Number.isInteger(idx) || idx < 0 || idx >= match.roleDeck.length) {
        return { ok: false, reason: 'invalid_index', error: 'Invalid card selected.' };
    }

    // Idempotent guard if this player already picked a card
    const alreadyClaimed = match.roleDeck.find(c => c.claimedBy === playerId);
    if (alreadyClaimed || player.role) {
        return {
            ok: true,
            alreadyPicked: true,
            cardIndex: alreadyClaimed ? alreadyClaimed.index : player.pickedCardIndex,
            role: player.role || alreadyClaimed.role
        };
    }

    const slot = match.roleDeck[idx];
    if (!slot || slot.claimedBy !== null) {
        const owner = slot?.claimedBy ? match.players.find(p => p.id === slot.claimedBy) : null;
        return {
            ok: false,
            reason: 'taken',
            cardIndex: idx,
            claimedByName: owner ? owner.name : null,
            error: owner ? `${owner.name} just grabbed that card — pick another!` : 'Card already taken — pick another!'
        };
    }

    const quotaLimit = getRoleQuotaLimit(room, slot.role);
    const currentRoleCount = match.players.filter(p => p.role === slot.role).length;
    if (currentRoleCount >= quotaLimit) {
        return {
            ok: false,
            reason: 'quota_full',
            cardIndex: idx,
            error: 'No space left for that role — pick another card!'
        };
    }

    slot.claimedBy = playerId;
    slot.claimedAt = Date.now();
    player.role = slot.role;
    player.pickedCardIndex = idx;
    return { ok: true, alreadyPicked: false, cardIndex: idx, role: slot.role };
}

function assignRemainingRoleCards(room) {
    if (!room || !room.match || !Array.isArray(room.match.roleDeck)) return;
    const match = room.match;
    const unclaimed = shuffle(match.roleDeck.filter(c => c.claimedBy === null));
    match.players.forEach(p => {
        if (p.role) return;
        const slotIdx = unclaimed.findIndex(c => {
            const quotaLimit = getRoleQuotaLimit(room, c.role);
            const currentCount = match.players.filter(pl => pl.role === c.role).length;
            return currentCount < quotaLimit;
        });
        if (slotIdx === -1) return;
        const [slot] = unclaimed.splice(slotIdx, 1);
        slot.claimedBy = p.id;
        slot.claimedAt = Date.now();
        p.role = slot.role;
        p.pickedCardIndex = slot.index;
    });
}

function finalizeRolePickToBriefing(room) {
    if (!room || !room.match || room.phase !== 'role_pick') return;
    assignRemainingRoleCards(room);
    rebalanceTownCoverForMatch(room.match);
    assignFactionSpecialists(room.match);
    room.match.rolePickFinishing = false;
    enterBriefingPhase(room);
}

function checkRolePickCompletion(room) {
    if (!room || !room.match || room.phase !== 'role_pick') return;
    const match = room.match;
    if (match.rolePickFinishing) {
        broadcastRoom(room);
        return;
    }
    const humans = match.players.filter(p => !p.isBot);
    const connectedHumans = humans.filter(h => isPlayerConnected(room.roomCode, h.id));
    const checkHumans = connectedHumans.length ? connectedHumans : humans;
    const allConnectedHumansPicked = checkHumans.every(h => Boolean(h.role));
    const allPlayersPicked = match.players.every(p => Boolean(p.role));

    if (allPlayersPicked) {
        match.rolePickFinishing = true;
        broadcastRoom(room);
        schedulePhaseTimer(room, 1800, finalizeRolePickToBriefing);
        return;
    }

    if (allConnectedHumansPicked) {
        match.rolePickFinishing = true;
        broadcastRoom(room);
        schedulePhaseTimer(room, 1500, finalizeRolePickToBriefing);
        return;
    }

    broadcastRoom(room);
}

function enterRolePickPhase(room) {
    if (!room || !room.match) return;
    if (!room.match.roleDeckEnabled || !Array.isArray(room.match.roleDeck)) {
        enterBriefingPhase(room);
        return;
    }
    room.phase = 'role_pick';
    room.match.readyMap = {};
    room.match.rolePickFinishing = false;
    schedulePhaseTimer(room, 28000, finalizeRolePickToBriefing);
    broadcastRoom(room);
}

function enterBriefingPhase(room) {
    if (!room || !room.match) return;
    room.phase = 'briefing';
    room.match.readyMap = {};
    schedulePhaseTimer(room, 34000, enterCoverUpPhase);
    broadcastRoom(room);
}

function enterCoverUpPhase(room) {
    if (!room || !room.match) return;
    room.phase = 'coverup';
    room.match.readyMap = {};
    schedulePhaseTimer(room, 2350, enterNightfallPhase);
    broadcastRoom(room);
}

const FUSEBOX_PIPE_OPEN_SIDES = {
    I: [
        ['N', 'S'],
        ['E', 'W'],
        ['N', 'S'],
        ['E', 'W']
    ],
    L: [
        ['N', 'E'],
        ['E', 'S'],
        ['S', 'W'],
        ['W', 'N']
    ],
    T: [
        ['N', 'E', 'S'],
        ['E', 'S', 'W'],
        ['S', 'W', 'N'],
        ['W', 'N', 'E']
    ]
};

const FUSEBOX_PATHS_3X3 = [
    [0, 1, 2, 5, 8],
    [0, 3, 6, 7, 8],
    [0, 1, 4, 7, 8],
    [0, 1, 4, 5, 8],
    [0, 3, 4, 7, 8],
    [0, 3, 4, 5, 8]
];

function getCellDir(fromIdx, toIdx) {
    const r1 = Math.floor(fromIdx / 3), c1 = fromIdx % 3;
    const r2 = Math.floor(toIdx / 3), c2 = toIdx % 3;
    if (r2 === r1 - 1 && c2 === c1) return 'N';
    if (r2 === r1 + 1 && c2 === c1) return 'S';
    if (r2 === r1 && c2 === c1 + 1) return 'E';
    if (r2 === r1 && c2 === c1 - 1) return 'W';
    return null;
}

function findPipeShapeAndRot(neededDirs) {
    const needSet = new Set(neededDirs);
    const tryShapes = neededDirs.length === 2 ? ['I', 'L', 'T'] : ['T', 'L', 'I'];
    for (const shape of tryShapes) {
        for (let rot = 0; rot < 4; rot++) {
            const sides = FUSEBOX_PIPE_OPEN_SIDES[shape][rot];
            if (sides.length >= needSet.size && [...needSet].every(d => sides.includes(d))) {
                return { shape, rot };
            }
        }
    }
    return { shape: 'T', rot: 0 };
}

function checkFuseboxFlow(cells) {
    const getSides = (idx) => {
        const c = cells[idx];
        if (!c) return [];
        const tbl = FUSEBOX_PIPE_OPEN_SIDES[c.shape] || FUSEBOX_PIPE_OPEN_SIDES.I;
        return tbl[((c.rot % 4) + 4) % 4];
    };
    const lit = new Set();
    if (getSides(0).includes('N')) {
        const queue = [0];
        lit.add(0);
        while (queue.length) {
            const cur = queue.shift();
            const r = Math.floor(cur / 3), col = cur % 3;
            const curSides = getSides(cur);
            const neighbors = [
                { dir: 'N', opp: 'S', nr: r - 1, nc: col },
                { dir: 'S', opp: 'N', nr: r + 1, nc: col },
                { dir: 'E', opp: 'W', nr: r, nc: col + 1 },
                { dir: 'W', opp: 'E', nr: r, nc: col - 1 }
            ];
            for (const nb of neighbors) {
                if (nb.nr < 0 || nb.nr >= 3 || nb.nc < 0 || nb.nc >= 3) continue;
                if (!curSides.includes(nb.dir)) continue;
                const nIdx = nb.nr * 3 + nb.nc;
                if (lit.has(nIdx)) continue;
                if (getSides(nIdx).includes(nb.opp)) {
                    lit.add(nIdx);
                    queue.push(nIdx);
                }
            }
        }
    }
    const litIndices = Array.from(lit);
    const solved = lit.has(8) && getSides(8).includes('S');
    return { litIndices, solved };
}

function createCitizenCodebreakerPuzzle() {
    const digits = shuffle(['1', '2', '3', '4', '5', '6']).slice(0, 4).join('');
    return {
        type: 'codebreaker',
        secret: digits,
        guesses: [],
        maxAttempts: 5,
        solved: false,
        resets: 0,
        lastResetNotice: ''
    };
}

function evaluateCodebreakerGuess(secret, codeStr) {
    const marks = ['gray', 'gray', 'gray', 'gray'];
    const rem = {};
    for (let i = 0; i < 4; i++) {
        if (codeStr[i] === secret[i]) {
            marks[i] = 'green';
        } else {
            rem[secret[i]] = (rem[secret[i]] || 0) + 1;
        }
    }
    for (let i = 0; i < 4; i++) {
        if (marks[i] === 'green') continue;
        if ((rem[codeStr[i]] || 0) > 0) {
            marks[i] = 'amber';
            rem[codeStr[i]] -= 1;
        }
    }
    return { code: codeStr, marks };
}

function createCitizenFuseboxPuzzle() {
    const pathCells = pickRandom(FUSEBOX_PATHS_3X3) || FUSEBOX_PATHS_3X3[0];
    const pathSet = new Set(pathCells);
    const solvedCells = Array.from({ length: 9 }, (_, i) => {
        const pos = pathCells.indexOf(i);
        if (pos === -1) {
            const shape = pickRandom(['I', 'L', 'T']);
            return { index: i, shape, rot: crypto.randomInt(4) };
        }
        const need = [];
        need.push(pos === 0 ? 'N' : getCellDir(i, pathCells[pos - 1]));
        need.push(pos === pathCells.length - 1 ? 'S' : getCellDir(i, pathCells[pos + 1]));
        const { shape, rot } = findPipeShapeAndRot(need);
        return { index: i, shape, rot };
    });

    let cells = solvedCells.map(c => ({ ...c }));
    for (let attempt = 0; attempt < 25; attempt++) {
        cells = solvedCells.map(c => {
            if (pathSet.has(c.index)) {
                const offset = c.shape === 'I' ? 1 : (1 + crypto.randomInt(3));
                return { ...c, rot: (c.rot + offset) % 4 };
            }
            return { ...c, rot: (c.rot + crypto.randomInt(4)) % 4 };
        });
        if (!checkFuseboxFlow(cells).solved) break;
    }
    if (checkFuseboxFlow(cells).solved) {
        cells[0].rot = (cells[0].rot + 1) % 4;
    }
    const flow = checkFuseboxFlow(cells);
    return {
        type: 'fusebox',
        cells,
        initialRots: cells.map(c => c.rot),
        litIndices: flow.litIndices,
        solved: flow.solved
    };
}

function getCitizenPuzzleTargetPlayers(room) {
    if (!room?.match) return [];
    const aliveHumanCitizens = room.match.players.filter(p => p.alive && p.role === 'citizen' && !p.isBot);
    if (!aliveHumanCitizens.length) return [];
    const connected = aliveHumanCitizens.filter(p => isPlayerConnected(room.roomCode, p.id));
    return connected.length ? connected : aliveHumanCitizens;
}

function updateCitizenCompletionFlags(room) {
    const match = room?.match;
    if (!match || !match.citizenNight) return;
    const cn = match.citizenNight;
    const targets = getCitizenPuzzleTargetPlayers(room);
    if (!targets.length) {
        cn.allSolved = false;
        cn.allVoted = false;
        return;
    }
    cn.allSolved = targets.every(t => Boolean(cn.puzzles[t.id]?.solved));
    cn.allVoted = cn.allSolved && targets.every(t => Boolean(cn.votes[t.id]));
}

function initCitizenNightState(room) {
    const match = room?.match;
    if (!match) return;
    const puzzleType = (room.round % 2 === 1) ? 'codebreaker' : 'fusebox';
    const puzzles = {};
    if (isAbilityEnabled(room.config, 'citizenPuzzle')) {
        match.players.filter(p => p.alive && p.role === 'citizen').forEach(c => {
            puzzles[c.id] = puzzleType === 'codebreaker'
                ? createCitizenCodebreakerPuzzle()
                : createCitizenFuseboxPuzzle();
        });
    }
    match.citizenNight = {
        puzzleType,
        puzzles,
        votes: {},
        allSolved: false,
        allVoted: false,
        anyEngaged: false,
        resolvedReward: null
    };
}

function enterNightfallPhase(room) {
    if (!room || !room.match) return;
    room.phase = 'nightfall';
    const match = room.match;
    match.nightVotes = { gunda: {}, gunda2: {}, detective: {}, medic: {} };
    match.nightResolvedTargets = { gunda: null, gunda2: null, detective: null, medic: null };
    match.nightTimeoutPicked = { gunda: false, detective: false, medic: false };
    match.gundaSwapResults = {};
    match.gundaWeaponSwapResults = {};
    match.gundaSwapDecided = {};
    match.gundaSwappedThisNight = {};
    match.gundaReverseScanThisNightBy = null;
    match.gundaLastReverseScanResult = null;
    match.roundDoubleVote = null;
    match.detectiveLatestInspection = null;
    match.itemVotes = {};
    match.readyMap = {};
    initCitizenNightState(room);

    const needItemVote = match.itemVoteCountdown <= 0 &&
        getRemainingCoverings(match.coverings).length > 0 &&
        match.itemVoteDoneRound !== room.round;

    schedulePhaseTimer(room, 3600, (r) => {
        if (needItemVote) {
            enterItemVotePhase(r);
        } else {
            enterNightActionsPhase(r);
        }
    });
    broadcastRoom(room);
}

function enterItemVotePhase(room) {
    if (!room || !room.match) return;
    const remaining = getRemainingCoverings(room.match.coverings);
    if (!remaining.length) {
        enterNightActionsPhase(room);
        return;
    }
    room.phase = 'item_vote';
    room.match.itemVotes = {};
    const timeoutMs = (room.config.itemVoteTimeoutSec || 45) * 1000;
    schedulePhaseTimer(room, timeoutMs, resolveItemVote);
    broadcastRoom(room);
}

function resolveItemVote(room) {
    if (!room || !room.match || room.phase !== 'item_vote') return;
    const match = room.match;
    const remaining = getRemainingCoverings(match.coverings);
    if (!remaining.length) {
        enterNightActionsPhase(room);
        return;
    }

    const counts = {};
    remaining.forEach(k => { counts[k] = 0; });
    Object.values(match.itemVotes).forEach(k => {
        if (counts[k] !== undefined) counts[k] += 1;
    });

    let maxVotes = -1;
    remaining.forEach(k => {
        if (counts[k] > maxVotes) maxVotes = counts[k];
    });
    const tiedTop = remaining.filter(k => counts[k] === maxVotes);
    const winningKey = pickRandom(tiedTop);

    match.coverings[winningKey] = false;
    match.itemVoteDoneRound = room.round;
    match.itemVoteCountdown = Math.max(1, Math.min(6, parseInt(room.config?.disguiseVoteIntervalRounds, 10) || 2));
    match.itemVoteBonusBank = 0;
    match.lastItemVoteResult = {
        winningKey,
        counts,
        round: room.round
    };

    room.phase = 'item_strip_reveal';
    schedulePhaseTimer(room, 4800, enterNightActionsPhase);
    broadcastRoom(room);
}

function getEligibleNightTargets(match, role) {
    const alive = match.players.filter(p => p.alive);
    if (role === 'gunda') {
        return alive.filter(p => p.role !== 'gunda');
    }
    if (role === 'detective') {
        const inspectedIds = new Set((match.detectiveHistory || []).map(h => h.id));
        const nonDet = alive.filter(p => p.role !== 'detective');
        return nonDet.filter(p => !inspectedIds.has(p.id));
    }
    if (role === 'medic') {
        const notLast = alive.filter(p => p.id !== match.lastSavedId);
        return notLast.length ? notLast : alive;
    }
    return [];
}

function checkNightFactionsComplete(room) {
    if (!room || !room.match || room.phase !== 'night_actions') return;
    const match = room.match;
    const activeRoles = ['gunda', 'detective', 'medic'].filter(role =>
        match.players.some(p => p.alive && p.role === role) &&
        getEligibleNightTargets(match, role).length > 0
    );
    const isGundaUnanimous = isDoubleStrikeRound(room.round, match, room.config)
        ? Boolean(match.nightResolvedTargets.gunda && match.nightResolvedTargets.gunda2)
        : Boolean(match.nightResolvedTargets.gunda);
    const allUnanimous = activeRoles.every(role => role === 'gunda' ? isGundaUnanimous : Boolean(match.nightResolvedTargets[role]));
    if (!allUnanimous) return;

    // Pause up to 25s if any alive Gunda still has Shapeshift / Jammer / Reverse Scan available this night,
    // OR if live Citizens are actively completing their night puzzle/reward vote.
    const pendingSwapGundas = match.players.filter(
        p => p.alive && p.role === 'gunda' && hasUnusedNightGundaOption(match, p, room.round, room.config) && !match.gundaSwapDecided[p.id]
    );
    const citizenTargets = isAbilityEnabled(room.config, 'citizenPuzzle') ? getCitizenPuzzleTargetPlayers(room) : [];
    const cn = match.citizenNight;
    const citizensPending = Boolean(
        cn &&
        citizenTargets.length > 0 &&
        !cn.allVoted &&
        (activeTimerScale === 1 || cn.anyEngaged)
    );
    if (pendingSwapGundas.length === 0 && !citizensPending) {
        resolveNightActions(room);
    } else if (!room.match._swapGraceScheduled) {
        room.match._swapGraceScheduled = true;
        schedulePhaseTimer(room, 25000, resolveNightActions);
        broadcastRoom(room);
    }
}

function enterNightActionsPhase(room) {
    if (!room || !room.match) return;
    const match = room.match;
    match._swapGraceScheduled = false;
    room.phase = 'night_actions';
    const nightMs = (room.config.nightTimeoutSec || 60) * 1000;
    schedulePhaseTimer(room, nightMs, resolveNightActionsOnTimeout);
    broadcastRoom(room);
}

function resolveNightActionsOnTimeout(room) {
    if (!room || !room.match || room.phase !== 'night_actions') return;
    const match = room.match;
    match._swapGraceScheduled = false;
    ['gunda', 'detective', 'medic'].forEach(role => {
        const aliveFaction = match.players.filter(p => p.alive && p.role === role);
        if (!aliveFaction.length) return;
        const eligible = getEligibleNightTargets(match, role);
        if (!eligible.length) return;
        const eligibleIds = new Set(eligible.map(e => e.id));

        if (role === 'gunda' && isDoubleStrikeRound(room.round, match, room.config)) {
            if (!match.nightResolvedTargets.gunda || !match.nightResolvedTargets.gunda2) {
                const human1 = aliveFaction.filter(p => !p.isBot).map(p => match.nightVotes.gunda?.[p.id]).find(v => v && eligibleIds.has(v));
                const any1 = aliveFaction.map(p => match.nightVotes.gunda?.[p.id]).find(v => v && eligibleIds.has(v));
                const firstId = match.nightResolvedTargets.gunda || human1 || any1 || (pickRandom(eligible)?.id || null);

                const human2 = aliveFaction.filter(p => !p.isBot).map(p => match.nightVotes.gunda2?.[p.id]).find(v => v && v !== firstId && eligibleIds.has(v));
                const any2 = aliveFaction.map(p => match.nightVotes.gunda2?.[p.id]).find(v => v && v !== firstId && eligibleIds.has(v));
                const restEligible = eligible.filter(e => e.id !== firstId);
                const secondId = (match.nightResolvedTargets.gunda2 && match.nightResolvedTargets.gunda2 !== firstId)
                    ? match.nightResolvedTargets.gunda2
                    : (human2 || any2 || (restEligible.length ? pickRandom(restEligible).id : null));
                if (firstId) match.nightResolvedTargets.gunda = firstId;
                if (secondId) match.nightResolvedTargets.gunda2 = secondId;
                match.nightTimeoutPicked.gunda = true;
            }
            return;
        }

        if (!match.nightResolvedTargets[role]) {
            const humanVote = aliveFaction
                .filter(p => !p.isBot)
                .map(p => match.nightVotes[role]?.[p.id])
                .find(v => v && eligibleIds.has(v));
            const anyVote = aliveFaction
                .map(p => match.nightVotes[role]?.[p.id])
                .find(v => v && eligibleIds.has(v));
            const fallbackId = humanVote || anyVote || (pickRandom(eligible)?.id || null);
            if (fallbackId) {
                match.nightResolvedTargets[role] = fallbackId;
                match.nightTimeoutPicked[role] = true;
            }
        }
    });
    resolveNightActions(room);
}

function checkWinConditions(room) {
    const match = room.match;
    if (!match) return null;
    const alive = match.players.filter(p => p.alive);
    const aliveGundas = alive.filter(p => p.role === 'gunda');
    const aliveOthers = alive.filter(p => p.role !== 'gunda');

    if (aliveGundas.length === 0) {
        return {
            side: 'town',
            iconKind: 'trophy',
            badge: 'TOWN VICTORY',
            title: 'Town Wins!',
            desc: 'All Gundas have been eliminated from the forest cabin.',
            winnersIds: match.players.filter(p => p.role !== 'gunda').map(p => p.id)
        };
    }
    if (aliveGundas.length >= aliveOthers.length) {
        return {
            side: 'gunda',
            iconKind: 'skull',
            badge: 'GUNDA TAKEOVER',
            title: 'Gundas Win!',
            desc: 'Gundas now equal or outnumber the remaining survivors.',
            winnersIds: match.players.filter(p => p.role === 'gunda').map(p => p.id)
        };
    }
    return null;
}

function finishMatch(room, outcome) {
    room.status = 'finished';
    room.phase = 'gameover';
    room.match.gameover = outcome;
    room.match.players.forEach(p => { p.revealedRolePublic = true; });
    clearRoomTimer(room.roomCode);
    room.phaseStartedAt = Date.now();
    room.phaseEndsAt = null;
    db.incrementPlayerStats(
        room.match.players.map(p => p.id),
        outcome.winnersIds || []
    ).catch(err => console.error('[stats] error:', err));
    broadcastRoom(room);
}

function synthesizeNightStoryDetails({ type, targetName, round, leakedWeapon, witnessClue, match }) {
    return formatNightStoryDetails({ type, targetName, round, match });
}

function synthesizeNightStory(opts) {
    return synthesizeNightStoryDetails(opts).text;
}

function resolveNightActions(room) {
    if (!room || !room.match || room.phase !== 'night_actions') return;
    const match = room.match;
    match._swapGraceScheduled = false;

    const gundaTargetId = match.nightResolvedTargets.gunda;
    const gundaTarget2Id = isDoubleStrikeRound(room.round, match, room.config) ? match.nightResolvedTargets.gunda2 : null;
    const detTargetId = match.nightResolvedTargets.detective;
    const medTargetId = match.nightResolvedTargets.medic;

    const gundaTarget = gundaTargetId ? match.players.find(p => p.id === gundaTargetId && p.alive) : null;
    const gundaTarget2 = (gundaTarget2Id && gundaTarget2Id !== gundaTargetId) ? match.players.find(p => p.id === gundaTarget2Id && p.alive) : null;
    const savedPlayer = medTargetId ? match.players.find(p => p.id === medTargetId && p.alive) : null;
    match.lastSavedId = savedPlayer ? savedPlayer.id : null;

    // Detective inspection result (shared across Detective team) — can be scrambled by Gunda Jammer!
    let leakedClue = null;
    let leakedWeapon = null;
    let detectiveLatest = null;
    const isJammedTonight = match.jammedRound === room.round;
    if (detTargetId) {
        const inspected = match.players.find(p => p.id === detTargetId && p.alive) || null;
        if (inspected) {
            if (isJammedTonight) {
                if (!Array.isArray(match.detectiveJammedRounds)) match.detectiveJammedRounds = [];
                if (!match.detectiveJammedRounds.includes(room.round)) match.detectiveJammedRounds.push(room.round);
                detectiveLatest = {
                    jammed: true,
                    round: room.round,
                    targetId: inspected.id,
                    targetName: inspected.name,
                    wasTimeout: !!match.nightTimeoutPicked.detective
                };
            } else {
                const existing = match.detectiveHistory.find(h => h.id === inspected.id);
                const histHairText = inspected.isBald ? 'Bald' : inspected.avatar.hairLabel;
                if (existing) {
                    if (!existing.rounds.includes(room.round)) existing.rounds.push(room.round);
                    existing.hairText = histHairText;
                    existing.eyeText = inspected.avatar.eyeLabel;
                    existing.beardText = inspected.avatar.beardLabel;
                } else {
                    match.detectiveHistory.push({
                        id: inspected.id,
                        name: inspected.name,
                        rounds: [room.round],
                        isGunda: inspected.role === 'gunda',
                        hairText: histHairText,
                        eyeText: inspected.avatar.eyeLabel,
                        beardText: inspected.avatar.beardLabel
                    });
                }
                detectiveLatest = {
                    jammed: false,
                    targetId: inspected.id,
                    targetName: inspected.name,
                    isGunda: inspected.role === 'gunda',
                    weapon: {
                        key: `weapon_cat:${inspected.weapon.categoryKey || 'blunt'}`,
                        categoryKey: inspected.weapon.categoryKey || 'blunt',
                        label: inspected.weapon.categoryLabel || 'Blunt Object',
                        icon: inspected.weapon.categoryIcon || '🪵'
                    },
                    hairText: inspected.isBald ? 'Bald (No Hair)' : inspected.avatar.hairLabel,
                    eyeText: inspected.avatar.eyeLabel,
                    beardText: inspected.avatar.beardLabel,
                    wasTimeout: !!match.nightTimeoutPicked.detective
                };
                if (inspected.role === 'gunda') {
                    const catKey = inspected.weapon.categoryKey || ((inspected.weapon.key === 'pistol' || inspected.weapon.key === 'rpg') ? 'explosive' : 'blunt');
                    const catLabel = catKey === 'explosive' ? 'Explosive Weapon' : 'Blunt Object';
                    const catIcon = catKey === 'explosive' ? '💥' : '🪵';
                    const key = `weapon_cat:${catKey}`;
                    if (!match.clues.some(c => c.key === key)) {
                        leakedWeapon = { key, categoryKey: catKey, label: catLabel, icon: catIcon };
                        leakedClue = { key, label: `Weapon Type: ${catIcon} ${catLabel}`, round: room.round };
                        match.clues.push(leakedClue);
                    }
                }
            }
        }
    }
    match.detectiveLatestInspection = detectiveLatest;

    // Resolve kill(s) vs save (supports normal 1 strike OR Double Strike every 3rd round)
    const strikeTargets = [gundaTarget, gundaTarget2].filter(Boolean);
    const savedTargets = [];
    const killedPlayers = [];
    strikeTargets.forEach(t => {
        if (savedPlayer && savedPlayer.id === t.id) {
            savedTargets.push(t);
        } else {
            t.alive = false;
            killedPlayers.push(t);
        }
    });

    if (savedTargets.length > 0) {
        match.medicSaveCount = (match.medicSaveCount || 0) + savedTargets.length;
    }

    const killedPlayer = killedPlayers[0] || null;
    const savedTarget = savedTargets[0] || null;
    let witnessClue = null;
    let morningStory = '';
    let morningStoryMeta = { deathAnim: null, storyIdx: -1, storyBeat: null };
    let baseMorningText = '';

    if (savedTarget) {
        const aliveGundas = match.players.filter(p => p.alive && p.role === 'gunda');
        const gundaForClue = pickRandom(aliveGundas);
        if (gundaForClue) {
            const unrevealedOnPicked = gundaForClue.traits.filter(t => !match.clues.some(c => c.key === t.key));
            const allUnrevealed = aliveGundas.flatMap(g => g.traits).filter(t => !match.clues.some(c => c.key === t.key));
            const trait = pickRandom(unrevealedOnPicked) || pickRandom(allUnrevealed);
            if (trait && !match.clues.some(c => c.key === trait.key)) {
                witnessClue = trait;
                match.clues.push({ key: trait.key, label: `Witness: ${trait.label}`, round: room.round });
            }
        }
    }

    if (killedPlayers.length >= 2) {
        const namesCombo = `${killedPlayers[0].name} & ${killedPlayers[1].name}`;
        morningStoryMeta = synthesizeNightStoryDetails({
            type: 'killed',
            targetName: namesCombo,
            round: room.round,
            leakedWeapon,
            witnessClue: null,
            match
        });
        morningStory = morningStoryMeta.text;
        match.morningIcon = '💀';
        baseMorningText = `Double Strike! ${namesCombo} both died overnight.`;
    } else if (killedPlayer && savedTarget) {
        morningStoryMeta = synthesizeNightStoryDetails({
            type: 'killed',
            targetName: killedPlayer.name,
            round: room.round,
            leakedWeapon,
            witnessClue,
            match
        });
        morningStory = morningStoryMeta.text;
        match.morningIcon = '💀';
        baseMorningText = `${killedPlayer.name} died overnight — and the Medic saved ${savedTarget.name}!`;
    } else if (killedPlayer) {
        morningStoryMeta = synthesizeNightStoryDetails({
            type: 'killed',
            targetName: killedPlayer.name,
            round: room.round,
            leakedWeapon,
            witnessClue: null,
            match
        });
        morningStory = morningStoryMeta.text;
        match.morningIcon = '💀';
        baseMorningText = `${killedPlayer.name} died overnight.`;
    } else if (savedTarget) {
        morningStory = synthesizeNightStory({
            type: 'saved',
            targetName: savedTarget.name,
            round: room.round,
            leakedWeapon,
            witnessClue,
            match
        });
        match.morningIcon = '🩺';
        baseMorningText = `Medic saved ${savedTarget.name}! Everyone survived the night.`;
    } else {
        morningStory = synthesizeNightStory({
            type: 'quiet',
            targetName: '',
            round: room.round,
            leakedWeapon,
            witnessClue: null,
            match
        });
        match.morningIcon = '🌙';
        baseMorningText = `Quiet night — everyone survived.`;
    }
    // Resolve Citizen Night Puzzle Reward (if ALL Citizens solved & cast reward votes)
    let citizenReward = null;
    const cn = match.citizenNight;
    if (cn && cn.allSolved) {
        const validChoices = [];
        const voteEntries = Object.values(cn.votes || {}).filter(Boolean);
        if (voteEntries.length > 0) {
            const tally = {};
            voteEntries.forEach(c => {
                tally[c] = (tally[c] || 0) + 1;
            });
            let bestCount = -1;
            Object.entries(tally).forEach(([c, cnt]) => {
                if (cnt > bestCount) {
                    bestCount = cnt;
                    validChoices.length = 0;
                    validChoices.push(c);
                } else if (cnt === bestCount) {
                    validChoices.push(c);
                }
            });
            const winningChoice = validChoices.length ? pickRandom(validChoices) : null;
            if (winningChoice && winningChoice.startsWith('disguise:')) {
                const reqKey = winningChoice.slice('disguise:'.length);
                const remKeys = getRemainingCoverings(match.coverings);
                const pickedKey = remKeys.includes(reqKey) ? reqKey : (remKeys[0] || null);
                if (pickedKey && match.coverings[pickedKey]) {
                    match.coverings[pickedKey] = false;
                    const meta = COVERING_META[pickedKey] || { label: pickedKey, reveals: '' };
                    citizenReward = {
                        type: 'disguise',
                        itemKey: pickedKey,
                        itemLabel: meta.label,
                        reveals: meta.reveals
                    };
                }
            } else if (winningChoice && winningChoice.startsWith('revive:')) {
                const deadTargetId = winningChoice.slice('revive:'.length);
                const deadBefore = match.players.filter(p => !p.alive);
                const revivedPlayer = deadTargetId ? deadBefore.find(p => p.id === deadTargetId) : null;
                if (revivedPlayer && deadBefore.length >= 2) {
                    revivedPlayer.alive = true;
                    const aliveGundas = match.players.filter(g => g.alive && g.role === 'gunda');
                    const hiddenCoverTrait = (t) => (
                        ((t.key === 'bald' || t.key.startsWith('hair:')) && match.coverings.hat) ||
                        (t.key.startsWith('eye:') && match.coverings.sunglasses) ||
                        (t.key.startsWith('beard:') && match.coverings.mask)
                    );
                    const allUnrevealedGunda = aliveGundas
                        .flatMap(g => g.traits || [])
                        .filter(t => !match.clues.some(c => c.key === t.key));
                    const prioritized = allUnrevealedGunda.filter(hiddenCoverTrait);
                    const pickedTrait = pickRandom(prioritized.length ? prioritized : allUnrevealedGunda);
                    if (pickedTrait && !match.clues.some(c => c.key === pickedTrait.key)) {
                        match.clues.push({
                            key: pickedTrait.key,
                            label: `Vault: ${pickedTrait.label}`,
                            round: room.round,
                            unlockedImmediate: true
                        });
                    }
                    citizenReward = {
                        type: 'revive',
                        playerId: revivedPlayer.id,
                        playerName: revivedPlayer.name,
                        avatarEmoji: revivedPlayer.avatarEmoji || '🦊',
                        avatar: revivedPlayer.avatar,
                        weapon: revivedPlayer.weapon,
                        traitClue: pickedTrait ? { key: pickedTrait.key, label: pickedTrait.label } : null
                    };
                }
            }
            if (cn) cn.resolvedReward = citizenReward;
        }
    }

    const godModeAlertText = (match.godModeActivated && match.godModeNoticeRound === room.round)
        ? ' ⚡ GOD MODE ACTIVATED! Medics have unmasked a Gunda!'
        : '';
    const citizenRewardAlert = citizenReward
        ? (citizenReward.type === 'revive'
            ? ` 🔓 Citizens revived ${citizenReward.playerName}${citizenReward.traitClue ? ` & leaked Gunda trait: ${citizenReward.traitClue.label}` : ''}!`
            : ` 🔓 Citizens removed ${citizenReward.itemLabel} (${citizenReward.reveals} exposed)!`)
        : '';
    if (!match.roundKillSummaries) match.roundKillSummaries = {};
    match.roundKillSummaries[room.round] = {
        ...(match.roundKillSummaries[room.round] || {}),
        nightKilledName: killedPlayers.length ? killedPlayers.map(p => p.name).join(' & ') : null
    };
    let prevRoundKillNote = '';
    if (room.round > 1) {
        const prevRound = room.round - 1;
        const prev = match.roundKillSummaries[prevRound] || {};
        const prevParts = [];
        if (prev.nightKilledName) prevParts.push(`${prev.nightKilledName} killed overnight`);
        if (prev.executedName) prevParts.push(`${prev.executedName} voted out`);
        prevRoundKillNote = prevParts.length
            ? ` Previous round (R${prevRound}): ${prevParts.join(', ')}.`
            : ` Previous round (R${prevRound}): No one killed.`;
    }
    match.morningText = `${baseMorningText}${godModeAlertText}${citizenRewardAlert}${prevRoundKillNote}`;

    match.lastMorningEvents = {
        round: room.round,
        killedId: killedPlayer ? killedPlayer.id : null,
        killedName: killedPlayer ? killedPlayer.name : null,
        killedIds: killedPlayers.map(p => p.id),
        killedNames: killedPlayers.map(p => p.name),
        savedId: (!killedPlayer && savedTarget) ? savedTarget.id : null,
        savedName: savedTarget ? savedTarget.name : null,
        doubleStrike: killedPlayers.length >= 2 || (strikeTargets.length >= 2),
        godModeActivatedThisRound: !!(match.godModeActivated && match.godModeNoticeRound === room.round),
        leakedWeapon,
        witnessClue,
        citizenReward,
        story: morningStory,
        deathAnim: morningStoryMeta.deathAnim || null,
        storyIdx: morningStoryMeta.storyIdx ?? -1,
        storyBeat: morningStoryMeta.storyBeat || null,
        gundaTimeoutPicked: !!match.nightTimeoutPicked.gunda,
        medicTimeoutPicked: !!match.nightTimeoutPicked.medic
    };

    const winOutcome = checkWinConditions(room);
    match._revealChain = {
        killedId: killedPlayer ? killedPlayer.id : null,
        savedId: match.lastMorningEvents.savedId,
        hasLeakedWeapon: !!leakedWeapon,
        hasWitnessClue: !!witnessClue,
        hasCitizenReward: !!citizenReward,
        winOutcome
    };

    const hasAliveDetective = match.players.some(p => p.alive && p.role === 'detective' && !p.isBot);
    if (detectiveLatest && hasAliveDetective) {
        room.phase = 'detective_inspect';
        match.readyMap = {};
        schedulePhaseTimer(room, 15000, advanceFromDetectiveInspect);
        broadcastRoom(room);
    } else {
        advanceFromDetectiveInspect(room);
    }
}

function getMorningStoryMs(room) {
    if (room?.config?.aiNarrationEnabled === false || room?._hostNarratorMuted) {
        return 10000;
    }
    const storyTextLen = String(room?.match?.lastMorningEvents?.story || '').length;
    return Math.max(12500, Math.min(22000, Math.round(storyTextLen * 72) + 3500));
}

function advanceAfterMorningClues(room) {
    if (!room || !room.match) return;
    const chain = room.match._revealChain || {};
    if (chain.hasCitizenReward) {
        enterMorningCitizenReward(room);
    } else {
        enterDiscussionPhase(room);
    }
}

function enterMorningCitizenReward(room) {
    if (!room || !room.match) return;
    room.phase = 'morning_citizen_reward';
    room.match.readyMap = {};
    schedulePhaseTimer(room, 14500, enterDiscussionPhase);
    broadcastRoom(room);
}

function completePostDeathScan(room) {
    if (!room || !room.match) return;
    const chain = room.match._revealChain || {};
    if (chain.winOutcome) {
        finishMatch(room, chain.winOutcome);
    } else if (chain.hasLeakedWeapon) {
        enterMorningWeaponClue(room);
    } else if (chain.hasWitnessClue) {
        enterMorningTraitClue(room);
    } else {
        advanceAfterMorningClues(room);
    }
}

function enterMorningDeathScan(room) {
    if (!room || !room.match) return;
    const match = room.match;
    const ev = match.lastMorningEvents || {};
    const ids = Array.isArray(ev.killedIds) && ev.killedIds.length ? ev.killedIds : (ev.killedId ? [ev.killedId] : []);
    if (!ids.length) {
        completePostDeathScan(room);
        return;
    }
    ev.scanHadCoverings = Object.assign({}, match.coverings || { hat: true, sunglasses: true, mask: true });
    ids.forEach(kid => {
        const kp = match.players.find(p => p.id === kid);
        if (kp) kp.deadTraitsScanned = true;
    });
    room.phase = 'morning_death_scan';
    match.readyMap = {};
    schedulePhaseTimer(room, 14000, completePostDeathScan);
    broadcastRoom(room);
}

function completeMorningOutcome(room) {
    if (!room || !room.match) return;
    const chain = room.match._revealChain || {};
    if (room.phase === 'morning_eliminated') {
        enterMorningDeathScan(room);
    } else if (chain.hasLeakedWeapon) {
        enterMorningWeaponClue(room);
    } else if (chain.hasWitnessClue) {
        enterMorningTraitClue(room);
    } else {
        advanceAfterMorningClues(room);
    }
}

function advanceFromDetectiveInspect(room) {
    if (!room || !room.match) return;
    const match = room.match;
    const chain = match._revealChain || {};
    match.readyMap = {};

    room.phase = 'dawn_sunrise';

    schedulePhaseTimer(room, 3150, (r2) => {
        const morningStoryMs = getMorningStoryMs(r2);
        if (chain.killedId) {
            r2.phase = 'morning_eliminated';
            schedulePhaseTimer(r2, morningStoryMs, completeMorningOutcome);
            broadcastRoom(r2);
        } else if (chain.savedId) {
            r2.phase = 'morning_saved';
            schedulePhaseTimer(r2, morningStoryMs, completeMorningOutcome);
            broadcastRoom(r2);
        } else {
            completeMorningOutcome(r2);
        }
    });
    broadcastRoom(room);
}

function advanceFromWeaponClue(room) {
    if (!room || !room.match) return;
    const chain = room.match._revealChain || {};
    if (chain.hasWitnessClue) {
        enterMorningTraitClue(room);
    } else {
        advanceAfterMorningClues(room);
    }
}

function enterMorningWeaponClue(room) {
    if (!room || !room.match) return;
    room.phase = 'morning_weapon_clue';
    room.match.readyMap = {};
    schedulePhaseTimer(room, 15000, advanceFromWeaponClue);
    broadcastRoom(room);
}

function enterMorningTraitClue(room) {
    if (!room || !room.match) return;
    room.phase = 'morning_trait_clue';
    room.match.readyMap = {};
    schedulePhaseTimer(room, 15000, advanceAfterMorningClues);
    broadcastRoom(room);
}

function enterDiscussionPhase(room) {
    if (!room || !room.match) return;
    room.phase = 'discussion';
    room.match.lockedVotes = {};
    room.match.readyMap = {};
    const discMs = (room.config.discussionTimeoutSec || 240) * 1000;
    schedulePhaseTimer(room, discMs, resolveDiscussionVotes);
    broadcastRoom(room);
}

function resolveDiscussionVotes(room) {
    if (!room || !room.match || room.phase !== 'discussion') return;
    const match = room.match;
    const alive = match.players.filter(p => p.alive);

    const activeSlam = (match.roundDoubleVote && match.roundDoubleVote.round === room.round) ? match.roundDoubleVote : null;
    const slamVoterId = activeSlam ? activeSlam.voterId : null;
    const slamChoiceRaw = (slamVoterId && match.lockedVotes[slamVoterId]) || (activeSlam && activeSlam.targetId) || null;
    const slamTargetId = (slamChoiceRaw && slamChoiceRaw !== 'abstain' && alive.some(p => p.id === slamChoiceRaw)) ? slamChoiceRaw : null;

    const baseCounts = { abstain: 0 };
    const votersByTarget = { abstain: [] };
    alive.forEach(p => {
        baseCounts[p.id] = 0;
        votersByTarget[p.id] = [];
    });

    alive.forEach(voter => {
        const key = match.lockedVotes[voter.id] || 'abstain';
        const normalizedKey = (key !== 'abstain' && alive.some(p => p.id === key)) ? key : 'abstain';
        baseCounts[normalizedKey] = (baseCounts[normalizedKey] || 0) + 1;
        const triggeredSlam = Boolean(activeSlam && slamVoterId === voter.id && normalizedKey === slamTargetId);
        votersByTarget[normalizedKey].push({ id: voter.id, name: voter.name, bonusVote: triggeredSlam ? 1 : 0 });
    });

    const tallies = Object.assign({}, baseCounts);
    let jurySlam = null;
    if (activeSlam && slamTargetId && (baseCounts[slamTargetId] || 0) > 0) {
        const beforeVotes = baseCounts[slamTargetId];
        const afterVotes = beforeVotes * 2;
        tallies[slamTargetId] = afterVotes;
        jurySlam = {
            round: room.round,
            voterId: activeSlam.voterId,
            voterName: activeSlam.voterName,
            targetId: slamTargetId,
            targetName: alive.find(p => p.id === slamTargetId)?.name || 'Unknown',
            baseVotes: beforeVotes,
            finalVotes: afterVotes
        };
    }

    const needed = Math.floor(alive.length / 2) + 1;
    const eligibleExecuted = alive
        .filter(p => (tallies[p.id] || 0) >= needed)
        .sort((a, b) => {
            const diff = (tallies[b.id] || 0) - (tallies[a.id] || 0);
            if (diff !== 0) return diff;
            if (jurySlam && a.id === jurySlam.targetId) return -1;
            if (jurySlam && b.id === jurySlam.targetId) return 1;
            return 0;
        });
    const executedPlayer = eligibleExecuted[0] || null;

    const isGundaExecuted = !!(executedPlayer && executedPlayer.role === 'gunda');
    if (executedPlayer) {
        executedPlayer.alive = false;
        executedPlayer.revealedRolePublic = true;
    }
    if (!match.roundKillSummaries) match.roundKillSummaries = {};
    match.roundKillSummaries[room.round] = {
        ...(match.roundKillSummaries[room.round] || {}),
        executedName: executedPlayer ? executedPlayer.name : null
    };

    // Disguise Item Removal countdown update
    const remainingBefore = getRemainingCoverings(match.coverings);
    let showItemBonusAnim = false;
    let bonusCutFrom = 0;
    let bonusCutTo = 0;
    let bonusTriggersNow = false;

    if (remainingBefore.length > 0) {
        match.itemVoteCountdown = Math.max(0, match.itemVoteCountdown - 1);
        if (isGundaExecuted && match.itemVoteCountdown > 0) {
            showItemBonusAnim = true;
            bonusCutFrom = match.itemVoteCountdown;
            match.itemVoteCountdown = Math.max(0, match.itemVoteCountdown - 1);
            bonusCutTo = match.itemVoteCountdown;
            bonusTriggersNow = match.itemVoteCountdown === 0;
        }
    }

    match.lastVoteResult = {
        round: room.round,
        needed,
        totalAlive: alive.length,
        executedId: executedPlayer ? executedPlayer.id : null,
        executedName: executedPlayer ? executedPlayer.name : null,
        isGundaExecuted,
        executedWeapon: executedPlayer ? executedPlayer.weapon : null,
        tallies,
        baseCounts,
        jurySlam,
        votersByTarget,
        showItemBonusAnim,
        bonusCutFrom,
        bonusCutTo,
        bonusTriggersNow,
        bonusBankedForNext: showItemBonusAnim && match.itemVoteCountdown === 0 && !bonusTriggersNow
    };

    const winOutcome = checkWinConditions(room);

    room.phase = 'ballot_count';
    schedulePhaseTimer(room, 3600, (r) => {
        if (!executedPlayer) {
            enterVoteResultPhase(r);
            return;
        }
        r.phase = 'exec_impact';
        schedulePhaseTimer(r, 1850, (r2) => {
            if (isGundaExecuted) {
                r2.phase = 'gunda_killed';
                // 2.6s suspense detector scan + 5.0s post-reveal wait = 7600ms before advancing
                schedulePhaseTimer(r2, 7600, (r3) => {
                    if (winOutcome) {
                        finishMatch(r3, winOutcome);
                    } else if (showItemBonusAnim) {
                        r3.phase = 'item_accel';
                        schedulePhaseTimer(r3, 3100, enterVoteResultPhase);
                        broadcastRoom(r3);
                    } else {
                        enterVoteResultPhase(r3);
                    }
                });
                broadcastRoom(r2);
            } else {
                r2.phase = 'innocent_executed';
                // 2.6s suspense detector scan + 5.0s post-reveal wait = 7600ms before advancing
                schedulePhaseTimer(r2, 7600, (r3) => {
                    if (winOutcome) {
                        finishMatch(r3, winOutcome);
                    } else {
                        enterVoteResultPhase(r3);
                    }
                });
                broadcastRoom(r2);
            }
        });
        broadcastRoom(r);
    });
    broadcastRoom(room);
}

function enterVoteResultPhase(room) {
    if (!room || !room.match) return;
    room.round += 1;
    room.phase = 'vote_result';
    room.match.readyMap = {};
    schedulePhaseTimer(room, 20000, enterNightfallPhase);
    broadcastRoom(room);
}

function handleWsAction(room, playerId, msg) {
    if (!room || !msg || typeof msg !== 'object') return;
    const type = msg.type;

    if (type === 'chat_message') {
        const cleanText = String(msg.text || '').replace(/\s+/g, ' ').trim().slice(0, 200);
        if (!cleanText) return;
        const now = Date.now();
        const id = `msg_${now}_${crypto.randomBytes(3).toString('hex')}`;

        if (room.phase === 'lobby' || !room.match || room.phase === 'gameover') {
            const isBroadcastSender = Boolean(room.config?.broadcastMode && room.hostPlayerId === playerId);
            const member = room.lobby.find(m => m.id === playerId)
                || (room.match && room.match.players.find(p => p.id === playerId))
                || (isBroadcastSender ? { name: 'Broadcast Screen', avatarEmoji: '📺' } : null);
            if (!member) return;
            if (!Array.isArray(room.lobbyChat)) room.lobbyChat = [];
            const entry = {
                id,
                senderId: playerId,
                senderName: member.name,
                senderIcon: member.avatarEmoji || '🦊',
                text: cleanText,
                channel: 'lobby',
                createdAt: now
            };
            room.lobbyChat.push(entry);
            if (room.lobbyChat.length > 80) room.lobbyChat.splice(0, room.lobbyChat.length - 80);
            broadcastChatMessage(room, entry);
            return;
        }

        const chatPlayer = room.match.players.find(p => p.id === playerId);
        if (!chatPlayer) return;
        if (!Array.isArray(room.match.aliveChat)) room.match.aliveChat = [];
        if (!Array.isArray(room.match.deadChat)) room.match.deadChat = [];
        if (!room.match.factionChat) room.match.factionChat = { gunda: [], detective: [], medic: [] };

        const reqChannel = msg.channel === 'team' ? 'team' : 'alive';
        if (chatPlayer.alive && reqChannel === 'team' && ['gunda', 'detective', 'medic'].includes(chatPlayer.role) && room.phase !== 'role_pick') {
            if (!isAbilityEnabled(room.config, 'factionChat')) {
                sendToPlayer(room.roomCode, playerId, { type: 'toast', message: 'Team Private Chat is disabled for this lobby.', tone: 'error' });
                return;
            }
            const roleKey = chatPlayer.role;
            if (!Array.isArray(room.match.factionChat[roleKey])) room.match.factionChat[roleKey] = [];
            const entry = {
                id,
                senderId: playerId,
                senderName: chatPlayer.name,
                senderIcon: chatPlayer.avatarEmoji || '🦊',
                text: cleanText,
                channel: 'team',
                faction: roleKey,
                createdAt: now
            };
            room.match.factionChat[roleKey].push(entry);
            if (room.match.factionChat[roleKey].length > 80) {
                room.match.factionChat[roleKey].splice(0, room.match.factionChat[roleKey].length - 80);
            }
            broadcastChatMessage(room, entry);
            return;
        }

        if (chatPlayer.alive) {
            const entry = {
                id,
                senderId: playerId,
                senderName: chatPlayer.name,
                senderIcon: chatPlayer.avatarEmoji || '🦊',
                text: cleanText,
                channel: 'alive',
                createdAt: now
            };
            room.match.aliveChat.push(entry);
            if (room.match.aliveChat.length > 80) room.match.aliveChat.splice(0, room.match.aliveChat.length - 80);
            broadcastChatMessage(room, entry);
        } else {
            // Dead players can ONLY talk to dead players in-game
            const entry = {
                id,
                senderId: playerId,
                senderName: chatPlayer.name,
                senderIcon: chatPlayer.avatarEmoji || '🦊',
                text: cleanText,
                channel: 'dead',
                createdAt: now
            };
            room.match.deadChat.push(entry);
            if (room.match.deadChat.length > 80) room.match.deadChat.splice(0, room.match.deadChat.length - 80);
            broadcastChatMessage(room, entry);
        }
        return;
    }

    if (room.phase === 'lobby' && type === 'update_config') {
        if (room.hostPlayerId !== playerId) return;
        const humanCount = (room.lobby || []).filter(m => !m.isBot).length;
        const mergedCfg = Object.assign({}, room.config, msg.config || {});
        if (room.config?.broadcastMode && !Object.prototype.hasOwnProperty.call(msg.config || {}, 'broadcastMode')) {
            mergedCfg.broadcastMode = true;
        }
        room.config = normalizeConfig(mergedCfg, humanCount);
        syncBotsInLobby(room);
        broadcastRoom(room);
        return;
    }

    if (room.phase === 'lobby' && type === 'start_match') {
        if (room.hostPlayerId !== playerId) return;
        const result = startMatchInRoom(room);
        if (result.error) {
            broadcastToast(room, result.error, 'error');
        }
        return;
    }

    if (room.phase === 'host_assign' && type === 'confirm_host_gundas') {
        if (room.hostPlayerId !== playerId) return;
        if (msg.random) {
            const result = startMatchInRoom(room, { bypassHostAssign: true });
            if (result.error) sendToPlayer(room.roomCode, playerId, { type: 'toast', tone: 'error', message: result.error });
            return;
        }
        const seatIds = new Set((room.lobby || []).map(m => m.id));
        const rawIds = Array.isArray(msg.gundaIds) ? msg.gundaIds.map(id => String(id)) : [];
        const uniqueIds = Array.from(new Set(rawIds)).filter(id => seatIds.has(id));
        const needed = room.config?.gundaCount || 1;
        if (uniqueIds.length !== needed) {
            sendToPlayer(room.roomCode, playerId, {
                type: 'toast',
                tone: 'error',
                message: `Please pick exact ${needed} Gunda${needed > 1 ? 's' : ''}.`
            });
            return;
        }
        const result = startMatchInRoom(room, { bypassHostAssign: true, forcedGundaIds: uniqueIds });
        if (result.error) sendToPlayer(room.roomCode, playerId, { type: 'toast', tone: 'error', message: result.error });
        return;
    }

    if (room.phase === 'host_assign' && type === 'cancel_host_assign') {
        if (room.hostPlayerId !== playerId) return;
        clearRoomTimer(room.roomCode);
        room.status = 'lobby';
        room.locked = false;
        room.phase = 'lobby';
        room.phaseStartedAt = Date.now();
        room.phaseEndsAt = null;
        broadcastRoom(room);
        return;
    }

    if (room.phase === 'gameover' && type === 'play_again') {
        if (room.hostPlayerId !== playerId) return;
        clearRoomTimer(room.roomCode);
        room.status = 'lobby';
        room.locked = false;
        room.phase = 'lobby';
        room.round = 1;
        room.match = null;
        room.phaseStartedAt = Date.now();
        room.phaseEndsAt = null;
        syncBotsInLobby(room);
        broadcastRoom(room);
        return;
    }

    if (type === 'set_client_narration') {
        if (room.hostPlayerId === playerId) {
            const nextMuted = !!msg.muted;
            const changed = room._hostNarratorMuted !== nextMuted;
            room._hostNarratorMuted = nextMuted;
            if (changed && nextMuted && room.match && (room.phase === 'morning_eliminated' || room.phase === 'morning_saved')) {
                const rem = room.phaseEndsAt ? (room.phaseEndsAt - Date.now()) : 10000;
                if (rem > 10000) {
                    schedulePhaseTimer(room, 10000, completeMorningOutcome);
                    broadcastRoom(room);
                }
            }
        }
        return;
    }

    if (room.phase === 'vote_result' && type === 'ready_next_night' && room.config?.broadcastMode && room.hostPlayerId === playerId && msg.forceHost) {
        enterNightfallPhase(room);
        return;
    }

    if (!room.match) return;
    const match = room.match;
    const player = match.players.find(p => p.id === playerId);
    if (!player) return;

    if (room.phase === 'role_pick' && type === 'pick_role_card') {
        const res = claimRoleCard(room, playerId, msg.cardIndex);
        if (res.ok) {
            sendToPlayer(room.roomCode, playerId, {
                type: 'card_pick_result',
                ok: true,
                cardIndex: res.cardIndex,
                role: res.role,
                alreadyPicked: !!res.alreadyPicked
            });
            checkRolePickCompletion(room);
        } else {
            sendToPlayer(room.roomCode, playerId, {
                type: 'card_pick_error',
                cardIndex: res.cardIndex ?? Number(msg.cardIndex),
                reason: res.reason,
                error: res.error
            });
            sendToPlayer(room.roomCode, playerId, {
                type: 'state',
                data: buildSanitizedView(room, playerId)
            });
        }
        return;
    }

    if (room.phase === 'briefing' && type === 'ready_for_night') {
        match.readyMap[playerId] = true;
        const connectedPlayers = match.players.filter(p => isPlayerConnected(room.roomCode, p.id));
        const checkList = connectedPlayers.length ? connectedPlayers : match.players;
        if (checkList.every(p => match.readyMap[p.id])) {
            enterCoverUpPhase(room);
        } else {
            broadcastRoom(room);
        }
        return;
    }

    if (room.phase === 'item_vote' && type === 'cast_item_vote') {
        if (!player.alive || !['citizen', 'detective', 'medic'].includes(player.role)) return;
        const remaining = getRemainingCoverings(match.coverings);
        if (!remaining.includes(msg.itemKey)) return;
        match.itemVotes[playerId] = msg.itemKey;

        const aliveTown = match.players.filter(p => p.alive && ['citizen', 'detective', 'medic'].includes(p.role));
        if (aliveTown.length > 0 && aliveTown.every(p => Boolean(match.itemVotes[p.id]))) {
            resolveItemVote(room);
        } else {
            broadcastRoom(room);
        }
        return;
    }

    if (room.phase === 'night_actions' && type === 'citizen_puzzle_action') {
        if (!player.alive || player.role !== 'citizen') return;
        if (!isAbilityEnabled(room.config, 'citizenPuzzle') || !match.citizenNight) return;
        const cn = match.citizenNight;
        const puz = cn.puzzles?.[playerId];
        if (!puz || puz.solved) return;
        cn.anyEngaged = true;

        if (puz.type === 'codebreaker' && msg.action === 'guess') {
            const codeStr = String(msg.code || '').replace(/[^1-6]/g, '');
            if (codeStr.length !== 4) return;
            const res = evaluateCodebreakerGuess(puz.secret, codeStr);
            puz.lastResetNotice = '';
            puz.guesses.push(res);
            if (res.marks.every(m => m === 'green')) {
                puz.solved = true;
            } else if (puz.guesses.length >= (puz.maxAttempts || 5)) {
                const prevSecret = puz.secret;
                const fresh = createCitizenCodebreakerPuzzle();
                puz.secret = fresh.secret === prevSecret ? fresh.secret.split('').reverse().join('') : fresh.secret;
                puz.guesses = [];
                puz.resets = (puz.resets || 0) + 1;
                puz.lastResetNotice = 'Out of tries — lock reset with a new 4-digit code!';
            }
            updateCitizenCompletionFlags(room);
            broadcastRoom(room);
            return;
        }

        if (puz.type === 'fusebox') {
            if (msg.action === 'rotate') {
                const idx = Number(msg.index);
                if (!Number.isInteger(idx) || idx < 0 || idx >= 9 || !puz.cells[idx]) return;
                puz.cells[idx].rot = (puz.cells[idx].rot + 1) % 4;
            } else if (msg.action === 'reset' && Array.isArray(puz.initialRots)) {
                puz.cells.forEach((c, idx) => {
                    c.rot = puz.initialRots[idx] ?? 0;
                });
            } else {
                return;
            }
            const flow = checkFuseboxFlow(puz.cells);
            puz.litIndices = flow.litIndices;
            puz.solved = flow.solved;
            updateCitizenCompletionFlags(room);
            broadcastRoom(room);
            return;
        }
        return;
    }

    if (room.phase === 'night_actions' && type === 'citizen_reward_vote') {
        if (!player.alive || player.role !== 'citizen') return;
        if (!isAbilityEnabled(room.config, 'citizenPuzzle') || !match.citizenNight) return;
        const cn = match.citizenNight;
        if (!cn.allSolved) return;
        const rawChoice = String(msg.choice || '');
        if (rawChoice.startsWith('disguise:')) {
            const key = rawChoice.slice('disguise:'.length);
            if (!getRemainingCoverings(match.coverings).includes(key)) return;
            cn.votes[playerId] = rawChoice;
        } else if (rawChoice.startsWith('revive:')) {
            const deadId = rawChoice.slice('revive:'.length);
            const deadList = match.players.filter(p => !p.alive);
            if (deadList.length < 2 || !deadList.some(d => d.id === deadId)) return;
            cn.votes[playerId] = rawChoice;
        } else {
            return;
        }
        cn.anyEngaged = true;
        updateCitizenCompletionFlags(room);
        broadcastRoom(room);
        checkNightFactionsComplete(room);
        return;
    }

    if (room.phase === 'night_actions' && type === 'cast_night_vote') {
        if (!player.alive || !['gunda', 'detective', 'medic'].includes(player.role)) return;
        const eligible = getEligibleNightTargets(match, player.role);
        const role = player.role;

        if (role === 'gunda' && isDoubleStrikeRound(room.round, match, room.config)) {
            const rawIds = Array.isArray(msg.targetIds)
                ? msg.targetIds
                : [msg.targetId, msg.target2Id].filter(Boolean);
            const cleanIds = [];
            rawIds.forEach(id => {
                if (id && !cleanIds.includes(id) && eligible.some(t => t.id === id)) cleanIds.push(id);
            });
            if (!cleanIds.length) return;
            if (!match.nightVotes.gunda) match.nightVotes.gunda = {};
            if (!match.nightVotes.gunda2) match.nightVotes.gunda2 = {};
            match.nightVotes.gunda[playerId] = cleanIds[0] || null;
            match.nightVotes.gunda2[playerId] = cleanIds[1] || null;
            resolveFactionNightUnanimity(room, 'gunda');
            broadcastRoom(room);
            checkNightFactionsComplete(room);
            return;
        }

        if (!eligible.some(t => t.id === msg.targetId)) return;
        if (!match.nightVotes[role]) match.nightVotes[role] = {};
        match.nightVotes[role][playerId] = msg.targetId;
        resolveFactionNightUnanimity(room, role);
        broadcastRoom(room);
        checkNightFactionsComplete(room);
        return;
    }

    if (room.phase === 'night_actions' && type === 'gunda_trait_swap') {
        if (!player.alive || player.role !== 'gunda') return;
        if (!isAbilityEnabled(room.config, 'shapeshift')) {
            sendToPlayer(room.roomCode, playerId, { type: 'toast', message: 'Shapeshift is disabled for this lobby.', tone: 'error' });
            return;
        }
        if (match.gundaAbilityHolderId && match.gundaAbilityHolderId !== playerId) {
            sendToPlayer(room.roomCode, playerId, { type: 'toast', message: 'Shapeshift is assigned to your Gunda partner!', tone: 'error' });
            return;
        }
        if (match.gundaReverseScanThisNightBy === playerId) {
            sendToPlayer(room.roomCode, playerId, { type: 'toast', message: 'Shapeshift is disabled tonight because you used Reverse Scan!', tone: 'error' });
            return;
        }
        if (!match.nightResolvedTargets.gunda) return;
        if (msg.mutate && !player.usedTraitSwap) {
            const mut = applyGundaTraitChange(player, msg.traitType, msg.traitValue);
            if (mut) {
                if (!match.gundaSwapResults) match.gundaSwapResults = {};
                if (!match.gundaSwappedThisNight) match.gundaSwappedThisNight = {};
                match.gundaSwapResults[playerId] = mut;
                match.gundaSwappedThisNight[playerId] = true;
            }
        } else if (msg.mutate === false || msg.done === true) {
            match.gundaSwapDecided[playerId] = true;
        }
        if (!hasUnusedNightGundaOption(match, player, room.round, room.config)) {
            match.gundaSwapDecided[playerId] = true;
        }
        broadcastRoom(room);
        checkNightFactionsComplete(room);
        return;
    }

    if (room.phase === 'night_actions' && type === 'gunda_weapon_swap') {
        if (!player.alive || player.role !== 'gunda') return;
        if (!isAbilityEnabled(room.config, 'shapeshift')) {
            sendToPlayer(room.roomCode, playerId, { type: 'toast', message: 'Shapeshift is disabled for this lobby.', tone: 'error' });
            return;
        }
        if (match.gundaAbilityHolderId && match.gundaAbilityHolderId !== playerId) {
            sendToPlayer(room.roomCode, playerId, { type: 'toast', message: 'Shapeshift is assigned to your Gunda partner!', tone: 'error' });
            return;
        }
        if (match.gundaReverseScanThisNightBy === playerId) {
            sendToPlayer(room.roomCode, playerId, { type: 'toast', message: 'Shapeshift is disabled tonight because you used Reverse Scan!', tone: 'error' });
            return;
        }
        if (!match.nightResolvedTargets.gunda) return;
        if (!player.usedWeaponSwap) {
            const wSwap = applyGundaWeaponChange(player, msg.weaponKey);
            if (wSwap) {
                if (!match.gundaWeaponSwapResults) match.gundaWeaponSwapResults = {};
                if (!match.gundaSwappedThisNight) match.gundaSwappedThisNight = {};
                match.gundaWeaponSwapResults[playerId] = wSwap;
                match.gundaSwappedThisNight[playerId] = true;
            }
        }
        if (!hasUnusedNightGundaOption(match, player, room.round, room.config)) {
            match.gundaSwapDecided[playerId] = true;
        }
        broadcastRoom(room);
        checkNightFactionsComplete(room);
        return;
    }

    if (room.phase === 'night_actions' && type === 'gunda_use_jammer') {
        if (!player.alive || player.role !== 'gunda') return;
        if (!isAbilityEnabled(room.config, 'jammer')) {
            sendToPlayer(room.roomCode, playerId, { type: 'toast', message: 'Jammer is disabled for this lobby.', tone: 'error' });
            return;
        }
        if (match.gundaAbilityHolderId !== playerId) {
            sendToPlayer(room.roomCode, playerId, { type: 'toast', message: 'Jammer is assigned to your Gunda partner!', tone: 'error' });
            return;
        }
        if (!match.nightResolvedTargets.gunda) return;
        if (match.usedJammer) {
            sendToPlayer(room.roomCode, playerId, { type: 'toast', message: 'Jammer was already used this match (1/game)!', tone: 'error' });
            return;
        }
        match.usedJammer = true;
        match.jammedRound = room.round;
        if (!hasUnusedNightGundaOption(match, player, room.round, room.config)) {
            match.gundaSwapDecided[playerId] = true;
        }
        broadcastRoom(room);
        checkNightFactionsComplete(room);
        return;
    }

    if (room.phase === 'night_actions' && type === 'gunda_reverse_scan') {
        if (!player.alive || player.role !== 'gunda') return;
        if (!isAbilityEnabled(room.config, 'reverseScan')) {
            sendToPlayer(room.roomCode, playerId, { type: 'toast', message: 'Reverse Scan is disabled for this lobby.', tone: 'error' });
            return;
        }
        if (match.gundaReverseScannerId !== playerId) {
            sendToPlayer(room.roomCode, playerId, { type: 'toast', message: 'Reverse Scan is assigned to your Gunda partner!', tone: 'error' });
            return;
        }
        if (!match.nightResolvedTargets.gunda) return;
        if (match.gundaSwappedThisNight && match.gundaSwappedThisNight[playerId]) {
            sendToPlayer(room.roomCode, playerId, { type: 'toast', message: 'Reverse Scan is disabled tonight because you used Shapeshift!', tone: 'error' });
            return;
        }
        if (room.round < (match.reverseScanNextRound || 2)) {
            sendToPlayer(room.roomCode, playerId, { type: 'toast', message: `Reverse Scan unlocks in Round ${match.reverseScanNextRound || 2}!`, tone: 'error' });
            return;
        }
        if (match.gundaReverseScanThisNightBy) return;
        const target = match.players.find(p => p.id === msg.targetId && p.alive && p.role !== 'gunda');
        if (!target) return;
        if (!Array.isArray(match.reverseScanHistory)) match.reverseScanHistory = [];
        if (match.reverseScanHistory.some(h => h.id === target.id)) {
            sendToPlayer(room.roomCode, playerId, { type: 'toast', message: `${target.name} has already been scanned!`, tone: 'error' });
            return;
        }
        const rec = { id: target.id, name: target.name, role: target.role, round: room.round };
        match.reverseScanHistory.push(rec);
        match.reverseScanNextRound = room.round + 2;
        match.gundaReverseScanThisNightBy = playerId;
        match.gundaLastReverseScanResult = rec;
        if (!hasUnusedNightGundaOption(match, player, room.round, room.config)) {
            match.gundaSwapDecided[playerId] = true;
        }
        broadcastRoom(room);
        checkNightFactionsComplete(room);
        return;
    }

    if (room.phase === 'night_actions' && type === 'medic_activate_god_mode') {
        if (!player.alive || player.role !== 'medic') return;
        if (!isAbilityEnabled(room.config, 'medicGodMode')) {
            sendToPlayer(room.roomCode, playerId, { type: 'toast', message: 'Medic God Mode is disabled for this lobby.', tone: 'error' });
            return;
        }
        const aliveGundas = match.players.filter(p => p.alive && p.role === 'gunda');
        if (aliveGundas.length < 2) {
            sendToPlayer(room.roomCode, playerId, { type: 'toast', message: 'God Mode requires at least 2 Gundas alive!', tone: 'error' });
            return;
        }
        if ((match.medicSaveCount || 0) < 2) {
            sendToPlayer(room.roomCode, playerId, { type: 'toast', message: `God Mode unlocks after 2 Medic saves (${match.medicSaveCount || 0}/2).`, tone: 'error' });
            return;
        }
        if (match.godModeActivated) return;
        const exposed = pickRandom(aliveGundas);
        if (!exposed) return;
        match.godModeActivated = true;
        match.godModeRound = room.round;
        match.godModeNoticeRound = room.round;
        match.godModeExposedGundaId = exposed.id;
        broadcastToast(room, '⚡ GOD MODE ACTIVATED! Medics have exposed a Gunda!', 'warn');
        broadcastRoom(room);
        return;
    }

    if (room.phase === 'night_actions' && type === 'gunda_powerup_done') {
        if (!player.alive || player.role !== 'gunda') return;
        if (!match.nightResolvedTargets.gunda) return;
        match.gundaSwapDecided[playerId] = true;
        broadcastRoom(room);
        checkNightFactionsComplete(room);
        return;
    }

    if (room.phase === 'discussion' && type === 'citizen_double_vote') {
        if (!player.alive || player.role !== 'citizen') return;
        if (!isAbilityEnabled(room.config, 'citizenDoubleVote')) {
            sendToPlayer(room.roomCode, playerId, { type: 'toast', message: 'Citizen +1 Jury Slam is disabled for this lobby.', tone: 'error' });
            return;
        }
        const targetId = String(msg.targetId || '');
        const target = match.players.find(p => p.alive && p.id === targetId);
        if (!target || match.lockedVotes[playerId]) return;
        if (player.usedDoubleVote) {
            sendToPlayer(room.roomCode, playerId, { type: 'toast', message: 'You already used your 1/game +1 Jury Slam!', tone: 'error' });
            return;
        }
        if (match.doubleVoteUsedRound === room.round) {
            sendToPlayer(room.roomCode, playerId, {
                type: 'toast',
                message: 'A 2x Jury Slam was already secretly armed by another Citizen this round!',
                tone: 'error'
            });
            return;
        }
        player.usedDoubleVote = true;
        match.doubleVoteUsedRound = room.round;
        match.roundDoubleVote = { round: room.round, voterId: player.id, voterName: player.name, targetId: target.id };
        match.lockedVotes[playerId] = target.id;
        sendToPlayer(room.roomCode, playerId, {
            type: 'toast',
            message: `⚖️ Jury Slam armed on ${target.name} (doubles their ballot votes at results!)`,
            tone: 'info'
        });
        const alive = match.players.filter(p => p.alive);
        if (alive.every(p => Boolean(match.lockedVotes[p.id]))) {
            resolveDiscussionVotes(room);
        } else {
            broadcastRoom(room);
        }
        return;
    }

    if (room.phase === 'discussion' && type === 'lock_vote') {
        if (!player.alive || match.lockedVotes[playerId]) return;
        const targetId = msg.targetId === 'abstain' ? 'abstain' : String(msg.targetId || 'abstain');
        if (targetId !== 'abstain' && !match.players.some(p => p.alive && p.id === targetId)) return;

        match.lockedVotes[playerId] = targetId;
        const alive = match.players.filter(p => p.alive);
        if (alive.every(p => Boolean(match.lockedVotes[p.id]))) {
            resolveDiscussionVotes(room);
        } else {
            broadcastRoom(room);
        }
        return;
    }

    if (room.phase === 'detective_inspect' && type === 'ready_reveal') {
        if (!player.alive || player.role !== 'detective') return;
        match.readyMap[playerId] = true;
        const aliveDets = match.players.filter(p => p.alive && p.role === 'detective');
        const connectedDets = aliveDets.filter(p => isPlayerConnected(room.roomCode, p.id));
        const checkList = connectedDets.length ? connectedDets : aliveDets;
        if (checkList.every(p => match.readyMap[p.id])) {
            advanceFromDetectiveInspect(room);
        } else {
            broadcastRoom(room);
        }
        return;
    }

    if (room.phase === 'morning_death_scan' && type === 'ready_reveal') {
        if (!player.alive) return;
        match.readyMap[playerId] = true;
        const aliveList = match.players.filter(p => p.alive);
        const connectedAlive = aliveList.filter(p => isPlayerConnected(room.roomCode, p.id));
        const checkList = connectedAlive.length ? connectedAlive : aliveList;
        if (checkList.every(p => match.readyMap[p.id])) {
            completePostDeathScan(room);
        } else {
            broadcastRoom(room);
        }
        return;
    }

    if (room.phase === 'morning_weapon_clue' && type === 'ready_reveal') {
        if (!player.alive) return;
        match.readyMap[playerId] = true;
        const aliveList = match.players.filter(p => p.alive);
        const connectedAlive = aliveList.filter(p => isPlayerConnected(room.roomCode, p.id));
        const checkList = connectedAlive.length ? connectedAlive : aliveList;
        if (checkList.every(p => match.readyMap[p.id])) {
            advanceFromWeaponClue(room);
        } else {
            broadcastRoom(room);
        }
        return;
    }

    if (room.phase === 'morning_trait_clue' && type === 'ready_reveal') {
        if (!player.alive) return;
        match.readyMap[playerId] = true;
        const aliveList = match.players.filter(p => p.alive);
        const connectedAlive = aliveList.filter(p => isPlayerConnected(room.roomCode, p.id));
        const checkList = connectedAlive.length ? connectedAlive : aliveList;
        if (checkList.every(p => match.readyMap[p.id])) {
            advanceAfterMorningClues(room);
        } else {
            broadcastRoom(room);
        }
        return;
    }

    if (room.phase === 'morning_citizen_reward' && type === 'ready_reveal') {
        if (!player.alive) return;
        match.readyMap[playerId] = true;
        const aliveList = match.players.filter(p => p.alive);
        const connectedAlive = aliveList.filter(p => isPlayerConnected(room.roomCode, p.id));
        const checkList = connectedAlive.length ? connectedAlive : aliveList;
        if (checkList.every(p => match.readyMap[p.id])) {
            enterDiscussionPhase(room);
        } else {
            broadcastRoom(room);
        }
        return;
    }

    if (room.phase === 'vote_result' && type === 'ready_next_night') {
        if (!player.alive) return;
        match.readyMap[playerId] = true;
        const aliveConnected = match.players.filter(p => p.alive && isPlayerConnected(room.roomCode, p.id));
        const checkList = aliveConnected.length ? aliveConnected : match.players.filter(p => p.alive);
        if (room.hostPlayerId === playerId && msg.forceHost) {
            enterNightfallPhase(room);
        } else if (checkList.every(p => match.readyMap[p.id])) {
            enterNightfallPhase(room);
        } else {
            broadcastRoom(room);
        }
    }
}

function resumeRecoveredRoomTimers(room) {
    if (!room || room.status !== 'active' || !room.match) return;
    const now = Date.now();
    const remainingMs = room.phaseEndsAt ? Math.max(500, room.phaseEndsAt - now) : 2500;
    const phase = room.phase;

    if (phase === 'intro') schedulePhaseTimer(room, remainingMs, (r) => r.match?.roleDeckEnabled ? enterRolePickPhase(r) : enterBriefingPhase(r));
    else if (phase === 'role_pick') schedulePhaseTimer(room, remainingMs, finalizeRolePickToBriefing);
    else if (phase === 'briefing') schedulePhaseTimer(room, remainingMs, enterCoverUpPhase);
    else if (phase === 'coverup') schedulePhaseTimer(room, remainingMs, enterNightfallPhase);
    else if (phase === 'nightfall') {
        const needItemVote = room.match.itemVoteCountdown <= 0 &&
            getRemainingCoverings(room.match.coverings).length > 0 &&
            room.match.itemVoteDoneRound !== room.round;
        schedulePhaseTimer(room, remainingMs, (r) => needItemVote ? enterItemVotePhase(r) : enterNightActionsPhase(r));
    } else if (phase === 'item_vote') schedulePhaseTimer(room, remainingMs, resolveItemVote);
    else if (phase === 'item_strip_reveal') schedulePhaseTimer(room, remainingMs, enterNightActionsPhase);
    else if (phase === 'night_actions') schedulePhaseTimer(room, remainingMs, resolveNightActionsOnTimeout);
    else if (phase === 'detective_inspect') schedulePhaseTimer(room, remainingMs, advanceFromDetectiveInspect);
    else if (phase === 'morning_death_scan') schedulePhaseTimer(room, remainingMs, completePostDeathScan);
    else if (phase === 'morning_weapon_clue') schedulePhaseTimer(room, remainingMs, advanceFromWeaponClue);
    else if (phase === 'morning_trait_clue') schedulePhaseTimer(room, remainingMs, advanceAfterMorningClues);
    else if (phase === 'morning_citizen_reward') schedulePhaseTimer(room, remainingMs, enterDiscussionPhase);
    else if (phase === 'dawn_sunrise' || phase === 'morning_eliminated' || phase === 'morning_saved') {
        schedulePhaseTimer(room, 1000, enterDiscussionPhase);
    } else if (phase === 'discussion') schedulePhaseTimer(room, remainingMs, resolveDiscussionVotes);
    else if (phase === 'ballot_count' || phase === 'exec_impact' || phase === 'gunda_killed' || phase === 'innocent_executed' || phase === 'item_accel') {
        schedulePhaseTimer(room, 1000, enterVoteResultPhase);
    } else if (phase === 'vote_result') schedulePhaseTimer(room, remainingMs, enterNightfallPhase);
}

async function startServer({ port = PORT, recoverRooms = true, timerScale = 1 } = {}) {
    activeTimerScale = (Number(timerScale) > 0 && Number(timerScale) <= 1) ? Number(timerScale) : 1;
    await db.initDb();
    if (recoverRooms) {
        const recovered = await db.loadAllRecentRooms();
        recovered.forEach(r => {
            rooms.set(r.roomCode, r);
            resumeRecoveredRoomTimers(r);
        });
        if (recovered.length) {
            console.log(`[server] Recovered ${recovered.length} recent room(s) from database`);
        }
    }

    const cleanupInterval = setInterval(() => {
        db.cleanupExpiredRooms().catch(() => {});
        const cutoff = Date.now() - 1000 * 60 * 60 * 12;
        for (const [code, room] of rooms.entries()) {
            if ((room.updatedAt || 0) < cutoff) {
                clearRoomTimer(code);
                rooms.delete(code);
            }
        }
    }, 1000 * 60 * 30);
    cleanupInterval.unref();

    const app = express();
    app.set('trust proxy', 1);
    app.use(express.json({ limit: '64kb' }));
    app.use((req, res, next) => {
        const origin = req.headers.origin;
        if (origin && /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(origin)) {
            res.setHeader('Access-Control-Allow-Origin', origin);
            res.setHeader('Vary', 'Origin');
            res.setHeader('Access-Control-Allow-Credentials', 'true');
            res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
            res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-Session-Token, X-Debugger-Token, X-OpenAI-Key, X-ElevenLabs-Key');
        }
        if (req.method === 'OPTIONS') return res.sendStatus(204);
        next();
    });

    app.get('/healthz', (req, res) => {
        res.json({ ok: true, db: db.getDbMode(), activeRooms: rooms.size, backendVersion: BACKEND_VERSION });
    });

    let serverElevenQuotaUntil = 0;

    app.get('/api/tts/status', (req, res) => {
        const elConfigured = !!process.env.ELEVENLABS_API_KEY;
        const elHealthy = elConfigured && Date.now() >= serverElevenQuotaUntil;
        const provider = elHealthy ? 'elevenlabs' : (process.env.OPENAI_API_KEY ? 'openai' : 'browser');
        res.json({
            neuralEnabled: provider !== 'browser',
            provider,
            quotaExhausted: elConfigured && !elHealthy,
            fallbackProvider: 'free_default_ai',
            voice: provider === 'openai' ? (process.env.OPENAI_TTS_VOICE || 'onyx') : (provider === 'elevenlabs' ? (process.env.ELEVENLABS_VOICE_ID || 'pNInz6obpgDQGcFmaJgB') : null)
        });
    });

    app.post('/api/tts/elevenlabs-voices', async (req, res) => {
        try {
            const key = String(req.headers['x-elevenlabs-key'] || process.env.ELEVENLABS_API_KEY || '').trim();
            if (!key) return res.status(400).json({ error: 'ElevenLabs API key required.' });
            const elRes = await fetch('https://api.elevenlabs.io/v1/voices', {
                headers: { 'xi-api-key': key }
            });
            if (!elRes.ok) {
                const txt = await elRes.text().catch(() => '');
                return res.status(elRes.status).json({ error: `ElevenLabs auth/fetch error: ${txt.slice(0, 140)}` });
            }
            const data = await elRes.json();
            const RECOMMENDED_ORDER = {
                'pNInz6obpgDQGcFmaJgB': 1, // Adam - Dominant, Firm
                'TX3LPaxmHKxFdv7VOQHJ': 2, // Liam - Energetic, Social Media Creator
                'N2lVS1w4EtoT3dr4eOWO': 3, // Callum - Husky Trickster
                'CwhRBWXzGAHq8TQ4Fs17': 4, // Roger - Laid-Back, Casual, Resonant
                'iP95p4xoKVk53GoZ742B': 5, // Chris - Charming, Down-to-Earth
                'nPczCjzI2devNBz1zQrb': 6, // Brian - Deep, Resonant
                'SOYHLrjzK2X1ezoPC6cr': 7  // Harry - Fierce Warrior
            };
            const voices = (data.voices || [])
                .filter(v => (v.category || 'premade') === 'premade')
                .map(v => ({
                    voiceId: v.voice_id,
                    name: v.name,
                    category: v.category || '',
                    accent: v.labels?.accent || '',
                    gender: v.labels?.gender || '',
                    description: v.labels?.description || v.labels?.['use case'] || '',
                    recommendedRank: RECOMMENDED_ORDER[v.voice_id] || 999
                }))
                .sort((a, b) => a.recommendedRank - b.recommendedRank || a.name.localeCompare(b.name));
            return res.json({ voices });
        } catch (err) {
            return res.status(500).json({ error: 'Could not load ElevenLabs voices.' });
        }
    });

    app.post('/api/tts', async (req, res) => {
        try {
            const rawText = String(req.body?.text || '').replace(/\s+/g, ' ').trim().slice(0, 600);
            if (!rawText) return res.status(400).json({ error: 'Text is required.' });

            const clientElevenKey = String(req.headers['x-elevenlabs-key'] || '').trim();
            const clientOpenAiKey = String(req.headers['x-openai-key'] || '').trim();
            const serverElevenKey = (Date.now() >= serverElevenQuotaUntil) ? String(process.env.ELEVENLABS_API_KEY || '').trim() : '';
            const elevenKey = String(clientElevenKey || serverElevenKey || '').trim();
            const openAiKey = String(process.env.OPENAI_API_KEY || clientOpenAiKey || '').trim();

            if (!elevenKey && !openAiKey) {
                return res.json({ fallback: true, quotaExhausted: Date.now() < serverElevenQuotaUntil, provider: 'free_default_ai' });
            }

            const voiceId = String(req.body?.voiceId || process.env.ELEVENLABS_VOICE_ID || 'pNInz6obpgDQGcFmaJgB').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 48) || 'pNInz6obpgDQGcFmaJgB';
            const openAiVoice = String(req.body?.voice || process.env.OPENAI_TTS_VOICE || 'onyx').replace(/[^a-z0-9_-]/gi, '').slice(0, 24) || 'onyx';
            const openAiModel = String(process.env.OPENAI_TTS_MODEL || 'gpt-4o-mini-tts').trim();
            let useEleven = !!clientElevenKey || (!clientOpenAiKey && !!elevenKey);
            let cacheKey = useEleven
                ? `el:${voiceId}:${rawText}`
                : `oa:${openAiModel}:${openAiVoice}:${rawText}`;

            if (ttsAudioCache.has(cacheKey)) {
                const cached = ttsAudioCache.get(cacheKey);
                res.setHeader('Content-Type', 'audio/mpeg');
                res.setHeader('Cache-Control', 'public, max-age=3600');
                return res.send(cached);
            }

            let audioBuf = null;
            if (useEleven) {
                const elRes = await fetch(`https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(voiceId)}`, {
                    method: 'POST',
                    headers: {
                        'xi-api-key': elevenKey,
                        'Content-Type': 'application/json',
                        Accept: 'audio/mpeg'
                    },
                    body: JSON.stringify({
                        text: rawText,
                        model_id: String(process.env.ELEVENLABS_MODEL_ID || 'eleven_flash_v2_5').trim(),
                        voice_settings: { stability: 0.28, similarity_boost: 0.78, style: 0.75, use_speaker_boost: true }
                    })
                });
                if (!elRes.ok) {
                    const errTxt = await elRes.text().catch(() => '');
                    const isQuotaOrLimit = [401, 402].includes(elRes.status) || /quota|credit|exceeded/i.test(errTxt);
                    if (isQuotaOrLimit && !clientElevenKey) {
                        serverElevenQuotaUntil = Date.now() + 10 * 60 * 1000;
                    }
                    if (openAiKey) {
                        useEleven = false;
                        cacheKey = `oa:${openAiModel}:${openAiVoice}:${rawText}`;
                    } else {
                        return res.json({ fallback: true, quotaExhausted: isQuotaOrLimit, provider: 'free_default_ai', error: `ElevenLabs error ${elRes.status}: ${errTxt.slice(0, 120)}` });
                    }
                } else {
                    audioBuf = Buffer.from(await elRes.arrayBuffer());
                }
            }
            if (!audioBuf && openAiKey) {
                const body = {
                    model: openAiModel,
                    voice: openAiVoice,
                    input: rawText,
                    response_format: 'mp3'
                };
                if (openAiModel.includes('gpt-4o')) {
                    body.instructions = TTS_DRUSKI_INSTRUCTIONS;
                }
                const oaRes = await fetch('https://api.openai.com/v1/audio/speech', {
                    method: 'POST',
                    headers: {
                        Authorization: `Bearer ${openAiKey}`,
                        'Content-Type': 'application/json'
                    },
                    body: JSON.stringify(body)
                });
                if (!oaRes.ok) {
                    const errTxt = await oaRes.text().catch(() => '');
                    return res.json({ fallback: true, provider: 'free_default_ai', error: `OpenAI TTS error ${oaRes.status}: ${errTxt.slice(0, 120)}` });
                }
                audioBuf = Buffer.from(await oaRes.arrayBuffer());
            }
            if (!audioBuf) {
                return res.json({ fallback: true, quotaExhausted: true, provider: 'free_default_ai' });
            }

            if (ttsAudioCache.size >= 50) {
                const firstKey = ttsAudioCache.keys().next().value;
                ttsAudioCache.delete(firstKey);
            }
            ttsAudioCache.set(cacheKey, audioBuf);
            res.setHeader('Content-Type', 'audio/mpeg');
            res.setHeader('Cache-Control', 'public, max-age=3600');
            return res.send(audioBuf);
        } catch (err) {
            return res.status(500).json({ fallback: true, error: 'TTS request failed.' });
        }
    });

    try {
        const registerDebuggerRoutes = require('./debugger-routes');
        registerDebuggerRoutes({
            app,
            path,
            fs,
            crypto,
            rooms,
            roomTimers,
            botTimers,
            roomSockets,
            db,
            constants: { WEAPONS, HAIR_OPTIONS, EYE_COLORS, BEARDS, SHIRTS, PANTS, ABILITY_KEYS, COVERING_KEYS, MAX_ROOM_PLAYERS },
            helpers: {
                normalizeConfig,
                computeRecommendedAbilities,
                startMatchInRoom,
                broadcastRoom,
                schedulePhaseTimer,
                clearRoomTimer,
                enterNightfallPhase,
                enterItemVotePhase,
                resolveItemVote,
                enterNightActionsPhase,
                resolveNightActions,
                resolveNightActionsOnTimeout,
                advanceFromDetectiveInspect,
                completeMorningOutcome,
                completePostDeathScan,
                enterMorningWeaponClue,
                advanceFromWeaponClue,
                enterMorningTraitClue,
                enterDiscussionPhase,
                resolveDiscussionVotes,
                enterVoteResultPhase,
                enterCoverUpPhase,
                enterRolePickPhase,
                enterBriefingPhase,
                finalizeRolePickToBriefing,
                assignFactionSpecialists,
                rebalanceTownCoverForMatch,
                pickUniquePlayerIcon,
                generateRoomCode,
                getPlayerTraits,
                syncBotsInLobby,
                buildSanitizedView,
                checkWinConditions,
                finishMatch,
                getRemainingCoverings,
                handleWsAction,
                getEligibleNightTargets,
                isDoubleStrikeRound
            },
            stories: require('./stories')
        });
    } catch (err) {
        console.warn('[server] Debugger routes not mounted:', err.message);
    }

    const publicDir = path.join(__dirname, 'public');
    app.get(['/manifest.webmanifest', '/manifest.json'], (req, res) => {
        res.setHeader('Content-Type', 'application/manifest+json; charset=utf-8');
        res.setHeader('Cache-Control', 'public, max-age=3600');
        res.sendFile(path.join(publicDir, 'manifest.webmanifest'));
    });
    app.get(['/apple-touch-icon.png', '/apple-touch-icon-precomposed.png'], (req, res) => {
        res.setHeader('Cache-Control', 'public, max-age=86400');
        res.sendFile(path.join(publicDir, 'apple-touch-icon.png'));
    });
    app.get('/icon-192.png', (req, res) => {
        res.setHeader('Cache-Control', 'public, max-age=86400');
        res.sendFile(path.join(publicDir, 'icon-192.png'));
    });
    app.get('/icon-512.png', (req, res) => {
        res.setHeader('Cache-Control', 'public, max-age=86400');
        res.sendFile(path.join(publicDir, 'icon-512.png'));
    });

    app.get(['/', '/join/:roomCode'], (req, res) => {
        res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
        res.sendFile(path.join(__dirname, 'index.html'));
    });

    app.get('/api/identity', async (req, res) => {
        try {
            const player = await db.resolveOrCreatePlayer({
                sessionToken: extractSessionToken(req),
                ipAddress: getClientIp(req),
                preferredName: req.query.name
            });
            setSessionCookie(res, player.sessionToken);
            res.json({
                playerId: player.id,
                displayName: player.displayName,
                ipAddress: player.ipAddress,
                sessionToken: player.sessionToken,
                gamesPlayed: player.gamesPlayed,
                wins: player.wins,
                backendVersion: BACKEND_VERSION
            });
        } catch (err) {
            console.error('[api] /api/identity error:', err);
            res.status(500).json({ error: 'Failed to resolve player identity' });
        }
    });

    app.post('/api/identity/name', async (req, res) => {
        try {
            const player = await db.resolveOrCreatePlayer({
                sessionToken: extractSessionToken(req),
                ipAddress: getClientIp(req),
                preferredName: req.body && req.body.displayName
            });
            const displayName = await db.updatePlayerName(player.id, req.body && req.body.displayName);
            setSessionCookie(res, player.sessionToken);

            // Sync updated name in any waiting lobby
            for (const room of rooms.values()) {
                if (room.phase === 'lobby') {
                    const member = room.lobby.find(m => m.id === player.id);
                    if (member) {
                        member.name = displayName;
                        broadcastRoom(room);
                    }
                }
            }

            res.json({
                playerId: player.id,
                displayName,
                ipAddress: player.ipAddress,
                sessionToken: player.sessionToken
            });
        } catch (err) {
            console.error('[api] /api/identity/name error:', err);
            res.status(500).json({ error: 'Failed to update display name' });
        }
    });

    app.post('/api/rooms', async (req, res) => {
        try {
            const body = req.body || {};
            const player = await db.resolveOrCreatePlayer({
                sessionToken: extractSessionToken(req),
                ipAddress: getClientIp(req),
                preferredName: body.displayName
            });
            setSessionCookie(res, player.sessionToken);

            const roomCode = generateRoomCode();
            const config = normalizeConfig(body.config || body);
            const isBroadcast = !!config.broadcastMode;
            const room = {
                roomCode,
                hostPlayerId: player.id,
                status: 'lobby',
                locked: false,
                phase: 'lobby',
                round: 1,
                config,
                lobby: isBroadcast
                    ? []
                    : [{ id: player.id, name: player.displayName, avatarEmoji: pickUniquePlayerIcon([]), isBot: false, joinedAt: Date.now() }],
                lobbyChat: [],
                match: null,
                phaseStartedAt: Date.now(),
                phaseEndsAt: null,
                createdAt: Date.now(),
                updatedAt: Date.now()
            };
            syncBotsInLobby(room);

            rooms.set(roomCode, room);
            await db.saveRoom(room);
            res.status(201).json({
                roomCode,
                invitePath: `/?room=${roomCode}`,
                isBroadcastHost: isBroadcast,
                playerId: player.id,
                sessionToken: player.sessionToken,
                displayName: player.displayName
            });
        } catch (err) {
            console.error('[api] POST /api/rooms error:', err);
            res.status(500).json({ error: 'Could not create room' });
        }
    });

    app.get('/api/rooms/:code', async (req, res) => {
        try {
            const code = String(req.params.code || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
            const room = rooms.get(code);
            if (!room) {
                return res.status(404).json({
                    exists: false,
                    joinable: false,
                    reason: 'closed',
                    roomCode: code,
                    error: 'This room was closed or does not exist.'
                });
            }

            const tok = extractSessionToken(req);
            const player = tok ? await db.getPlayerByToken(tok) : null;
            const isBroadcastHost = !!(player && room.config?.broadcastMode && room.hostPlayerId === player.id);
            const isMember = !!(player && (
                isBroadcastHost ||
                room.lobby.some(m => m.id === player.id) ||
                (room.match && room.match.players.some(p => p.id === player.id))
            ));

            if ((room.status !== 'lobby' || room.locked) && !isMember) {
                return res.json({
                    exists: true,
                    joinable: false,
                    reason: 'started',
                    locked: true,
                    roomCode: code,
                    status: room.status,
                    playerCount: room.lobby.length,
                    maxPlayers: MAX_ROOM_PLAYERS,
                    error: 'This lobby is locked — match already started.'
                });
            }
            const humanCount = room.lobby.filter(m => !m.isBot).length;
            if (humanCount >= MAX_ROOM_PLAYERS && !isMember) {
                return res.json({
                    exists: true,
                    joinable: false,
                    reason: 'full',
                    roomCode: code,
                    status: room.status,
                    playerCount: humanCount,
                    maxPlayers: MAX_ROOM_PLAYERS,
                    error: `This room is full (${MAX_ROOM_PLAYERS} / ${MAX_ROOM_PLAYERS} human players).`
                });
            }
            return res.json({
                exists: true,
                joinable: true,
                reason: isMember ? 'rejoin' : 'open',
                isMember,
                isBroadcastHost,
                broadcastMode: !!room.config?.broadcastMode,
                roomCode: code,
                status: room.status,
                playerCount: room.lobby.length,
                maxPlayers: MAX_ROOM_PLAYERS
            });
        } catch (err) {
            console.error('[api] GET /api/rooms/:code error:', err);
            res.status(500).json({ exists: false, joinable: false, reason: 'error', error: 'Could not check room status.' });
        }
    });

    app.post('/api/rooms/:code/join', async (req, res) => {
        try {
            const code = String(req.params.code || '').trim().toUpperCase();
            const room = rooms.get(code);
            if (!room) {
                return res.status(404).json({ error: 'Game room not found. Check the Room ID and try again.' });
            }

            const body = req.body || {};
            const player = await db.resolveOrCreatePlayer({
                sessionToken: extractSessionToken(req),
                ipAddress: getClientIp(req),
                preferredName: body.displayName
            });
            setSessionCookie(res, player.sessionToken);

            const isBroadcastHost = Boolean(room.config?.broadcastMode && room.hostPlayerId === player.id);
            if (isBroadcastHost) {
                return res.json({
                    roomCode: code,
                    reconnected: true,
                    isBroadcastHost: true,
                    playerId: player.id,
                    sessionToken: player.sessionToken,
                    displayName: player.displayName
                });
            }

            const existingLobbyMember = room.lobby.find(m => m.id === player.id);
            const existingMatchMember = room.match && room.match.players.find(p => p.id === player.id);

            if (room.status !== 'lobby' || room.locked) {
                if (existingMatchMember) {
                    return res.json({
                        roomCode: code,
                        reconnected: true,
                        playerId: player.id,
                        sessionToken: player.sessionToken,
                        displayName: existingMatchMember.name
                    });
                }
                return res.status(409).json({ error: 'This lobby is locked — match already started.' });
            }

            if (existingLobbyMember) {
                if (body.displayName) {
                    existingLobbyMember.name = db.sanitizeDisplayName(body.displayName, existingLobbyMember.name);
                }
            } else {
                const humanCount = room.lobby.filter(m => !m.isBot).length;
                if (humanCount >= MAX_ROOM_PLAYERS) {
                    return res.status(409).json({ error: `Room is full (max ${MAX_ROOM_PLAYERS} human players).` });
                }
                // Disambiguate identical display names cleanly within the room
                let assignedName = player.displayName;
                const usedLower = new Set(room.lobby.map(m => m.name.toLowerCase()));
                if (usedLower.has(assignedName.toLowerCase())) {
                    let suffix = 2;
                    while (usedLower.has(`${assignedName} (${suffix})`.toLowerCase())) suffix += 1;
                    assignedName = `${assignedName.slice(0, 14)} (${suffix})`;
                }
                room.lobby.push({
                    id: player.id,
                    name: assignedName,
                    avatarEmoji: pickUniquePlayerIcon(room.lobby),
                    isBot: false,
                    joinedAt: Date.now()
                });
                syncBotsInLobby(room);
            }

            await db.saveRoom(room);
            broadcastRoom(room);

            return res.json({
                roomCode: code,
                playerId: player.id,
                sessionToken: player.sessionToken,
                displayName: player.displayName
            });
        } catch (err) {
            console.error('[api] POST /api/rooms/:code/join error:', err);
            res.status(500).json({ error: 'Could not join room' });
        }
    });

    app.post('/api/rooms/:code/leave', async (req, res) => {
        try {
            const code = String(req.params.code || '').trim().toUpperCase();
            const room = rooms.get(code);
            if (!room) return res.json({ ok: true });

            const token = extractSessionToken(req);
            const player = await db.getPlayerByToken(token);
            if (!player) return res.json({ ok: true });

            if (room.config?.broadcastMode && room.hostPlayerId === player.id) {
                broadcastToast(room, 'Broadcast Host ended the room.', 'warn');
                clearRoomTimer(code);
                rooms.delete(code);
                return res.json({ ok: true, closed: true });
            }

            if (room.phase === 'lobby') {
                room.lobby = room.lobby.filter(m => m.id !== player.id);
                const remainingHumans = room.lobby.filter(m => !m.isBot);
                const broadcastAlive = Boolean(room.config?.broadcastMode && isPlayerConnected(code, room.hostPlayerId));
                if (remainingHumans.length === 0 && !broadcastAlive) {
                    clearRoomTimer(code);
                    rooms.delete(code);
                    return res.json({ ok: true, closed: true });
                }
                if (room.hostPlayerId === player.id && remainingHumans.length > 0 && !room.config?.broadcastMode) {
                    room.hostPlayerId = remainingHumans[0].id;
                }
                syncBotsInLobby(room);
                await db.saveRoom(room);
                broadcastRoom(room);
            }
            res.json({ ok: true });
        } catch (err) {
            res.status(500).json({ error: 'Failed to leave room' });
        }
    });

    const server = http.createServer(app);
    const wss = new WebSocketServer({ server, path: '/ws' });

    wss.on('connection', async (ws, req) => {
        let boundRoomCode = null;
        let boundPlayerId = null;

        try {
            const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
            const roomCode = (url.searchParams.get('room') || '').trim().toUpperCase();
            const token = (url.searchParams.get('token') || extractSessionToken(req) || '').trim();
            const player = await db.getPlayerByToken(token);
            const room = rooms.get(roomCode);

            if (!player || !room) {
                ws.send(JSON.stringify({ type: 'error', error: 'Invalid room or session' }));
                ws.close(4001, 'Invalid session');
                return;
            }

            const isBroadcastHost = Boolean(room.config?.broadcastMode && room.hostPlayerId === player.id);
            const inRoom = isBroadcastHost || room.lobby.some(m => m.id === player.id) ||
                (room.match && room.match.players.some(p => p.id === player.id));
            if (!inRoom || ((room.status !== 'lobby' || room.locked) && !isBroadcastHost && !(room.match && room.match.players.some(p => p.id === player.id)))) {
                ws.send(JSON.stringify({ type: 'error', error: (room.status !== 'lobby' || room.locked) ? 'This lobby is locked — match already started.' : 'You are not a member of this room' }));
                ws.close(4003, 'Lobby locked or not in room');
                return;
            }

            boundRoomCode = roomCode;
            boundPlayerId = player.id;

            if (!roomSockets.has(roomCode)) roomSockets.set(roomCode, new Map());
            const byPlayer = roomSockets.get(roomCode);
            if (!byPlayer.has(player.id)) byPlayer.set(player.id, new Set());
            byPlayer.get(player.id).add(ws);

            broadcastRoom(room);
        } catch (err) {
            console.error('[ws] connect error:', err);
            ws.close(1011, 'Server error');
            return;
        }

        ws.on('message', (raw) => {
            try {
                const msg = JSON.parse(String(raw || '{}'));
                if (msg.type === 'ping') {
                    ws.send(JSON.stringify({ type: 'pong', serverNow: Date.now() }));
                    return;
                }
                const room = rooms.get(boundRoomCode);
                if (!room) return;
                handleWsAction(room, boundPlayerId, msg);
            } catch (err) {
                console.error('[ws message error]', err?.stack || err);
            }
        });

        ws.on('close', () => {
            if (!boundRoomCode || !boundPlayerId) return;
            const byPlayer = roomSockets.get(boundRoomCode);
            if (byPlayer && byPlayer.has(boundPlayerId)) {
                const set = byPlayer.get(boundPlayerId);
                set.delete(ws);
                if (set.size === 0) byPlayer.delete(boundPlayerId);
                if (byPlayer.size === 0) roomSockets.delete(boundRoomCode);
            }
            const room = rooms.get(boundRoomCode);
            if (room) broadcastRoom(room);
        });
    });

    await new Promise((resolve) => {
        server.listen(port, () => {
            const actualPort = server.address()?.port || port;
            console.log(`[server] Gunda multiplayer listening on http://localhost:${actualPort} (DB: ${db.getDbMode()})`);
            resolve();
        });
    });

    return {
        server,
        wss,
        app,
        rooms,
        port: server.address()?.port || port,
        async close() {
            activeTimerScale = 1;
            clearInterval(cleanupInterval);
            for (const code of Array.from(rooms.keys())) {
                clearRoomTimer(code);
                rooms.delete(code);
            }
            for (const setMap of roomSockets.values()) {
                for (const sockSet of setMap.values()) {
                    for (const sock of sockSet) {
                        try { sock.terminate(); } catch (_) {}
                    }
                }
            }
            roomSockets.clear();
            await new Promise(resolve => wss.close(() => resolve()));
            await new Promise(resolve => server.close(() => resolve()));
        }
    };
}

if (require.main === module) {
    startServer().catch(err => {
        console.error('Fatal startup error:', err);
        process.exit(1);
    });
}

module.exports = {
    startServer,
    normalizeConfig,
    syncBotsInLobby,
    validateRoomStart,
    computeRecommendedAbilities,
    buildSanitizedView,
    ABILITY_KEYS,
    createCitizenCodebreakerPuzzle,
    evaluateCodebreakerGuess,
    createCitizenFuseboxPuzzle,
    checkFuseboxFlow,
    rooms,
    MAX_ROOM_PLAYERS,
    MAX_ROLE_COUNT,
    WEAPONS,
    HAIR_OPTIONS,
    EYE_COLORS,
    BEARDS,
    SHIRTS,
    PLAYER_AVATAR_ICONS
};
