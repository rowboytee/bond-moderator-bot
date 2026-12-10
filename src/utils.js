// Вспомогательные функции и фильтры

import { callApi } from "./api.js";

// Кэш проверки @username (чтобы не дёргать getChat на каждое сообщение)
// Значение: { forbidden: boolean, expiresAt: number }
const mentionCache = new Map();
const MENTION_CACHE_TTL_MS = 10 * 60 * 1000;

export function escapeHtml(text) {
    if (!text) return "";
    return String(text)
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;");
}

export function escapeRegex(str) {
    return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function getUserMention(user) {
    const name = user.first_name + (user.last_name ? " " + user.last_name : "");
    return `<a href="tg://user?id=${user.id}">${escapeHtml(name)}</a>`;
}

export function sym(val) {
    return val === "true" ? "✅" : "❌";
}

export function formatMuteDuration(val) {
    if (val === "0") return "Навсегда";
    if (val === "900") return "15 минут";
    if (val === "3600") return "1 час";
    if (val === "86400") return "1 день";
    return val;
}

// Поиск слов со смешанным алфавитом (кириллица + латиница в одном слове)
export function getMixedAlphabetWords(text) {
    if (!text) return [];
    const words = text.split(/[\s,.;:!?()\[\]{}"'«»—_+\/\\|<>]+/);
    const mixed = [];
    for (const word of words) {
        if (word.length < 2) continue;
        const hasRus = /[а-яёА-ЯЁ]/.test(word);
        const hasLat = /[a-zA-Z]/.test(word);
        if (hasRus && hasLat) mixed.push(word);
    }
    return [...new Set(mixed)];
}

export function hasMixedAlphabet(text) {
    return getMixedAlphabetWords(text).length > 0;
}

// Проверка спам-слова/фразы строго по границам слов (чтобы "тема" не срабатывала на "тематические")
export function matchSpamWord(textLower, word) {
    if (!textLower || !word) return false;
    const escaped = escapeRegex(word.trim());
    if (!escaped) return false;
    const regex = new RegExp(`(?<![\\p{L}\\p{N}_])${escaped}(?![\\p{L}\\p{N}_])`, "iu");
    return regex.test(textLower);
}

// Проверка, является ли @username каналом, чатом или ботом (обычных людей пропускаем)
async function isForbiddenMention(username, token) {
    const lower = username.toLowerCase();

    // Все боты в Telegram обязаны заканчиваться на "bot"
    if (lower.endsWith("bot")) {
        return true;
    }

    const now = Date.now();
    const cached = mentionCache.get(lower);
    if (cached && now < cached.expiresAt) {
        return cached.forbidden;
    }

    // Проверяем через Telegram API getChat — для публичных каналов и групп он вернёт type = channel/supergroup/group
    let forbidden = false;
    if (token) {
        const res = await callApi(token, "getChat", { chat_id: `@${lower}` });
        if (res.ok && res.result) {
            const type = res.result.type;
            if (type === "channel" || type === "supergroup" || type === "group") {
                forbidden = true;
            }
        }
    }

    mentionCache.set(lower, { forbidden, expiresAt: now + MENTION_CACHE_TTL_MS });
    return forbidden;
}

// Проверка ссылок, каналов и ботов (упоминания обычных людей @user разрешены)
export async function checkLinksAndMentions(message, token) {
    const text = message.text || message.caption || "";

    // 1. Прямые ссылки запрещены всегда
    if (/(https?:\/\/|t\.me\/|telegram\.me\/|tg:\/\/|www\.)/i.test(text)) {
        return "отправка ссылок";
    }

    const entities = message.entities || message.caption_entities || [];
    const mentions = new Set();

    for (const ent of entities) {
        if (ent.type === "url" || ent.type === "text_link") {
            return "отправка ссылок";
        }
        if (ent.type === "mention") {
            const raw = text.slice(ent.offset, ent.offset + ent.length).replace(/^@/, "");
            if (raw.length >= 4) mentions.add(raw);
        }
    }

    // Дополнительно собираем @username из текста на случай, если entity нет
    const regex = /@([a-zA-Z0-9_]{4,})/g;
    let m;
    while ((m = regex.exec(text)) !== null) {
        mentions.add(m[1]);
    }

    // Проверяем каждое упоминание: люди — можно, боты и каналы — нельзя
    for (const username of mentions) {
        if (await isForbiddenMention(username, token)) {
            return "упоминание каналов или ботов";
        }
    }

    return null;
}
