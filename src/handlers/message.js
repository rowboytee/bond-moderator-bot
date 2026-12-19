// Обработка сообщений (обычных и отредактированных)

import { callApi } from "../api.js";
import { ANON_ADMIN_ID, GROUP_APP_URL, mutedPermissions } from "../config.js";
import {
    addStat,
    getSettings,
    getSpamList,
    getTriggers,
    invalidateOwnersCache,
    invalidateSpamCache,
    invalidateTriggersCache,
    isOwnerUser,
    registerManagedChat,
    scheduleMessageDelete,
    trackUserMessage,
} from "../db.js";
import {
    getFinishStateKeyboard,
    getMainMenuKeyboard,
    getOwnerReplyKeyboard,
    getUserWelcomeText,
    getVerifyKeyboard,
} from "../keyboards.js";
import {
    checkLinksAndMentions,
    escapeHtml,
    formatMuteDuration,
    getMixedAlphabetWords,
    getUserMention,
    hasMixedAlphabet,
    matchSpamWord,
    normalizeForSpamCheck,
    sanitizeStoredText,
} from "../utils.js";
import { handleAdminReplyCommand } from "./adminCommands.js";

const SYSTEM_MESSAGE_PROPS = [
    "pinned_message",
    "new_chat_title",
    "new_chat_photo",
    "delete_chat_photo",
    "group_chat_created",
    "supergroup_chat_created",
    "channel_chat_created",
    "message_auto_delete_timer_changed",
    "migrate_to_chat_id",
    "migrate_from_chat_id",
    "video_chat_scheduled",
    "video_chat_started",
    "video_chat_ended",
    "video_chat_participants_invited",
    "proximity_alert_triggered",
    "forum_topic_created",
    "forum_topic_edited",
    "forum_topic_closed",
    "forum_topic_reopened",
    "general_forum_topic_hidden",
    "general_forum_topic_unhidden",
    "giveaway_created",
    "giveaway",
    "giveaway_winners",
    "giveaway_completed",
    "boost_added",
    "chat_background_set",
    "successful_payment",
    "connected_website",
    "write_access_allowed",
    "passport_data",
    "users_shared",
    "chat_shared",
];

export async function handleMessage(message, db, token, ownerId, isEdited = false) {
    const chatId = message.chat.id.toString();
    const user = message.from;
    const userId = user ? user.id.toString() : "";
    const settings = await getSettings(db);

    if (message.chat.type !== "private") {
        await registerManagedChat(db, chatId, message.chat.title);
    }

    // 1. Авто-очистка системных сообщений (только для новых сообщений)
    if (!isEdited && settings.system_messages_cleanup_enabled === "true") {
        if (SYSTEM_MESSAGE_PROPS.some((prop) => message[prop])) {
            await callApi(token, "deleteMessage", { chat_id: chatId, message_id: message.message_id });
            return;
        }
    }

    // 2. Обработка ВЫХОДА участника
    if (!isEdited && message.left_chat_member) {
        const leftId = message.left_chat_member.id.toString();
        const captchaReq = await db
            .prepare(`SELECT msg_id FROM captchas WHERE chat_id = ? AND user_id = ?`)
            .bind(chatId, leftId)
            .first();
        if (captchaReq) {
            await callApi(token, "deleteMessage", { chat_id: chatId, message_id: captchaReq.msg_id });
            await db.prepare(`DELETE FROM captchas WHERE chat_id = ? AND user_id = ?`).bind(chatId, leftId).run();
        }
        if (settings.auto_cleanup_enabled === "true") {
            await callApi(token, "deleteMessage", { chat_id: chatId, message_id: message.message_id });
        }
        return;
    }

    // 3. Обработка ВХОДА участника
    if (!isEdited && message.new_chat_members) {
        for (const newUser of message.new_chat_members) {
            if (newUser.is_bot) continue;
            const newId = newUser.id.toString();

            if (settings.anti_raid_enabled === "true") {
                const now = Date.now();
                await db
                    .prepare(`INSERT INTO joins_log (chat_id, user_id, timestamp) VALUES (?, ?, ?)`)
                    .bind(chatId, newId, now)
                    .run();
                const { count } = await db
                    .prepare(`SELECT count(*) as count FROM joins_log WHERE chat_id = ? AND timestamp > ?`)
                    .bind(chatId, now - 60000)
                    .first();

                if (count > 5) {
                    await callApi(token, "banChatMember", { chat_id: chatId, user_id: newId });
                    await addStat(db, "raid_block");
                    continue;
                }
            }

            if (settings.captcha_enabled === "true") {
                const existing = await db
                    .prepare(`SELECT msg_id FROM captchas WHERE chat_id = ? AND user_id = ?`)
                    .bind(chatId, newId)
                    .first();
                if (existing) continue;

                await callApi(token, "restrictChatMember", {
                    chat_id: chatId,
                    user_id: newId,
                    permissions: mutedPermissions,
                });

                const text = `👋 <b>Привет, ${escapeHtml(newUser.first_name)}!</b>\n\nПодтвердите, что вы человек, чтобы писать в чат.`;
                const sent = await callApi(token, "sendMessage", {
                    chat_id: chatId,
                    text,
                    parse_mode: "HTML",
                    reply_markup: getVerifyKeyboard(newId),
                });

                if (sent.ok) {
                    await db
                        .prepare(`INSERT INTO captchas (chat_id, user_id, msg_id, timestamp) VALUES (?, ?, ?, ?)`)
                        .bind(chatId, newId, sent.result.message_id, Date.now())
                        .run();
                }
            }
        }
        if (settings.auto_cleanup_enabled === "true") {
            await callApi(token, "deleteMessage", { chat_id: chatId, message_id: message.message_id });
        }
        return;
    }

    // 4. Логика ввода данных владельцем в ЛС
    const userIsOwner = await isOwnerUser(db, userId, ownerId);
    if (!isEdited && userIsOwner && message.chat.type === "private") {
        const stateReq = await db.prepare(`SELECT state FROM states WHERE user_id = ?`).bind(userId).first();

        if (stateReq) {
            const text = message.text || message.caption || "";

            if (text === "/cancel") {
                await db.prepare(`DELETE FROM states WHERE user_id = ?`).bind(userId).run();
                await callApi(token, "sendMessage", {
                    chat_id: chatId,
                    text: "❌ Действие отменено.",
                    reply_markup: getOwnerReplyKeyboard(),
                });
                return;
            }

            // Если владелец нажал /start или "🔧 Меню владельца" — сбрасываем состояние и идём дальше
            if (text === "/start" || text === "🔧 Меню владельца") {
                await db.prepare(`DELETE FROM states WHERE user_id = ?`).bind(userId).run();
            } else {
                const state = stateReq.state;

            // Режим диагностики (проверка текста на спам)
            if (state === "TEST_MESSAGE") {
                const checkLower = text.toLowerCase().trim();
                const issues = [];

                if (settings.anti_forward_enabled === "true" && (message.forward_date || message.forward_origin)) {
                    issues.push("↪️ <b>Пересылка сообщений</b> (включен запрет пересылки)");
                }

                if (settings.no_naked_media_enabled === "true" && (message.photo || message.video) && !message.caption) {
                    issues.push("🖼 <b>Медиа без текста</b> (для новых пользователей включен карантин)");
                }

                if (settings.links_filter_enabled === "true") {
                    const linkCheck = await checkLinksAndMentions(message, token);
                    if (linkCheck) {
                        issues.push(`🔗 <b>Фильтр ссылок:</b> ${linkCheck}`);
                    }
                }

                if (settings.mixed_alphabet_enabled === "true" && hasMixedAlphabet(text)) {
                    const mixedWords = getMixedAlphabetWords(text);
                    issues.push(
                        `🌐 <b>Смешанный алфавит:</b> найдены подозрительные слова:\n` +
                            mixedWords.map((w) => `• <code>${escapeHtml(w)}</code>`).join("\n")
                    );
                }

                if (settings.spam_messages_enabled === "true" && checkLower) {
                    const normalizedCheck = normalizeForSpamCheck(text);
                    const spamMsgs = await getSpamList(db, "msg");
                    if (spamMsgs.some((m) => normalizeForSpamCheck(m) === normalizedCheck)) {
                        issues.push(`📝 <b>Полное совпадение:</b> сообщение совпадает со спам-шаблоном в базе`);
                    }
                }

                if (settings.spam_words_enabled === "true" && checkLower) {
                    const spamWords = await getSpamList(db, "word");
                    const foundWords = spamWords.filter((w) => matchSpamWord(text, w));
                    if (foundWords.length > 0) {
                        issues.push(
                            `🚫 <b>Запрещенные слова/фразы из базы (${foundWords.length} шт.):</b>\n` +
                                foundWords.map((w) => `• <code>${escapeHtml(w)}</code>`).join("\n")
                        );
                    }
                }

                let matchedTrigger = null;
                if (checkLower) {
                    const cleanUserText = checkLower.replace(/[^\p{L}\p{N}\s]/gu, "").replace(/\s+/g, " ").trim();
                    if (cleanUserText) {
                        const triggers = await getTriggers(db);
                        matchedTrigger = triggers.find((t) => {
                            const cleanKeyword = t.keyword
                                .toLowerCase()
                                .replace(/[^\p{L}\p{N}\s]/gu, "")
                                .replace(/\s+/g, " ")
                                .trim();
                            return cleanKeyword === cleanUserText;
                        });
                    }
                }

                let reply = `🔍 <b>Результат проверки сообщения:</b>\n\n`;
                if (issues.length > 0) {
                    reply +=
                        `❌ <b>СООБЩЕНИЕ БУДЕТ УДАЛЕНО!</b>\n` +
                        `Бот удалит его и выдаст варн/мут.\n\n` +
                        `📋 <b>Сработавшие правила:</b>\n\n` +
                        issues.join("\n\n");
                } else {
                    reply += `✅ <b>СООБЩЕНИЕ ЧИСТОЕ!</b>\nОно пройдет все фильтры и не будет удалено.`;
                }

                if (matchedTrigger) {
                    reply += `\n\n🤖 <i>На это сообщение также сработает умный автоответчик по слову: "${escapeHtml(matchedTrigger.keyword)}".</i>`;
                }

                reply += `\n\n<i>Отправьте следующее сообщение для проверки или нажмите кнопку ниже.</i>`;

                const testKb = {
                    inline_keyboard: [
                        [{ text: "🔒 Завершить проверку", callback_data: "cancel_state" }],
                        [{ text: "🔙 Главное меню", callback_data: "back_to_main" }],
                    ],
                };

                await callApi(token, "sendMessage", {
                    chat_id: chatId,
                    text: reply,
                    parse_mode: "HTML",
                    reply_markup: testKb,
                });
                return;
            }

            // Добавление триггера
            if (state === "ADD_TRIGGER") {
                const parts = text.split("||").map((s) => s.trim());
                if (parts.length < 2) {
                    return callApi(token, "sendMessage", {
                        chat_id: chatId,
                        text:
                            "❌ Неверный формат! Правильный формат:\n\n" +
                            "<code>ключевое слово || текст ответа || текст на кнопке</code>\n\n" +
                            "Или без кнопки:\n<code>ключевое слово || текст ответа</code>",
                        parse_mode: "HTML",
                    });
                }
                const keyword = sanitizeStoredText(parts[0]).toLowerCase();
                const responseText = parts[1];
                const buttonText = parts[2] || null;

                await db
                    .prepare(
                        `INSERT INTO triggers (keyword, response, button_text) VALUES (?, ?, ?) ON CONFLICT(keyword) DO UPDATE SET response=excluded.response, button_text=excluded.button_text`
                    )
                    .bind(keyword, responseText, buttonText)
                    .run();
                invalidateTriggersCache();
                await callApi(token, "sendMessage", {
                    chat_id: chatId,
                    text: `✅ Триггер для слова <b>"${escapeHtml(keyword)}"</b> сохранён!\n\n<i>Отправьте следующий или нажмите «Закончить».</i>`,
                    parse_mode: "HTML",
                    reply_markup: getFinishStateKeyboard(),
                });
                return;
            }

            // Удаление триггера
            if (state === "REMOVE_TRIGGER") {
                const kw = sanitizeStoredText(text).toLowerCase();
                const res = await db.prepare(`DELETE FROM triggers WHERE keyword = ?`).bind(kw).run();
                const deleted = (res.meta && res.meta.changes) || 0;
                if (deleted > 0) {
                    invalidateTriggersCache();
                    await callApi(token, "sendMessage", {
                        chat_id: chatId,
                        text: `✅ Триггер <b>"${escapeHtml(kw)}"</b> удалён.\n\n<i>Отправьте следующий для удаления или нажмите «Закончить».</i>`,
                        parse_mode: "HTML",
                        reply_markup: getFinishStateKeyboard(),
                    });
                } else {
                    await callApi(token, "sendMessage", {
                        chat_id: chatId,
                        text: `⚠️ Триггера <b>"${escapeHtml(kw)}"</b> нет в базе.\n\n<i>Попробуйте другое слово или нажмите «Закончить».</i>`,
                        parse_mode: "HTML",
                        reply_markup: getFinishStateKeyboard(),
                    });
                }
                return;
            }

            // Добавление владельца бота
            if (state === "ADD_OWNER") {
                let newOwnerId = "";
                if (message.forward_from && message.forward_from.id) {
                    newOwnerId = message.forward_from.id.toString();
                } else {
                    const match = text.trim().match(/^(\d{5,20})$/);
                    if (match) newOwnerId = match[1];
                }

                if (!newOwnerId) {
                    await callApi(token, "sendMessage", {
                        chat_id: chatId,
                        text: `❌ Не удалось определить ID.\nОтправьте цифровой <b>Telegram ID</b> (например, <code>123456789</code>) или перешлите сообщение от нужного аккаунта (если у него открыт профиль при пересылке).`,
                        parse_mode: "HTML",
                        reply_markup: getFinishStateKeyboard(),
                    });
                    return;
                }

                if (newOwnerId === ownerId) {
                    await callApi(token, "sendMessage", {
                        chat_id: chatId,
                        text: `ℹ️ Аккаунт <code>${newOwnerId}</code> уже является главным владельцем.`,
                        parse_mode: "HTML",
                        reply_markup: getFinishStateKeyboard(),
                    });
                    return;
                }

                const res = await db
                    .prepare(`INSERT OR IGNORE INTO owners (user_id) VALUES (?)`)
                    .bind(newOwnerId)
                    .run();
                invalidateOwnersCache();
                const inserted = (res.meta && res.meta.changes) || 0;
                const msgText =
                    inserted > 0
                        ? `✅ Владелец <code>${newOwnerId}</code> добавлен! Теперь он может управлять ботом и использовать команды «мут» / «пред» во всех чатах.`
                        : `ℹ️ Владелец <code>${newOwnerId}</code> уже есть в списке.`;

                await callApi(token, "sendMessage", {
                    chat_id: chatId,
                    text: `${msgText}\n\n<i>Можете добавить ещё один ID или нажать «Закончить».</i>`,
                    parse_mode: "HTML",
                    reply_markup: getFinishStateKeyboard(),
                });
                return;
            }

            // Удаление владельца бота
            if (state === "REMOVE_OWNER") {
                const match = text.trim().match(/^(\d{5,20})$/);
                if (!match) {
                    await callApi(token, "sendMessage", {
                        chat_id: chatId,
                        text: `❌ Отправьте цифровой <b>Telegram ID</b> владельца, которого нужно удалить.`,
                        parse_mode: "HTML",
                        reply_markup: getFinishStateKeyboard(),
                    });
                    return;
                }
                const remId = match[1];
                if (remId === ownerId) {
                    await callApi(token, "sendMessage", {
                        chat_id: chatId,
                        text: `⛔ Главного владельца (<code>${ownerId}</code>) нельзя удалить через бота.`,
                        parse_mode: "HTML",
                        reply_markup: getFinishStateKeyboard(),
                    });
                    return;
                }

                const res = await db.prepare(`DELETE FROM owners WHERE user_id = ?`).bind(remId).run();
                const deleted = (res.meta && res.meta.changes) || 0;
                if (deleted > 0) {
                    invalidateOwnersCache();
                    await callApi(token, "sendMessage", {
                        chat_id: chatId,
                        text: `✅ Владелец <code>${remId}</code> удалён.\n\n<i>Отправьте следующий ID или нажмите «Закончить».</i>`,
                        parse_mode: "HTML",
                        reply_markup: getFinishStateKeyboard(),
                    });
                } else {
                    await callApi(token, "sendMessage", {
                        chat_id: chatId,
                        text: `⚠️ Владельца с ID <code>${remId}</code> нет в списке.\n\n<i>Попробуйте другой ID или нажмите «Закончить».</i>`,
                        parse_mode: "HTML",
                        reply_markup: getFinishStateKeyboard(),
                    });
                }
                return;
            }

            // Добавление спам-слов (по одному или пачкой) или полных спам-текстов
            if (state === "ADD_SPAM_WORD" || state === "ADD_SPAM_MSG") {
                const type = state === "ADD_SPAM_MSG" ? "msg" : "word";
                const items =
                    type === "msg"
                        ? text
                              .split("||")
                              .map((s) => sanitizeStoredText(s).toLowerCase())
                              .filter((s) => s.length > 0)
                        : text
                              .split(/[\n,]|\|\|/)
                              .map((s) => sanitizeStoredText(s).toLowerCase())
                              .filter((s) => s.length > 0);

                let addedCount = 0;
                let duplicateCount = 0;
                for (const item of items) {
                    const res = await db
                        .prepare(`INSERT OR IGNORE INTO spam (type, content) VALUES (?, ?)`)
                        .bind(type, item)
                        .run();
                    if (res.meta && res.meta.changes > 0) addedCount++;
                    else duplicateCount++;
                }
                if (addedCount > 0) invalidateSpamCache(type);

                let replyText = "";
                if (addedCount > 0) {
                    replyText = `✅ Добавлено: <b>${addedCount}</b>.`;
                    if (duplicateCount > 0) replyText += ` (Уже были в базе: ${duplicateCount})`;
                } else if (duplicateCount > 0) {
                    replyText = `ℹ️ Уже есть в базе (${duplicateCount} шт.).`;
                } else {
                    replyText = `⚠️ Пустой ввод.`;
                }

                await callApi(token, "sendMessage", {
                    chat_id: chatId,
                    text: `${replyText}\n\n<i>Отправьте следующее или нажмите «Закончить».</i>`,
                    parse_mode: "HTML",
                    reply_markup: getFinishStateKeyboard(),
                });
                return;
            }

            if (state === "REMOVE_SPAM_WORD" || state === "REMOVE_SPAM_MSG") {
                const type = state === "REMOVE_SPAM_MSG" ? "msg" : "word";
                const items =
                    type === "msg"
                        ? text
                              .split("||")
                              .map((s) => sanitizeStoredText(s).toLowerCase())
                              .filter((s) => s.length > 0)
                        : text
                              .split(/[\n,]|\|\|/)
                              .map((s) => sanitizeStoredText(s).toLowerCase())
                              .filter((s) => s.length > 0);

                let deletedCount = 0;
                const notFound = [];
                for (const item of items) {
                    const res = await db
                        .prepare(`DELETE FROM spam WHERE type = ? AND content = ?`)
                        .bind(type, item)
                        .run();
                    if (res.meta && res.meta.changes > 0) deletedCount++;
                    else notFound.push(item);
                }
                if (deletedCount > 0) invalidateSpamCache(type);

                let replyText = "";
                if (deletedCount > 0 && notFound.length === 0) {
                    replyText = `✅ Удалено из базы: <b>${deletedCount}</b>.`;
                } else if (deletedCount > 0 && notFound.length > 0) {
                    replyText = `✅ Удалено: <b>${deletedCount}</b>.\n⚠️ Не найдено в базе: ${notFound
                        .slice(0, 10)
                        .map((w) => `<code>${escapeHtml(w)}</code>`)
                        .join(", ")}`;
                } else {
                    replyText = `⚠️ Такого ${type === "msg" ? "текста" : "слова"} нет в базе.`;
                }

                await callApi(token, "sendMessage", {
                    chat_id: chatId,
                    text: `${replyText}\n\n<i>Отправьте следующее для удаления или нажмите «Закончить».</i>`,
                    parse_mode: "HTML",
                    reply_markup: getFinishStateKeyboard(),
                });
                return;
            }
            }
        }
    }

    // Обработка /start в ЛС
    if (!isEdited && message.text === "/start" && message.chat.type === "private") {
        if (userIsOwner) {
            const reply =
                "🤖 Бот модерации чата <b>Bond Market</b>\n\nВам доступна панель администратора по кнопке ниже.";
            await callApi(token, "sendMessage", {
                chat_id: chatId,
                text: reply,
                parse_mode: "HTML",
                reply_markup: getOwnerReplyKeyboard(),
            });
            return;
        }

        const blockReq = await db
            .prepare(`SELECT timestamp FROM spamblock_requests WHERE user_id = ?`)
            .bind(userId)
            .first();
        const now = Date.now();
        const canSendSpamBlock = !blockReq || now - blockReq.timestamp > 86400000;

        let userKb = null;
        if (canSendSpamBlock) {
            userKb = {
                inline_keyboard: [[{ text: "🛑 У меня спам-блок", callback_data: "claim_spamblock" }]],
            };
        }

        await callApi(token, "sendMessage", {
            chat_id: chatId,
            text: getUserWelcomeText(canSendSpamBlock),
            parse_mode: "HTML",
            reply_markup: userKb,
        });
        return;
    }

    if (!isEdited && message.text === "🔧 Меню владельца" && userIsOwner && message.chat.type === "private") {
        await callApi(token, "sendMessage", {
            chat_id: chatId,
            text: "🔧 <b>Главное меню управления</b>",
            reply_markup: getMainMenuKeyboard(),
            parse_mode: "HTML",
        });
        return;
    }

    // 5. Группы: команды владельца/анон-админа, модерация и автоответчик
    if (message.chat.type !== "private") {
        // Сначала проверяем ручные команды "мут <дней>" и "пред <причина>" (только владелец или админ от лица чата)
        if (!isEdited) {
            const handledCommand = await handleAdminReplyCommand(message, db, token, settings, ownerId);
            if (handledCommand) return;
        }

        const text = message.text || message.caption || "";
        const textLower = text.toLowerCase().trim();

        // Админский щит
        if (userIsOwner) return;
        if (userId === ANON_ADMIN_ID || (message.sender_chat && message.sender_chat.id.toString() === chatId)) return;

        let isAdmin = await db
            .prepare(`SELECT 1 FROM admins WHERE chat_id = ? AND user_id = ?`)
            .bind(chatId, userId)
            .first();
        if (!isAdmin && userId) {
            const chatMember = await callApi(token, "getChatMember", { chat_id: chatId, user_id: userId });
            if (
                chatMember.ok &&
                (chatMember.result.status === "administrator" || chatMember.result.status === "creator")
            ) {
                await db
                    .prepare(`INSERT OR REPLACE INTO admins (chat_id, user_id) VALUES (?, ?)`)
                    .bind(chatId, userId)
                    .run();
                isAdmin = true;
            }
        }
        if (isAdmin) return;

        // Сохраняем ID сообщения пользователя (для массового удаления при команде "мут" / "пред")
        if (!isEdited && userId) {
            await trackUserMessage(db, chatId, userId, message.message_id);
        }

        let violationType = null;

        // 1. Анти-пересылка
        if (settings.anti_forward_enabled === "true" && (message.forward_date || message.forward_origin)) {
            violationType = "запрет пересылки сообщений";
        }

        // 2. Карантин медиа для новых пользователей
        const isKnownUser = await db.prepare(`SELECT 1 FROM user_activity WHERE user_id = ?`).bind(userId).first();
        if (!isKnownUser) {
            if (
                !violationType &&
                settings.no_naked_media_enabled === "true" &&
                (message.photo || message.video) &&
                !message.caption
            ) {
                violationType = "первое сообщение не может быть фото/видео без текста";
            }
            if (!violationType && userId) {
                await db.prepare(`INSERT OR IGNORE INTO user_activity (user_id) VALUES (?)`).bind(userId).run();
            }
        }

        // 3. Ссылки, каналы и боты (юзернеймы обычных людей разрешены)
        if (!violationType && settings.links_filter_enabled === "true") {
            const linkCheck = await checkLinksAndMentions(message, token);
            if (linkCheck) violationType = linkCheck;
        }

        // 4. Смешанный алфавит внутри слов
        if (!violationType && settings.mixed_alphabet_enabled === "true" && hasMixedAlphabet(text)) {
            violationType = "смешанный алфавит";
        }

        // 5. Спам-сообщения и спам-слова/фразы (с нормализацией гомоглифов и знаков препинания)
        if (!violationType && textLower) {
            if (settings.spam_messages_enabled === "true") {
                const normalizedText = normalizeForSpamCheck(text);
                const spamMsgs = await getSpamList(db, "msg");
                if (spamMsgs.some((m) => normalizeForSpamCheck(m) === normalizedText)) {
                    violationType = "запрещённое сообщение";
                }
            }

            if (!violationType && settings.spam_words_enabled === "true") {
                const spamWords = await getSpamList(db, "word");
                for (const word of spamWords) {
                    if (matchSpamWord(text, word)) {
                        violationType = "запрещённое слово";
                        break;
                    }
                }
            }
        }

        // Наказание при нарушении
        if (violationType) {
            await callApi(token, "deleteMessage", { chat_id: chatId, message_id: message.message_id });
            await addStat(db, "del_msg");

            const warnReq = await db
                .prepare(`SELECT count FROM warnings WHERE chat_id = ? AND user_id = ?`)
                .bind(chatId, userId)
                .first();
            const currentWarnings = warnReq ? warnReq.count + 1 : 1;
            const maxWarnings = parseInt(settings.max_warnings || "2", 10);
            const mention = getUserMention(user);

            if (currentWarnings >= maxWarnings) {
                let muteUntil = 0;
                if (settings.mute_duration !== "0") {
                    muteUntil = Math.floor(Date.now() / 1000) + parseInt(settings.mute_duration, 10);
                }

                await callApi(token, "restrictChatMember", {
                    chat_id: chatId,
                    user_id: userId,
                    permissions: mutedPermissions,
                    until_date: muteUntil,
                });
                await addStat(db, "mute");
                await db.prepare(`DELETE FROM warnings WHERE chat_id = ? AND user_id = ?`).bind(chatId, userId).run();

                const durText =
                    settings.mute_duration === "0" ? "навсегда" : `на ${formatMuteDuration(settings.mute_duration)}`;
                const warnMsg = await callApi(token, "sendMessage", {
                    chat_id: chatId,
                    text: `${mention}\n\n⚠️ Предупреждение (${maxWarnings}/${maxWarnings})\nПричина: ${violationType} 🤐\n\n🔇 Вы замьючены ${durText}.`,
                    parse_mode: "HTML",
                });

                if (settings.self_cleanup_enabled === "true" && warnMsg.ok) {
                    await scheduleMessageDelete(db, chatId, warnMsg.result.message_id, 30000);
                }
            } else {
                await db
                    .prepare(
                        `INSERT INTO warnings (chat_id, user_id, count) VALUES (?, ?, ?) ON CONFLICT(chat_id, user_id) DO UPDATE SET count = excluded.count`
                    )
                    .bind(chatId, userId, currentWarnings)
                    .run();
                await addStat(db, "warn");

                const warnMsg = await callApi(token, "sendMessage", {
                    chat_id: chatId,
                    text: `${mention}\n\n⚠️ Предупреждение (${currentWarnings}/${maxWarnings})\nПричина: ${violationType} 🤐`,
                    parse_mode: "HTML",
                });

                if (settings.self_cleanup_enabled === "true" && warnMsg.ok) {
                    await scheduleMessageDelete(db, chatId, warnMsg.result.message_id, 15000);
                }
            }
            return;
        }

        // Умный автоответчик (только для новых сообщений без нарушений)
        if (!isEdited && textLower) {
            const cleanUserText = textLower.replace(/[^\p{L}\p{N}\s]/gu, "").replace(/\s+/g, " ").trim();
            if (cleanUserText) {
                const triggers = await getTriggers(db);
                const trigger = triggers.find((t) => {
                    const cleanKeyword = t.keyword
                        .toLowerCase()
                        .replace(/[^\p{L}\p{N}\s]/gu, "")
                        .replace(/\s+/g, " ")
                        .trim();
                    return cleanKeyword === cleanUserText;
                });

                if (trigger) {
                    let kb = null;
                    if (trigger.button_text) {
                        kb = { inline_keyboard: [[{ text: trigger.button_text, url: GROUP_APP_URL }]] };
                    }

                    const responseMsg = await callApi(token, "sendMessage", {
                        chat_id: chatId,
                        text: trigger.response,
                        parse_mode: "HTML",
                        reply_markup: kb,
                        reply_to_message_id: message.message_id,
                    });

                    if (settings.self_cleanup_enabled === "true" && responseMsg.ok) {
                        await scheduleMessageDelete(db, chatId, responseMsg.result.message_id, 300000);
                    }
                }
            }
        }
    }
}
