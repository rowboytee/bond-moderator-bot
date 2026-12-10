// Фоновый воркер очистки и истёкших капч

import { callApi } from "./api.js";
import { mutedPermissions } from "./config.js";

let lastCleanup = 0;

export async function backgroundWorker(db, token) {
    const now = Date.now();
    if (now - lastCleanup < 5000) return;
    lastCleanup = now;

    try {
        // 1. Отложенное удаление сообщений бота
        const { results: delayed } = await db
            .prepare(`SELECT chat_id, msg_id FROM delayed_deletes WHERE execute_at <= ?`)
            .bind(now)
            .all();

        if (delayed && delayed.length > 0) {
            for (const row of delayed) {
                await callApi(token, "deleteMessage", { chat_id: row.chat_id, message_id: row.msg_id });
                await db
                    .prepare(`DELETE FROM delayed_deletes WHERE chat_id = ? AND msg_id = ?`)
                    .bind(row.chat_id, row.msg_id)
                    .run();
            }
        }

        // 2. Очистка старых записей анти-рейда (> 2 минут)
        await db.prepare(`DELETE FROM joins_log WHERE timestamp < ?`).bind(now - 120000).run();

        // 3. Очистка старых ID сообщений пользователей (> 48 часов)
        await db.prepare(`DELETE FROM user_messages WHERE timestamp < ?`).bind(now - 48 * 3600 * 1000).run();

        // 4. Истёкшие капчи (> 12 минут): удаляем сообщение с капчей и переводим мут на 7 дней (потом авторазмут)
        const { results: expiredCaptchas } = await db
            .prepare(`SELECT chat_id, user_id, msg_id FROM captchas WHERE timestamp < ?`)
            .bind(now - 720000)
            .all();

        if (expiredCaptchas && expiredCaptchas.length > 0) {
            const muteUntil7Days = Math.floor(now / 1000) + 7 * 86400;
            for (const row of expiredCaptchas) {
                await callApi(token, "deleteMessage", { chat_id: row.chat_id, message_id: row.msg_id });
                await callApi(token, "restrictChatMember", {
                    chat_id: row.chat_id,
                    user_id: row.user_id,
                    permissions: mutedPermissions,
                    until_date: muteUntil7Days,
                });
                await db
                    .prepare(`DELETE FROM captchas WHERE chat_id = ? AND user_id = ?`)
                    .bind(row.chat_id, row.user_id)
                    .run();
            }
        }
    } catch (e) {
        console.error("BG Worker error:", e);
    }
}
