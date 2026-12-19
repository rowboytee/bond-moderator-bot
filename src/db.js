// Работа с Cloudflare D1 и кэширование в памяти изолята

import { sanitizeStoredText } from "./utils.js";

const CACHE_TTL_MS = 30000;

let isDbReady = false;
let initPromise = null;
let settingsCache = { data: null, expiresAt: 0 };
let spamCache = { word: { data: null, expiresAt: 0 }, msg: { data: null, expiresAt: 0 } };
let triggersCache = { data: null, expiresAt: 0 };
let ownersCache = { data: null, expiresAt: 0 };
const managedChatsCache = new Set();

export function invalidateSettingsCache() {
    settingsCache = { data: null, expiresAt: 0 };
}

export function invalidateSpamCache(type) {
    if (type && spamCache[type]) {
        spamCache[type] = { data: null, expiresAt: 0 };
    } else {
        spamCache.word = { data: null, expiresAt: 0 };
        spamCache.msg = { data: null, expiresAt: 0 };
    }
}

export function invalidateTriggersCache() {
    triggersCache = { data: null, expiresAt: 0 };
}

export function invalidateOwnersCache() {
    ownersCache = { data: null, expiresAt: 0 };
}

export async function ensureDbReady(db) {
    if (isDbReady) return;
    if (!initPromise) {
        initPromise = initDB(db)
            .then(() => {
                isDbReady = true;
            })
            .catch((err) => {
                initPromise = null;
                throw err;
            });
    }
    await initPromise;
}

export async function initDB(db) {
    const queries = [
        `CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT);`,
        `CREATE TABLE IF NOT EXISTS spam (type TEXT, content TEXT, UNIQUE(type, content));`,
        `CREATE TABLE IF NOT EXISTS warnings (chat_id TEXT, user_id TEXT, count INTEGER, PRIMARY KEY(chat_id, user_id));`,
        `CREATE TABLE IF NOT EXISTS states (user_id TEXT PRIMARY KEY, state TEXT);`,
        `CREATE TABLE IF NOT EXISTS captchas (chat_id TEXT, user_id TEXT, msg_id INTEGER, timestamp INTEGER, PRIMARY KEY(chat_id, user_id));`,
        `CREATE TABLE IF NOT EXISTS delayed_deletes (chat_id TEXT, msg_id INTEGER, execute_at INTEGER);`,
        `CREATE TABLE IF NOT EXISTS joins_log (chat_id TEXT, user_id TEXT, timestamp INTEGER);`,
        `CREATE TABLE IF NOT EXISTS stats (id INTEGER PRIMARY KEY AUTOINCREMENT, type TEXT, timestamp INTEGER);`,
        `CREATE TABLE IF NOT EXISTS triggers (keyword TEXT PRIMARY KEY, response TEXT, button_text TEXT);`,
        `CREATE TABLE IF NOT EXISTS user_activity (user_id TEXT PRIMARY KEY);`,
        `CREATE TABLE IF NOT EXISTS spamblock_requests (user_id TEXT PRIMARY KEY, timestamp INTEGER);`,
        `CREATE TABLE IF NOT EXISTS admins (chat_id TEXT, user_id TEXT, PRIMARY KEY(chat_id, user_id));`,
        `CREATE TABLE IF NOT EXISTS owners (user_id TEXT PRIMARY KEY);`,
        `CREATE TABLE IF NOT EXISTS managed_chats (chat_id TEXT PRIMARY KEY, title TEXT);`,
        `CREATE TABLE IF NOT EXISTS user_messages (chat_id TEXT, user_id TEXT, msg_id INTEGER, timestamp INTEGER, PRIMARY KEY(chat_id, msg_id));`,
    ];

    await db.batch(queries.map((q) => db.prepare(q)));

    // Миграция для существующей БД, если в joins_log раньше не было chat_id
    try {
        await db.prepare(`ALTER TABLE joins_log ADD COLUMN chat_id TEXT`).run();
    } catch (_) {
        // Колонка уже существует
    }

    const indexes = [
        `CREATE INDEX IF NOT EXISTS idx_delayed_deletes_exec ON delayed_deletes (execute_at);`,
        `CREATE INDEX IF NOT EXISTS idx_joins_log_chat_ts ON joins_log (chat_id, timestamp);`,
        `CREATE INDEX IF NOT EXISTS idx_stats_ts ON stats (timestamp);`,
        `CREATE INDEX IF NOT EXISTS idx_captchas_ts ON captchas (timestamp);`,
        `CREATE INDEX IF NOT EXISTS idx_user_messages_chat_user ON user_messages (chat_id, user_id);`,
        `CREATE INDEX IF NOT EXISTS idx_user_messages_ts ON user_messages (timestamp);`,
    ];

    const defaultSettings = [
        ["spam_messages_enabled", "true"],
        ["spam_words_enabled", "true"],
        ["mixed_alphabet_enabled", "true"],
        ["captcha_enabled", "true"],
        ["auto_cleanup_enabled", "true"],
        ["system_messages_cleanup_enabled", "true"],
        ["anti_raid_enabled", "false"],
        ["links_filter_enabled", "true"],
        ["self_cleanup_enabled", "true"],
        ["anti_forward_enabled", "false"],
        ["no_naked_media_enabled", "false"],
        ["max_warnings", "2"],
        ["mute_duration", "0"],
    ];

    await db.batch([
        ...indexes.map((idx) => db.prepare(idx)),
        ...defaultSettings.map(([k, v]) =>
            db.prepare(`INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO NOTHING;`).bind(k, v)
        ),
    ]);

    // Одноразовая очистка существующей базы spam и triggers от невидимых символов (\u200b и др.) и дублей
    await cleanupInvisibleCharsInDb(db);
}

async function cleanupInvisibleCharsInDb(db) {
    const { results: spamRows } = await db.prepare(`SELECT rowid, type, content FROM spam`).all();
    const dirtySpam = spamRows.filter((r) => sanitizeStoredText(r.content).toLowerCase() !== r.content);
    if (dirtySpam.length > 0) {
        const stmts = [];
        for (const row of dirtySpam) {
            const clean = sanitizeStoredText(row.content).toLowerCase();
            stmts.push(db.prepare(`DELETE FROM spam WHERE rowid = ?`).bind(row.rowid));
            if (clean) {
                stmts.push(
                    db.prepare(`INSERT OR IGNORE INTO spam (type, content) VALUES (?, ?)`).bind(row.type, clean)
                );
            }
        }
        await db.batch(stmts);
        invalidateSpamCache();
    }

    const { results: triggerRows } = await db.prepare(`SELECT keyword, response, button_text FROM triggers`).all();
    const dirtyTriggers = triggerRows.filter((r) => sanitizeStoredText(r.keyword).toLowerCase() !== r.keyword);
    if (dirtyTriggers.length > 0) {
        const stmts = [];
        for (const row of dirtyTriggers) {
            const cleanKw = sanitizeStoredText(row.keyword).toLowerCase();
            stmts.push(db.prepare(`DELETE FROM triggers WHERE keyword = ?`).bind(row.keyword));
            if (cleanKw) {
                stmts.push(
                    db
                        .prepare(
                            `INSERT OR IGNORE INTO triggers (keyword, response, button_text) VALUES (?, ?, ?)`
                        )
                        .bind(cleanKw, row.response, row.button_text)
                );
            }
        }
        await db.batch(stmts);
        invalidateTriggersCache();
    }
}

export async function getSettings(db) {
    const now = Date.now();
    if (settingsCache.data && now < settingsCache.expiresAt) {
        return { ...settingsCache.data };
    }
    const { results } = await db.prepare(`SELECT key, value FROM settings`).all();
    const settings = {};
    for (const row of results) {
        settings[row.key] = row.value;
    }
    settingsCache = { data: settings, expiresAt: now + CACHE_TTL_MS };
    return { ...settings };
}

export async function setSetting(db, key, value) {
    await db.prepare(`UPDATE settings SET value = ? WHERE key = ?`).bind(value, key).run();
    invalidateSettingsCache();
}

export async function getSpamList(db, type) {
    const now = Date.now();
    const entry = spamCache[type];
    if (entry && entry.data && now < entry.expiresAt) {
        return entry.data;
    }
    const { results } = await db.prepare(`SELECT content FROM spam WHERE type = ?`).bind(type).all();
    const list = results.map((r) => r.content);
    if (spamCache[type]) {
        spamCache[type] = { data: list, expiresAt: now + CACHE_TTL_MS };
    }
    return list;
}

export async function getTriggers(db) {
    const now = Date.now();
    if (triggersCache.data && now < triggersCache.expiresAt) {
        return triggersCache.data;
    }
    const { results } = await db.prepare(`SELECT keyword, response, button_text FROM triggers`).all();
    triggersCache = { data: results, expiresAt: now + CACHE_TTL_MS };
    return results;
}

export async function getExtraOwnerIds(db) {
    const now = Date.now();
    if (ownersCache.data && now < ownersCache.expiresAt) {
        return ownersCache.data;
    }
    const { results } = await db.prepare(`SELECT user_id FROM owners`).all();
    const list = results.map((r) => r.user_id.toString());
    ownersCache = { data: list, expiresAt: now + CACHE_TTL_MS };
    return list;
}

export async function isOwnerUser(db, userId, primaryOwnerId) {
    if (!userId) return false;
    const uid = userId.toString();
    if (uid === primaryOwnerId.toString()) return true;
    const extras = await getExtraOwnerIds(db);
    return extras.includes(uid);
}

export async function registerManagedChat(db, chatId, title) {
    const key = `${chatId}:${title || "Чат"}`;
    if (managedChatsCache.has(key)) return;
    await db
        .prepare(`INSERT OR REPLACE INTO managed_chats (chat_id, title) VALUES (?, ?)`)
        .bind(chatId, title || "Чат")
        .run();
    managedChatsCache.add(key);
}

export async function trackUserMessage(db, chatId, userId, msgId) {
    if (!chatId || !userId || !msgId) return;
    await db
        .prepare(`INSERT OR IGNORE INTO user_messages (chat_id, user_id, msg_id, timestamp) VALUES (?, ?, ?, ?)`)
        .bind(chatId, userId, msgId, Date.now())
        .run();
}

export async function getAndClearUserMessages(db, chatId, userId) {
    const cutoff = Date.now() - 48 * 3600 * 1000;
    const { results } = await db
        .prepare(`SELECT msg_id FROM user_messages WHERE chat_id = ? AND user_id = ? AND timestamp > ?`)
        .bind(chatId, userId, cutoff)
        .all();
    await db
        .prepare(`DELETE FROM user_messages WHERE chat_id = ? AND user_id = ?`)
        .bind(chatId, userId)
        .run();
    return results.map((r) => r.msg_id);
}

export async function addStat(db, type) {
    await db.prepare(`INSERT INTO stats (type, timestamp) VALUES (?, ?)`).bind(type, Date.now()).run();
}

export async function scheduleMessageDelete(db, chatId, msgId, delayMs = 15000) {
    await db
        .prepare(`INSERT INTO delayed_deletes (chat_id, msg_id, execute_at) VALUES (?, ?, ?)`)
        .bind(chatId, msgId, Date.now() + delayMs)
        .run();
}
