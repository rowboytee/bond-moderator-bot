// Команды модерации от владельца или админа от лица чата: "мут <дней>" и "пред <причина>"

import { callApi, deleteMessagesBatch } from "../api.js";
import { ANON_ADMIN_ID, APPEAL_CONTACT, mutedPermissions } from "../config.js";
import { addStat, getAndClearUserMessages, isOwnerUser, scheduleMessageDelete } from "../db.js";
import { escapeHtml, formatMuteDuration, getUserMention } from "../utils.js";

const MAX_MANUAL_WARNS = 3;

export async function isOwnerOrChatAnonAdmin(db, message, userId, chatId, ownerId) {
    if (await isOwnerUser(db, userId, ownerId)) return true;
    if (userId === ANON_ADMIN_ID) return true;
    if (message.sender_chat && message.sender_chat.id.toString() === chatId) return true;
    return false;
}

// Возвращает true, если сообщение было обработано как команда мут/пред
export async function handleAdminReplyCommand(message, db, token, settings, ownerId) {
    const chatId = message.chat.id.toString();
    const userId = message.from ? message.from.id.toString() : "";

    // Доступно ТОЛЬКО владельцам или админу от лица чата (обычным админам недоступно)
    if (!(await isOwnerOrChatAnonAdmin(db, message, userId, chatId, ownerId))) {
        return false;
    }

    const text = (message.text || "").trim();
    if (!text || !message.reply_to_message || !message.reply_to_message.from) {
        return false;
    }

    const targetUser = message.reply_to_message.from;
    const targetUserId = targetUser.id.toString();

    // Команда: мут <дней> (например: "мут 50")
    const muteMatch = text.match(/^мут\s+(\d+)$/i);
    if (muteMatch) {
        const days = parseInt(muteMatch[1], 10);
        if (isNaN(days) || days <= 0) return false;

        const muteUntil = Math.floor(Date.now() / 1000) + days * 86400;

        const restrictRes = await callApi(token, "restrictChatMember", {
            chat_id: chatId,
            user_id: targetUserId,
            permissions: mutedPermissions,
            until_date: muteUntil,
        });
        if (!restrictRes.ok) {
            console.error("restrictChatMember (mute) failed:", restrictRes.description);
        }

        const mention = getUserMention(targetUser);
        const replyText =
            `${mention}\n\n` +
            `🔇 Вам выдан мут на <b>${days} дн.</b>\n` +
            `<blockquote>Для разжалования — ${APPEAL_CONTACT}</blockquote>`;

        const sent = await callApi(token, "sendMessage", {
            chat_id: chatId,
            text: replyText,
            parse_mode: "HTML",
        });
        if (!sent.ok) {
            console.error("sendMessage (mute) failed:", sent.description);
        }

        await addStat(db, "mute");
        await db.prepare(`DELETE FROM warnings WHERE chat_id = ? AND user_id = ?`).bind(chatId, targetUserId).run();

        // Удаляем все сохранённые сообщения пользователя + сообщение, на которое ответили + сообщение админа
        const userMsgIds = await getAndClearUserMessages(db, chatId, targetUserId);
        await deleteMessagesBatch(token, chatId, [
            ...userMsgIds,
            message.reply_to_message.message_id,
            message.message_id,
        ]);

        if (settings.self_cleanup_enabled === "true" && sent.ok) {
            await scheduleMessageDelete(db, chatId, sent.result.message_id, 30000);
        }
        return true;
    }

    // Команда: пред <причина> (например: "пред продажа новой продукции")
    const warnMatch = text.match(/^пред(?:\s+([\s\S]+))?$/i);
    if (warnMatch) {
        const reason = (warnMatch[1] || "нарушение правил чата").trim();

        // Удаляем все сохранённые сообщения пользователя + сообщение, на которое ответили + сообщение админа
        const userMsgIds = await getAndClearUserMessages(db, chatId, targetUserId);
        await deleteMessagesBatch(token, chatId, [
            ...userMsgIds,
            message.reply_to_message.message_id,
            message.message_id,
        ]);
        await addStat(db, "del_msg");

        const warnReq = await db
            .prepare(`SELECT count FROM warnings WHERE chat_id = ? AND user_id = ?`)
            .bind(chatId, targetUserId)
            .first();
        const currentWarnings = warnReq ? warnReq.count + 1 : 1;
        const mention = getUserMention(targetUser);

        let replyText = "";

        if (currentWarnings >= MAX_MANUAL_WARNS) {
            let muteUntil = 0;
            if (settings.mute_duration !== "0") {
                muteUntil = Math.floor(Date.now() / 1000) + parseInt(settings.mute_duration, 10);
            }

            await callApi(token, "restrictChatMember", {
                chat_id: chatId,
                user_id: targetUserId,
                permissions: mutedPermissions,
                until_date: muteUntil,
            });
            await addStat(db, "mute");
            await db.prepare(`DELETE FROM warnings WHERE chat_id = ? AND user_id = ?`).bind(chatId, targetUserId).run();

            const durText =
                settings.mute_duration === "0" ? "навсегда" : `на ${formatMuteDuration(settings.mute_duration)}`;

            replyText =
                `${mention}\n\n` +
                `⚠️ Пред ${MAX_MANUAL_WARNS}/${MAX_MANUAL_WARNS}\n` +
                `Причина: ${escapeHtml(reason)}\n` +
                `🔇 Вы замьючены ${durText}.\n` +
                `<blockquote>Писать, согласовать продажу/разжаловать пред — ${APPEAL_CONTACT}</blockquote>`;
        } else {
            await db
                .prepare(
                    `INSERT INTO warnings (chat_id, user_id, count) VALUES (?, ?, ?) ON CONFLICT(chat_id, user_id) DO UPDATE SET count = excluded.count`
                )
                .bind(chatId, targetUserId, currentWarnings)
                .run();
            await addStat(db, "warn");

            replyText =
                `${mention}\n\n` +
                `⚠️ Пред ${currentWarnings}/${MAX_MANUAL_WARNS}\n` +
                `Причина: ${escapeHtml(reason)}\n` +
                `<blockquote>Писать, согласовать продажу/разжаловать пред — ${APPEAL_CONTACT}</blockquote>`;
        }

        const sent = await callApi(token, "sendMessage", {
            chat_id: chatId,
            text: replyText,
            parse_mode: "HTML",
        });

        if (settings.self_cleanup_enabled === "true" && sent.ok) {
            await scheduleMessageDelete(db, chatId, sent.result.message_id, 30000);
        }
        return true;
    }

    return false;
}
