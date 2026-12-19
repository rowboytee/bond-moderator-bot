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

// Невидимые юникод-символы (zero-width, soft hyphen, directional marks, variation selectors)
export const INVISIBLE_CHARS_REGEX = /[\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF\u00AD\u034F\u180E\uFE00-\uFE0F]/g;

// Очистка строки от невидимых символов и лишних пробелов перед сохранением/удалением в БД
export function sanitizeStoredText(text) {
    if (!text) return "";
    return String(text)
        .normalize("NFC")
        .replace(INVISIBLE_CHARS_REGEX, "")
        .replace(/[ \t]+/g, " ")
        .trim();
}

// Таблица замены гомоглифов (латиница, греческий, диакритика, спецсимволы -> кириллица)
const HOMOGLYPH_MAP = {
    // Ё и близкие кириллические буквы
    ё: "е",
    і: "и",
    ї: "и",
    є: "е",
    ґ: "г",
    ў: "у",
    // Латиница -> кириллица
    a: "а",
    b: "в",
    c: "с",
    e: "е",
    h: "н",
    i: "и",
    k: "к",
    m: "м",
    o: "о",
    p: "р",
    t: "т",
    u: "и",
    x: "х",
    y: "у",
    // Греческий алфавит -> кириллица
    α: "а",
    β: "в",
    ε: "е",
    η: "н",
    ι: "и",
    κ: "к",
    μ: "м",
    ν: "н",
    ο: "о",
    π: "п",
    ρ: "р",
    ς: "с",
    σ: "с",
    τ: "т",
    υ: "у",
    χ: "х",
    ω: "о",
    // Буквы с диакритикой и спецсимволы -> кириллица
    ä: "а",
    á: "а",
    à: "а",
    â: "а",
    ã: "а",
    å: "а",
    ë: "е",
    é: "е",
    è: "е",
    ê: "е",
    ï: "и",
    í: "и",
    ì: "и",
    î: "и",
    ö: "о",
    ó: "о",
    ò: "о",
    ô: "о",
    õ: "о",
    ø: "о",
    ü: "у",
    ú: "у",
    ù: "у",
    û: "у",
    ÿ: "у",
    ý: "у",
    ç: "с",
    ð: "д",
    đ: "д",
    ñ: "н",
    ř: "р",
    ś: "с",
    ş: "с",
    š: "с",
    ţ: "т",
    ť: "т",
    ź: "з",
    ż: "з",
    ž: "з",
};

// Глубокая нормализация текста для антиспама:
// 1) удаление невидимых символов, 2) нижний регистр, 3) замена гомоглифов и ё->е,
// 4) замена знаков препинания на пробелы и схлопывание пробелов
export function normalizeForSpamCheck(text) {
    if (!text) return "";
    const cleaned = String(text)
        .normalize("NFC")
        .replace(INVISIBLE_CHARS_REGEX, "")
        .toLowerCase();

    let mapped = "";
    for (const ch of cleaned) {
        mapped += HOMOGLYPH_MAP[ch] || ch;
    }

    return mapped
        .replace(/[^\p{L}\p{N}+$₽/@%]+/gu, " ")
        .replace(/\s+/g, " ")
        .trim();
}

// Поиск слов со смешанным алфавитом (кириллица + латиница / греческий / диакритика в одном слове)
export function getMixedAlphabetWords(text) {
    if (!text) return [];
    const cleaned = String(text).replace(INVISIBLE_CHARS_REGEX, "");
    const words = cleaned.split(/[\s,.;:!?()\[\]{}"'«»—_+\/\\|<>]+/);
    const mixed = [];
    for (const word of words) {
        if (word.length < 2) continue;
        const hasCyr = /\p{Script=Cyrillic}/u.test(word);
        const hasOther = /[\p{Script=Latin}\p{Script=Greek}]/u.test(word);
        if (hasCyr && hasOther) mixed.push(word);
    }
    return [...new Set(mixed)];
}

export function hasMixedAlphabet(text) {
    return getMixedAlphabetWords(text).length > 0;
}

// Умная проверка спам-слова или фразы по нормализованному тексту:
// - для фраз (2+ слова) или триггеров со смысловыми символами (+, $, ₽, /, @, %) проверяет вхождение подстроки
// - для одиночных слов проверяет по границам слов (чтобы "тема" не срабатывала на "тематические")
export function matchSpamWord(text, word) {
    const cleanText = normalizeForSpamCheck(text);
    const cleanWord = normalizeForSpamCheck(word);
    if (!cleanText || !cleanWord) return false;

    if (cleanWord.includes(" ") || /[+$₽/@%]/.test(cleanWord)) {
        return cleanText.includes(cleanWord);
    }

    const escaped = escapeRegex(cleanWord);
    const regex = new RegExp(`(?:^| )${escaped}(?: |$)`, "u");
    return regex.test(cleanText);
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
