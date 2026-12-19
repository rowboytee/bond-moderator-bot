// Обработка inline-кнопок (callback_query)

import { callApi, sendDocument } from "../api.js";
import { unmutedPermissions } from "../config.js";
import { getExtraOwnerIds, getSettings, getSpamList, getTriggers, isOwnerUser, setSetting } from "../db.js";
import {
    getAdminsMenuKeyboard,
    getCleanupMenuKeyboard,
    getFinishStateKeyboard,
    getMainMenuKeyboard,
    getProtectionMenuKeyboard,
    getPunishMenuKeyboard,
    getSpamMenuKeyboard,
    getTriggersMenuKeyboard,
    getUserWelcomeText,
} from "../keyboards.js";
import { escapeHtml, getUserMention } from "../utils.js";

async function renderWordsPage(db, token, chatId, messageId, page = 0) {
    const spamWords = await getSpamList(db, "word");
    const total = spamWords.length;
    const pageSize = 20;
    const totalPages = Math.ceil(total / pageSize) || 1;

    if (page < 0) page = 0;
    if (page >= totalPages) page = totalPages - 1;

    const start = page * pageSize;
    const pageItems = spamWords.slice(start, start + pageSize);

    let text = `🔤 <b>Список спам-слов и фраз</b> (Всего: <b>${total}</b>)\n`;
    text += `📄 <i>Страница ${page + 1} из ${totalPages}</i>\n\n`;

    if (pageItems.length === 0) {
        text += `<i>(База пуста)</i>`;
    } else {
        for (let idx = 0; idx < pageItems.length; idx++) {
            const line = `<b>${start + idx + 1}.</b> <code>${escapeHtml(pageItems[idx])}</code>\n`;
            if (text.length + line.length > 3950) {
                text += `\n<i>...[Страница обрезана из-за лимита Telegram]</i>`;
                break;
            }
            text += line;
        }
    }

    const navRow = [];
    if (page > 0) navRow.push({ text: "⬅️ Назад", callback_data: `list_words:${page - 1}` });
    navRow.push({ text: `📍 ${page + 1}/${totalPages}`, callback_data: "noop" });
    if (page < totalPages - 1) navRow.push({ text: "Вперед ➡️", callback_data: `list_words:${page + 1}` });

    const kb = {
        inline_keyboard: [
            navRow,
            [
                { text: "➕ Добавить ещё", callback_data: "add_spam_word" },
                { text: "➖ Удалить", callback_data: "remove_spam_word" },
            ],
            [{ text: "🔙 Назад в меню спама", callback_data: "menu_spam" }],
        ],
    };

    await callApi(token, "editMessageText", {
        chat_id: chatId,
        message_id: messageId,
        text,
        parse_mode: "HTML",
        reply_markup: kb,
    });
}

async function renderMsgsPage(db, token, chatId, messageId, page = 0) {
    const spamMsgs = await getSpamList(db, "msg");
    const total = spamMsgs.length;
    const pageSize = 10;
    const totalPages = Math.ceil(total / pageSize) || 1;

    if (page < 0) page = 0;
    if (page >= totalPages) page = totalPages - 1;

    const start = page * pageSize;
    const pageItems = spamMsgs.slice(start, start + pageSize);

    let text = `📝 <b>Список полных спам-текстов</b> (Всего: <b>${total}</b>)\n`;
    text += `📄 <i>Страница ${page + 1} из ${totalPages}</i>\n\n`;

    if (pageItems.length === 0) {
        text += `<i>(База пуста)</i>`;
    } else {
        for (let idx = 0; idx < pageItems.length; idx++) {
            const line = `<b>${start + idx + 1}.</b> <code>${escapeHtml(pageItems[idx])}</code>\n\n`;
            if (text.length + line.length > 3950) {
                text += `<i>...[Страница обрезана из-за лимита Telegram]</i>`;
                break;
            }
            text += line;
        }
    }

    const navRow = [];
    if (page > 0) navRow.push({ text: "⬅️ Назад", callback_data: `list_msgs:${page - 1}` });
    navRow.push({ text: `📍 ${page + 1}/${totalPages}`, callback_data: "noop" });
    if (page < totalPages - 1) navRow.push({ text: "Вперед ➡️", callback_data: `list_msgs:${page + 1}` });

    const kb = {
        inline_keyboard: [
            navRow,
            [
                { text: "➕ Добавить", callback_data: "add_spam_msg" },
                { text: "➖ Удалить", callback_data: "remove_spam_msg" },
            ],
            [{ text: "🔙 Назад в меню спама", callback_data: "menu_spam" }],
        ],
    };

    await callApi(token, "editMessageText", {
        chat_id: chatId,
        message_id: messageId,
        text,
        parse_mode: "HTML",
        reply_markup: kb,
    });
}

async function syncChatAdmins(db, token) {
    const { results: chats } = await db.prepare(`SELECT chat_id, title FROM managed_chats`).all();
    let totalAdmins = 0;
    const details = [];

    for (const chat of chats) {
        const res = await callApi(token, "getChatAdministrators", { chat_id: chat.chat_id });
        if (res.ok && Array.isArray(res.result)) {
            await db.prepare(`DELETE FROM admins WHERE chat_id = ?`).bind(chat.chat_id).run();
            const chatAdminsNames = [];
            for (const admin of res.result) {
                const adminId = admin.user.id.toString();
                await db
                    .prepare(`INSERT OR REPLACE INTO admins (chat_id, user_id) VALUES (?, ?)`)
                    .bind(chat.chat_id, adminId)
                    .run();
                totalAdmins++;
                const rawName = admin.user.username ? `@${admin.user.username}` : admin.user.first_name || adminId;
                chatAdminsNames.push(escapeHtml(rawName));
            }

            let chatLink = "";
            const chatInfo = await callApi(token, "getChat", { chat_id: chat.chat_id });
            if (chatInfo.ok && chatInfo.result) {
                if (chatInfo.result.username) {
                    chatLink = `https://t.me/${chatInfo.result.username}`;
                } else if (chatInfo.result.invite_link) {
                    chatLink = chatInfo.result.invite_link;
                }
            }

            const titleHtml = chatLink
                ? `<a href="${escapeHtml(chatLink)}">${escapeHtml(chat.title)}</a>`
                : `${escapeHtml(chat.title)} (приватный, ID: <code>${chat.chat_id}</code>)`;

            details.push(`📍 <b>${titleHtml}:</b>\n${chatAdminsNames.join(", ")}`);
        }
    }
    return { count: totalAdmins, details: details.join("\n\n") };
}

export async function handleCallbackQuery(query, db, token, ownerId) {
    const data = query.data;
    const userId = query.from.id.toString();
    const chatId = query.message ? query.message.chat.id.toString() : "";

    if (data === "noop") {
        await callApi(token, "answerCallbackQuery", { callback_query_id: query.id });
        return;
    }

    // 1. Капча
    if (data.startsWith("verify:")) {
        const targetUserId = data.split(":")[1];
        if (userId !== targetUserId) {
            await callApi(token, "answerCallbackQuery", {
                callback_query_id: query.id,
                text: "❌ Эта кнопка не для вас!",
                show_alert: true,
            });
            return;
        }

        const captchaReq = await db
            .prepare(`SELECT msg_id FROM captchas WHERE chat_id = ? AND user_id = ?`)
            .bind(chatId, userId)
            .first();
        if (!captchaReq) {
            await callApi(token, "answerCallbackQuery", {
                callback_query_id: query.id,
                text: "✅ Вы уже проверены.",
                show_alert: true,
            });
            return;
        }

        await callApi(token, "restrictChatMember", {
            chat_id: chatId,
            user_id: userId,
            permissions: unmutedPermissions,
        });
        await callApi(token, "deleteMessage", { chat_id: chatId, message_id: captchaReq.msg_id });
        await db.prepare(`DELETE FROM captchas WHERE chat_id = ? AND user_id = ?`).bind(chatId, userId).run();

        await callApi(token, "answerCallbackQuery", {
            callback_query_id: query.id,
            text: "🎉 Добро пожаловать!",
            show_alert: true,
        });
        return;
    }

    // 2. Обработка спам-блока
    if (data === "claim_spamblock") {
        const now = Date.now();
        const blockReq = await db
            .prepare(`SELECT timestamp FROM spamblock_requests WHERE user_id = ?`)
            .bind(userId)
            .first();

        if (blockReq && now - blockReq.timestamp < 86400000) {
            await callApi(token, "answerCallbackQuery", {
                callback_query_id: query.id,
                text: "⏳ Вы уже отправляли запрос за последние 24 часа. Ожидайте ответа администрации!",
                show_alert: true,
            });
            return;
        }

        await db
            .prepare(`INSERT OR REPLACE INTO spamblock_requests (user_id, timestamp) VALUES (?, ?)`)
            .bind(userId, now)
            .run();

        const userMention = getUserMention(query.from);
        const username = query.from.username ? `@${escapeHtml(query.from.username)}` : "отсутствует";
        const notifyText =
            `🚨 <b>Запрос на размут (СПАМ-БЛОК)!</b>\n\n` +
            `👤 Пользователь: ${userMention}\n` +
            `🆔 ID: <code>${userId}</code>\n` +
            `🔗 Юзернейм: ${username}\n\n` +
            `⚠️ У пользователя спам-блок в Telegram, он не может написать в ЛС первым. Пожалуйста, напишите ему сами!`;

        const extraOwners = await getExtraOwnerIds(db);
        const allOwnerIds = [...new Set([ownerId, ...extraOwners])];
        for (const oid of allOwnerIds) {
            await callApi(token, "sendMessage", { chat_id: oid, text: notifyText, parse_mode: "HTML" });
        }

        if (query.message) {
            await callApi(token, "editMessageText", {
                chat_id: chatId,
                message_id: query.message.message_id,
                text: getUserWelcomeText(false),
                parse_mode: "HTML",
            });
        }

        await callApi(token, "answerCallbackQuery", {
            callback_query_id: query.id,
            text: "✅ Ваша заявка передана администраторам! Ожидайте сообщения в ЛС.",
            show_alert: true,
        });
        return;
    }

    // Панель управления владельца
    if (!(await isOwnerUser(db, userId, ownerId))) {
        await callApi(token, "answerCallbackQuery", { callback_query_id: query.id, text: "❌ Доступ запрещен." });
        return;
    }

    const settings = await getSettings(db);

    const menuTexts = {
        menu_protection: "🛡 <b>Настройки защиты и фильтров</b>",
        menu_spam: "📝 <b>Управление спам-базой</b>",
        menu_triggers: "🤖 <b>Умный автоответчик</b>",
        menu_punish: "⚖️ <b>Настройки наказаний</b>",
        menu_cleanup: "🧹 <b>Настройки очистки чата</b>",
        menu_admins:
            "👥 <b>Управление администраторами</b>\n\nБот хранит список админов локально, исключая лишние проверки Telegram API.",
        back_to_main: "🔧 <b>Главное меню управления</b>",
    };

    if (menuTexts[data]) {
        let kb;
        if (data === "menu_protection") kb = getProtectionMenuKeyboard(settings);
        else if (data === "menu_spam") kb = getSpamMenuKeyboard(settings);
        else if (data === "menu_triggers") kb = getTriggersMenuKeyboard();
        else if (data === "menu_punish") kb = getPunishMenuKeyboard(settings);
        else if (data === "menu_cleanup") kb = getCleanupMenuKeyboard(settings);
        else if (data === "menu_admins") kb = getAdminsMenuKeyboard();
        else if (data === "back_to_main") kb = getMainMenuKeyboard();

        await callApi(token, "editMessageText", {
            chat_id: chatId,
            message_id: query.message.message_id,
            text: menuTexts[data],
            parse_mode: "HTML",
            reply_markup: kb,
        });
        await callApi(token, "answerCallbackQuery", { callback_query_id: query.id });
        return;
    }

    if (data === "cancel_state") {
        await db.prepare(`DELETE FROM states WHERE user_id = ?`).bind(userId).run();
        await callApi(token, "editMessageText", {
            chat_id: chatId,
            message_id: query.message.message_id,
            text: "🔧 <b>Главное меню управления</b>",
            parse_mode: "HTML",
            reply_markup: getMainMenuKeyboard(),
        });
        await callApi(token, "answerCallbackQuery", { callback_query_id: query.id, text: "Действие отменено" });
        return;
    }

    if (data === "test_message") {
        await db
            .prepare(
                `INSERT INTO states (user_id, state) VALUES (?, ?) ON CONFLICT(user_id) DO UPDATE SET state = excluded.state`
            )
            .bind(userId, "TEST_MESSAGE")
            .run();
        const text =
            `🔍 <b>Режим проверки сообщений на спам</b>\n\n` +
            `Отправьте сюда любой текст или перешлите сообщение из чата.\n` +
            `Бот протестирует его по всем активным фильтрам и покажет подробный отчет:\n` +
            `• Какое именно спам-слово или фраза сработала\n` +
            `• Есть ли смешанный алфавит (и в каких словах)\n` +
            `• Есть ли запрещенные ссылки, каналы, боты или пересылка\n\n` +
            `<i>Для выхода нажмите кнопку ниже или отправьте /cancel</i>`;
        const kb = {
            inline_keyboard: [[{ text: "🔙 Отмена (в главное меню)", callback_data: "cancel_state" }]],
        };
        await callApi(token, "editMessageText", {
            chat_id: chatId,
            message_id: query.message.message_id,
            text,
            parse_mode: "HTML",
            reply_markup: kb,
        });
        await callApi(token, "answerCallbackQuery", { callback_query_id: query.id });
        return;
    }

    if (data.startsWith("list_words:")) {
        const page = parseInt(data.split(":")[1], 10) || 0;
        await renderWordsPage(db, token, chatId, query.message.message_id, page);
        await callApi(token, "answerCallbackQuery", { callback_query_id: query.id });
        return;
    }

    if (data.startsWith("list_msgs:")) {
        const page = parseInt(data.split(":")[1], 10) || 0;
        await renderMsgsPage(db, token, chatId, query.message.message_id, page);
        await callApi(token, "answerCallbackQuery", { callback_query_id: query.id });
        return;
    }

    if (data === "sync_admins") {
        await callApi(token, "answerCallbackQuery", {
            callback_query_id: query.id,
            text: "🔄 Синхронизирую админов...",
        });
        const { count, details } = await syncChatAdmins(db, token);

        const text = `✅ <b>Список админов успешно обновлен!</b>\n\nВсего найдено админов: <b>${count}</b>\n\n${
            details || "(Активные чаты не найдены. Напишите сообщение в группах, чтобы бот их запомнил)"
        }`;
        const kb = { inline_keyboard: [[{ text: "🔙 Назад в меню админов", callback_data: "menu_admins" }]] };

        await callApi(token, "editMessageText", {
            chat_id: chatId,
            message_id: query.message.message_id,
            text,
            parse_mode: "HTML",
            reply_markup: kb,
        });
        return;
    }

    const toggleMap = {
        t_captcha: "captcha_enabled",
        t_anti_raid: "anti_raid_enabled",
        t_links: "links_filter_enabled",
        t_mixed: "mixed_alphabet_enabled",
        t_spam_msg: "spam_messages_enabled",
        t_spam_word: "spam_words_enabled",
        t_auto_cleanup: "auto_cleanup_enabled",
        t_sys_cleanup: "system_messages_cleanup_enabled",
        t_self_cleanup: "self_cleanup_enabled",
        t_anti_forward: "anti_forward_enabled",
        t_no_naked: "no_naked_media_enabled",
    };

    if (toggleMap[data]) {
        const key = toggleMap[data];
        const newVal = settings[key] === "true" ? "false" : "true";
        await setSetting(db, key, newVal);
        settings[key] = newVal;

        let kb;
        if (["t_captcha", "t_anti_raid", "t_links", "t_mixed", "t_anti_forward", "t_no_naked"].includes(data)) {
            kb = getProtectionMenuKeyboard(settings);
        } else if (["t_spam_msg", "t_spam_word"].includes(data)) {
            kb = getSpamMenuKeyboard(settings);
        } else if (["t_auto_cleanup", "t_sys_cleanup", "t_self_cleanup"].includes(data)) {
            kb = getCleanupMenuKeyboard(settings);
        }

        await callApi(token, "editMessageReplyMarkup", {
            chat_id: chatId,
            message_id: query.message.message_id,
            reply_markup: kb,
        });
        await callApi(token, "answerCallbackQuery", { callback_query_id: query.id });
    } else if (data === "cycle_warnings") {
        const newVal = settings.max_warnings === "2" ? "3" : "2";
        await setSetting(db, "max_warnings", newVal);
        settings.max_warnings = newVal;
        await callApi(token, "editMessageReplyMarkup", {
            chat_id: chatId,
            message_id: query.message.message_id,
            reply_markup: getPunishMenuKeyboard(settings),
        });
        await callApi(token, "answerCallbackQuery", { callback_query_id: query.id });
    } else if (data === "cycle_mute") {
        let newVal = "0";
        if (settings.mute_duration === "0") newVal = "900";
        else if (settings.mute_duration === "900") newVal = "3600";
        else if (settings.mute_duration === "3600") newVal = "86400";

        await setSetting(db, "mute_duration", newVal);
        settings.mute_duration = newVal;
        await callApi(token, "editMessageReplyMarkup", {
            chat_id: chatId,
            message_id: query.message.message_id,
            reply_markup: getPunishMenuKeyboard(settings),
        });
        await callApi(token, "answerCallbackQuery", { callback_query_id: query.id });
    } else if (data === "close_menu") {
        await callApi(token, "editMessageText", {
            chat_id: chatId,
            message_id: query.message.message_id,
            text: "🔒 Панель закрыта.",
        });
        await callApi(token, "answerCallbackQuery", { callback_query_id: query.id });
    } else if (data === "show_stats") {
        const dayAgo = Date.now() - 86400000;
        const { results: statsDay } = await db
            .prepare(`SELECT type, COUNT(*) as count FROM stats WHERE timestamp > ? GROUP BY type`)
            .bind(dayAgo)
            .all();
        const { results: statsAll } = await db
            .prepare(`SELECT type, COUNT(*) as count FROM stats GROUP BY type`)
            .all();

        const parseStats = (rows) => {
            const res = { warn: 0, mute: 0, del_msg: 0, raid_block: 0 };
            for (const r of rows) res[r.type] = r.count;
            return res;
        };
        const dStats = parseStats(statsDay);
        const aStats = parseStats(statsAll);

        const text =
            `📊 <b>Статистика работы бота</b>\n\n` +
            `🕒 <b>За 24 часа:</b>\n` +
            `🗑 Удалено спама: ${dStats.del_msg || 0}\n` +
            `⚠️ Выдано варнов: ${dStats.warn || 0}\n` +
            `🔇 Замьючено: ${dStats.mute || 0}\n` +
            `🛡 Отбито ботов (рейд): ${dStats.raid_block || 0}\n\n` +
            `🌍 <b>За все время:</b>\n` +
            `🗑 Удалено спама: ${aStats.del_msg || 0}\n` +
            `⚠️ Выдано варнов: ${aStats.warn || 0}\n` +
            `🔇 Замьючено: ${aStats.mute || 0}\n` +
            `🛡 Отбито ботов (рейд): ${aStats.raid_block || 0}`;

        const kb = { inline_keyboard: [[{ text: "🔙 Назад на главную", callback_data: "back_to_main" }]] };
        await callApi(token, "editMessageText", {
            chat_id: chatId,
            message_id: query.message.message_id,
            text,
            parse_mode: "HTML",
            reply_markup: kb,
        });
        await callApi(token, "answerCallbackQuery", { callback_query_id: query.id });
    } else if (data === "show_triggers") {
        const results = await getTriggers(db);
        let text = `📋 <b>База умного автоответчика (${results.length})</b>\n\n`;
        if (results.length === 0) {
            text += "(база пуста)";
        } else {
            for (const r of results) {
                const btnInfo = r.button_text ? ` [Кнопка: ${escapeHtml(r.button_text)}]` : " [Без кнопки]";
                const line = `• <b>${escapeHtml(r.keyword)}</b>${btnInfo}\n`;
                if (text.length + line.length > 3950) {
                    text += "\n<i>...[Список слишком длинный]</i>";
                    break;
                }
                text += line;
            }
        }

        const kb = { inline_keyboard: [[{ text: "🔙 Назад в меню триггеров", callback_data: "menu_triggers" }]] };
        await callApi(token, "editMessageText", {
            chat_id: chatId,
            message_id: query.message.message_id,
            text,
            parse_mode: "HTML",
            reply_markup: kb,
        });
        await callApi(token, "answerCallbackQuery", { callback_query_id: query.id });
    } else if (data === "export_spam") {
        await callApi(token, "answerCallbackQuery", {
            callback_query_id: query.id,
            text: "📤 Формирую файл спам-базы...",
        });
        const spamWords = await getSpamList(db, "word");
        const spamMsgs = await getSpamList(db, "msg");

        const sections = [];
        sections.push(`=== СПАМ-СЛОВА И ФРАЗЫ (${spamWords.length}) ===`);
        sections.push(spamWords.length > 0 ? spamWords.join("\n") : "(пусто)");
        sections.push("");
        sections.push(`=== ПОЛНЫЕ СПАМ-ТЕКСТЫ (${spamMsgs.length}) ===`);
        sections.push(spamMsgs.length > 0 ? spamMsgs.join("\n||\n") : "(пусто)");

        const caption = `📤 <b>Выгрузка спам-базы</b>\n🔤 Слов/фраз: <b>${spamWords.length}</b>\n📝 Полных текстов: <b>${spamMsgs.length}</b>`;
        await sendDocument(token, chatId, "spam_base.txt", sections.join("\n"), caption);
    } else if (data === "export_triggers") {
        await callApi(token, "answerCallbackQuery", {
            callback_query_id: query.id,
            text: "📤 Формирую файл триггеров...",
        });
        const triggers = await getTriggers(db);
        const lines =
            triggers.length > 0
                ? triggers.map((t) => (t.button_text ? `${t.keyword} || ${t.response} || ${t.button_text}` : `${t.keyword} || ${t.response}`))
                : ["(база триггеров пуста)"];

        const caption = `📤 <b>Выгрузка триггеров автоответчика</b>\n🤖 Всего: <b>${triggers.length}</b>`;
        await sendDocument(token, chatId, "triggers_base.txt", lines.join("\n"), caption);
    } else if (data === "list_owners") {
        const extraOwners = await getExtraOwnerIds(db);
        let text = `👑 <b>Владельцы бота</b>\n\n`;
        text += `• <code>${ownerId}</code> <i>(главный, из настроек Cloudflare)</i>\n`;
        if (extraOwners.length > 0) {
            for (const oid of extraOwners) {
                if (oid !== ownerId) {
                    text += `• <code>${oid}</code>\n`;
                }
            }
        } else {
            text += `\n<i>Дополнительные владельцы не добавлены.</i>`;
        }
        const kb = {
            inline_keyboard: [
                [
                    { text: "➕ Добавить", callback_data: "add_owner" },
                    { text: "➖ Удалить", callback_data: "remove_owner" },
                ],
                [{ text: "🔙 Назад в меню админов", callback_data: "menu_admins" }],
            ],
        };
        await callApi(token, "editMessageText", {
            chat_id: chatId,
            message_id: query.message.message_id,
            text,
            parse_mode: "HTML",
            reply_markup: kb,
        });
        await callApi(token, "answerCallbackQuery", { callback_query_id: query.id });
    } else if (data.startsWith("add_") || data.startsWith("remove_")) {
        const nextState = data.toUpperCase();
        let stateMsg = `⌨️ Отправьте данные для изменения списка.\n\n`;
        if (nextState === "ADD_TRIGGER") {
            stateMsg += `Формат добавления:\n<code>слово || ответ || текст кнопки</code>\n\nИли без кнопки:\n<code>слово || ответ</code>\n\n<i>Можно отправлять по одному подряд. Когда закончите — нажмите «Закончить».</i>`;
        } else if (nextState === "REMOVE_TRIGGER") {
            stateMsg += `Отправьте ключевое слово триггера, который хотите удалить.\n\n<i>Можно удалять по одному подряд. Когда закончите — нажмите «Закончить».</i>`;
        } else if (nextState === "ADD_SPAM_WORD") {
            stateMsg += `💡 <b>Отправляйте слова или фразы по одному или пачкой!</b>\nБот останется в этом режиме, пока вы не нажмёте «Закончить».\n\nПачку можно разделять переносом строки, запятой или <code>||</code>.`;
        } else if (nextState === "REMOVE_SPAM_WORD") {
            stateMsg += `Отправьте слово или фразу для удаления (можно по одному подряд или пачкой).\n\n<i>Когда закончите — нажмите «Закончить».</i>`;
        } else if (nextState === "ADD_SPAM_MSG" || nextState === "REMOVE_SPAM_MSG") {
            stateMsg += `Отправьте полный спам-текст целиком (запятые и переносы строк сохраняются). Несколько текстов можно разделить через <code>||</code>.\n\n<i>Когда закончите — нажмите «Закончить».</i>`;
        } else if (nextState === "ADD_OWNER") {
            stateMsg = `👑 <b>Добавление владельца бота</b>\n\nОтправьте цифровой <b>Telegram ID</b> второго аккаунта (или просто <b>перешлите сюда любое сообщение</b> от него).\n\n<i>Новый владелец получит полный доступ к админ-панели и командам «мут» / «пред» во всех чатах.</i>`;
        } else if (nextState === "REMOVE_OWNER") {
            stateMsg = `🗑 <b>Удаление владельца бота</b>\n\nОтправьте цифровой <b>Telegram ID</b> аккаунта, который нужно убрать из владельцев.`;
        } else {
            stateMsg += `Когда закончите — нажмите «Закончить» или отправьте /cancel.`;
        }
        await db
            .prepare(
                `INSERT INTO states (user_id, state) VALUES (?, ?) ON CONFLICT(user_id) DO UPDATE SET state = excluded.state`
            )
            .bind(userId, nextState)
            .run();
        await callApi(token, "editMessageText", {
            chat_id: chatId,
            message_id: query.message.message_id,
            text: stateMsg,
            parse_mode: "HTML",
            reply_markup: getFinishStateKeyboard(),
        });
        await callApi(token, "answerCallbackQuery", { callback_query_id: query.id });
    }
}
