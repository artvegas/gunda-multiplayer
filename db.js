'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const DEFAULT_DATA_DIR = path.join(__dirname, 'data');
const LOCAL_DB_PATH = process.env.GUNDA_DB_PATH
    ? path.resolve(process.env.GUNDA_DB_PATH)
    : path.join(process.env.GUNDA_DATA_DIR ? path.resolve(process.env.GUNDA_DATA_DIR) : DEFAULT_DATA_DIR, 'gunda-db.json');
const DATA_DIR = path.dirname(LOCAL_DB_PATH);

let pool = null;
let mode = 'local';
let localStore = {
    players: {},     // id -> player
    tokens: {},      // sessionToken -> id
    rooms: {}        // roomCode -> { roomCode, hostPlayerId, status, config, phase, round, state, seats: [{ playerId, seatIndex, joinedAt }], createdAt, updatedAt }
};
let localSavePending = false;
let localSaveScheduled = false;

function flushLocalStoreSync() {
    try {
        if (!fs.existsSync(DATA_DIR)) {
            fs.mkdirSync(DATA_DIR, { recursive: true });
        }
        const tmpPath = `${LOCAL_DB_PATH}.tmp`;
        fs.writeFileSync(tmpPath, JSON.stringify(localStore, null, 2), 'utf8');
        fs.renameSync(tmpPath, LOCAL_DB_PATH);
        localSavePending = false;
    } catch (err) {
        console.error('[db] failed saving local store:', err);
    }
}

function scheduleLocalSave() {
    localSavePending = true;
    if (localSaveScheduled) return;
    localSaveScheduled = true;
    setTimeout(() => {
        localSaveScheduled = false;
        if (localSavePending) flushLocalStoreSync();
    }, 150);
}

function sanitizeDisplayName(name, fallback = 'Player') {
    const cleaned = String(name || '').replace(/\s+/g, ' ').trim().slice(0, 18);
    return cleaned || fallback;
}

async function initDb() {
    const dbUrl = (process.env.DATABASE_URL || '').trim();
    if (dbUrl) {
        const { Pool } = require('pg');
        const useSsl = process.env.DATABASE_SSL !== 'false';
        pool = new Pool({
            connectionString: dbUrl,
            ssl: useSsl ? { rejectUnauthorized: false } : false
        });

        await pool.query(`
            CREATE TABLE IF NOT EXISTS players (
                id TEXT PRIMARY KEY,
                ip_address TEXT NOT NULL,
                session_token TEXT UNIQUE NOT NULL,
                display_name TEXT NOT NULL,
                games_played INTEGER NOT NULL DEFAULT 0,
                wins INTEGER NOT NULL DEFAULT 0,
                created_at BIGINT NOT NULL,
                last_seen_at BIGINT NOT NULL
            );
            CREATE INDEX IF NOT EXISTS idx_players_ip ON players (ip_address, last_seen_at DESC);

            CREATE TABLE IF NOT EXISTS rooms (
                room_code TEXT PRIMARY KEY,
                host_player_id TEXT NOT NULL,
                status TEXT NOT NULL,
                config_json JSONB NOT NULL,
                phase TEXT NOT NULL,
                round INTEGER NOT NULL DEFAULT 1,
                state_json JSONB NOT NULL,
                created_at BIGINT NOT NULL,
                updated_at BIGINT NOT NULL
            );
            CREATE INDEX IF NOT EXISTS idx_rooms_updated ON rooms (updated_at DESC);

            CREATE TABLE IF NOT EXISTS room_players (
                room_code TEXT NOT NULL REFERENCES rooms(room_code) ON DELETE CASCADE,
                player_id TEXT NOT NULL REFERENCES players(id) ON DELETE CASCADE,
                seat_index INTEGER NOT NULL,
                joined_at BIGINT NOT NULL,
                PRIMARY KEY (room_code, player_id)
            );
        `);

        mode = 'postgres';
        console.log('[db] Connected to PostgreSQL');
        return;
    }

    mode = 'local';
    if (!fs.existsSync(DATA_DIR)) {
        fs.mkdirSync(DATA_DIR, { recursive: true });
    }
    if (fs.existsSync(LOCAL_DB_PATH)) {
        try {
            const parsed = JSON.parse(fs.readFileSync(LOCAL_DB_PATH, 'utf8'));
            if (parsed && typeof parsed === 'object') {
                localStore.players = parsed.players || {};
                localStore.tokens = parsed.tokens || {};
                localStore.rooms = parsed.rooms || {};
            }
        } catch (err) {
            console.warn('[db] Corrupt local DB ignored, starting fresh:', err.message);
        }
    }
    console.log(`[db] Using local JSON store at ${LOCAL_DB_PATH}`);
}

function getDbMode() {
    return mode;
}

async function resolveOrCreatePlayer({ sessionToken, ipAddress, preferredName }) {
    const now = Date.now();
    const normIp = String(ipAddress || 'unknown').trim() || 'unknown';
    const cleanToken = (sessionToken && typeof sessionToken === 'string') ? sessionToken.trim() : '';

    if (mode === 'postgres') {
        if (cleanToken) {
            const existing = await pool.query(
                `SELECT id, ip_address, session_token, display_name, games_played, wins, created_at, last_seen_at
                 FROM players WHERE session_token = $1 LIMIT 1`,
                [cleanToken]
            );
            if (existing.rows.length > 0) {
                const row = existing.rows[0];
                const nextName = preferredName ? sanitizeDisplayName(preferredName, row.display_name) : row.display_name;
                await pool.query(
                    `UPDATE players SET ip_address = $1, display_name = $2, last_seen_at = $3 WHERE id = $4`,
                    [normIp, nextName, now, row.id]
                );
                return {
                    id: row.id,
                    ipAddress: normIp,
                    sessionToken: row.session_token,
                    displayName: nextName,
                    gamesPlayed: Number(row.games_played || 0),
                    wins: Number(row.wins || 0)
                };
            }
        }

        // Look up most recent profile for this IP to suggest prior display name (still distinct session token so roommates on same Wi-Fi never collide)
        let defaultName = 'Player';
        const byIp = await pool.query(
            `SELECT display_name FROM players WHERE ip_address = $1 ORDER BY last_seen_at DESC LIMIT 1`,
            [normIp]
        );
        if (byIp.rows.length > 0 && byIp.rows[0].display_name) {
            defaultName = byIp.rows[0].display_name;
        }

        const newId = `plr_${crypto.randomUUID()}`;
        const newToken = crypto.randomBytes(24).toString('hex');
        const finalName = preferredName ? sanitizeDisplayName(preferredName, defaultName) : defaultName;

        await pool.query(
            `INSERT INTO players (id, ip_address, session_token, display_name, games_played, wins, created_at, last_seen_at)
             VALUES ($1, $2, $3, $4, 0, 0, $5, $5)`,
            [newId, normIp, newToken, finalName, now]
        );
        return {
            id: newId,
            ipAddress: normIp,
            sessionToken: newToken,
            displayName: finalName,
            gamesPlayed: 0,
            wins: 0
        };
    }

    // Local store mode
    if (cleanToken && localStore.tokens[cleanToken]) {
        const existingId = localStore.tokens[cleanToken];
        const p = localStore.players[existingId];
        if (p) {
            p.ipAddress = normIp;
            p.lastSeenAt = now;
            if (preferredName) p.displayName = sanitizeDisplayName(preferredName, p.displayName);
            scheduleLocalSave();
            return {
                id: p.id,
                ipAddress: p.ipAddress,
                sessionToken: p.sessionToken,
                displayName: p.displayName,
                gamesPlayed: Number(p.gamesPlayed || 0),
                wins: Number(p.wins || 0)
            };
        }
    }

    const recentSameIp = Object.values(localStore.players)
        .filter(p => p.ipAddress === normIp)
        .sort((a, b) => (b.lastSeenAt || 0) - (a.lastSeenAt || 0))[0];
    const defaultName = recentSameIp ? recentSameIp.displayName : 'Player';

    const newId = `plr_${crypto.randomUUID()}`;
    const newToken = crypto.randomBytes(24).toString('hex');
    const finalName = preferredName ? sanitizeDisplayName(preferredName, defaultName) : defaultName;

    localStore.players[newId] = {
        id: newId,
        ipAddress: normIp,
        sessionToken: newToken,
        displayName: finalName,
        gamesPlayed: 0,
        wins: 0,
        createdAt: now,
        lastSeenAt: now
    };
    localStore.tokens[newToken] = newId;
    scheduleLocalSave();

    return {
        id: newId,
        ipAddress: normIp,
        sessionToken: newToken,
        displayName: finalName,
        gamesPlayed: 0,
        wins: 0
    };
}

async function getPlayerByToken(sessionToken) {
    const cleanToken = (sessionToken && typeof sessionToken === 'string') ? sessionToken.trim() : '';
    if (!cleanToken) return null;
    if (mode === 'postgres') {
        const res = await pool.query(
            `SELECT id, ip_address, session_token, display_name, games_played, wins
             FROM players WHERE session_token = $1 LIMIT 1`,
            [cleanToken]
        );
        if (!res.rows.length) return null;
        const r = res.rows[0];
        return {
            id: r.id,
            ipAddress: r.ip_address,
            sessionToken: r.session_token,
            displayName: r.display_name,
            gamesPlayed: Number(r.games_played || 0),
            wins: Number(r.wins || 0)
        };
    }
    const id = localStore.tokens[cleanToken];
    if (!id || !localStore.players[id]) return null;
    const p = localStore.players[id];
    return {
        id: p.id,
        ipAddress: p.ipAddress,
        sessionToken: p.sessionToken,
        displayName: p.displayName,
        gamesPlayed: Number(p.gamesPlayed || 0),
        wins: Number(p.wins || 0)
    };
}

async function updatePlayerName(playerId, displayName) {
    const clean = sanitizeDisplayName(displayName);
    const now = Date.now();
    if (mode === 'postgres') {
        await pool.query(
            `UPDATE players SET display_name = $1, last_seen_at = $2 WHERE id = $3`,
            [clean, now, playerId]
        );
        return clean;
    }
    if (localStore.players[playerId]) {
        localStore.players[playerId].displayName = clean;
        localStore.players[playerId].lastSeenAt = now;
        scheduleLocalSave();
    }
    return clean;
}

async function incrementPlayerStats(participantIds, winnerIds) {
    const pIds = Array.from(new Set(participantIds || []));
    const wSet = new Set(winnerIds || []);
    if (!pIds.length) return;
    if (mode === 'postgres') {
        await pool.query(
            `UPDATE players SET games_played = games_played + 1 WHERE id = ANY($1::text[])`,
            [pIds]
        );
        if (wSet.size > 0) {
            await pool.query(
                `UPDATE players SET wins = wins + 1 WHERE id = ANY($1::text[])`,
                [Array.from(wSet)]
            );
        }
        return;
    }
    pIds.forEach(id => {
        if (!localStore.players[id]) return;
        localStore.players[id].gamesPlayed = Number(localStore.players[id].gamesPlayed || 0) + 1;
        if (wSet.has(id)) {
            localStore.players[id].wins = Number(localStore.players[id].wins || 0) + 1;
        }
    });
    scheduleLocalSave();
}

async function saveRoom(room) {
    if (!room || !room.roomCode) return;
    const now = Date.now();
    room.updatedAt = now;
    if (!room.createdAt) room.createdAt = now;

    const serializableState = {
        lobby: room.lobby,
        match: room.match
    };

    if (mode === 'postgres') {
        const client = await pool.connect();
        try {
            await client.query('BEGIN');
            await client.query(
                `INSERT INTO rooms (room_code, host_player_id, status, config_json, phase, round, state_json, created_at, updated_at)
                 VALUES ($1, $2, $3, $4::jsonb, $5, $6, $7::jsonb, $8, $9)
                 ON CONFLICT (room_code) DO UPDATE SET
                   host_player_id = EXCLUDED.host_player_id,
                   status = EXCLUDED.status,
                   config_json = EXCLUDED.config_json,
                   phase = EXCLUDED.phase,
                   round = EXCLUDED.round,
                   state_json = EXCLUDED.state_json,
                   updated_at = EXCLUDED.updated_at`,
                [
                    room.roomCode,
                    room.hostPlayerId,
                    room.status,
                    JSON.stringify(room.config),
                    room.phase,
                    room.round || 1,
                    JSON.stringify(serializableState),
                    room.createdAt,
                    now
                ]
            );
            await client.query(`DELETE FROM room_players WHERE room_code = $1`, [room.roomCode]);
            for (let i = 0; i < room.lobby.length; i++) {
                const member = room.lobby[i];
                await client.query(
                    `INSERT INTO room_players (room_code, player_id, seat_index, joined_at)
                     VALUES ($1, $2, $3, $4)
                     ON CONFLICT (room_code, player_id) DO UPDATE SET seat_index = EXCLUDED.seat_index`,
                    [room.roomCode, member.id, i, member.joinedAt || now]
                );
            }
            await client.query('COMMIT');
        } catch (err) {
            await client.query('ROLLBACK').catch(() => {});
            console.error('[db] saveRoom error:', err);
        } finally {
            client.release();
        }
        return;
    }

    localStore.rooms[room.roomCode] = {
        roomCode: room.roomCode,
        hostPlayerId: room.hostPlayerId,
        status: room.status,
        config: room.config,
        phase: room.phase,
        round: room.round || 1,
        state: serializableState,
        createdAt: room.createdAt,
        updatedAt: now
    };
    scheduleLocalSave();
}

async function loadAllRecentRooms(maxAgeMs = 1000 * 60 * 60 * 12) {
    const cutoff = Date.now() - maxAgeMs;
    if (mode === 'postgres') {
        const res = await pool.query(
            `SELECT room_code, host_player_id, status, config_json, phase, round, state_json, created_at, updated_at
             FROM rooms WHERE updated_at >= $1 ORDER BY updated_at DESC`,
            [cutoff]
        );
        return res.rows.map(r => ({
            roomCode: r.room_code,
            hostPlayerId: r.host_player_id,
            status: r.status,
            config: r.config_json || {},
            phase: r.phase || 'lobby',
            round: Number(r.round || 1),
            lobby: (r.state_json && r.state_json.lobby) || [],
            match: (r.state_json && r.state_json.match) || null,
            createdAt: Number(r.created_at),
            updatedAt: Number(r.updated_at)
        }));
    }

    return Object.values(localStore.rooms)
        .filter(r => (r.updatedAt || 0) >= cutoff)
        .map(r => ({
            roomCode: r.roomCode,
            hostPlayerId: r.hostPlayerId,
            status: r.status,
            config: r.config || {},
            phase: r.phase || 'lobby',
            round: Number(r.round || 1),
            lobby: (r.state && r.state.lobby) || [],
            match: (r.state && r.state.match) || null,
            createdAt: r.createdAt,
            updatedAt: r.updatedAt
        }));
}

async function cleanupExpiredRooms(maxAgeMs = 1000 * 60 * 60 * 12) {
    const cutoff = Date.now() - maxAgeMs;
    if (mode === 'postgres') {
        await pool.query(`DELETE FROM rooms WHERE updated_at < $1`, [cutoff]);
        return;
    }
    let changed = false;
    Object.keys(localStore.rooms).forEach(code => {
        if ((localStore.rooms[code].updatedAt || 0) < cutoff) {
            delete localStore.rooms[code];
            changed = true;
        }
    });
    if (changed) scheduleLocalSave();
}

module.exports = {
    initDb,
    getDbMode,
    sanitizeDisplayName,
    resolveOrCreatePlayer,
    getPlayerByToken,
    updatePlayerName,
    incrementPlayerStats,
    saveRoom,
    loadAllRecentRooms,
    cleanupExpiredRooms
};
