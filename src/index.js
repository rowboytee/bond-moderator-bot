// Точка входа Cloudflare Worker

import { getOwnerId } from "./config.js";
import { ensureDbReady } from "./db.js";
import { handleCallbackQuery } from "./handlers/callback.js";
import { handleChatMemberUpdate } from "./handlers/chatMember.js";
import { handleMessage } from "./handlers/message.js";
import { backgroundWorker } from "./worker.js";

export default {
    async fetch(request, env, ctx) {
        if (request.method !== "POST") {
            return new Response("Bot is active!");
        }

        // Проверка секретного токена вебхука Telegram (если задан в env.WEBHOOK_SECRET)
        if (env.WEBHOOK_SECRET) {
            const secretHeader = request.headers.get("X-Telegram-Bot-Api-Secret-Token");
            if (secretHeader !== env.WEBHOOK_SECRET) {
                return new Response("Unauthorized", { status: 401 });
            }
        }

        const token = env.BOT_TOKEN;
        if (!token) {
            console.error("BOT_TOKEN is not configured in environment secrets");
            return new Response("Server Misconfigured", { status: 500 });
        }

        const db = env.DB;
        const ownerId = getOwnerId(env);

        let update;
        try {
            update = await request.json();
        } catch (_) {
            return new Response("OK");
        }

        try {
            await ensureDbReady(db);
            ctx.waitUntil(backgroundWorker(db, token));

            if (update.message) {
                await handleMessage(update.message, db, token, ownerId, false);
            } else if (update.edited_message) {
                await handleMessage(update.edited_message, db, token, ownerId, true);
            } else if (update.callback_query) {
                await handleCallbackQuery(update.callback_query, db, token, ownerId);
            } else if (update.chat_member) {
                await handleChatMemberUpdate(update.chat_member, db);
            }
        } catch (error) {
            console.error("Ошибка обработки update:", error);
        }

        return new Response("OK");
    },

    async scheduled(event, env, ctx) {
        if (!env.BOT_TOKEN) return;
        await ensureDbReady(env.DB);
        await backgroundWorker(env.DB, env.BOT_TOKEN);
    },
};
