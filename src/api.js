// Обёртка для Telegram Bot API

export async function callApi(token, method, data = {}) {
    try {
        const cleanData = {};
        for (const key in data) {
            if (data[key] !== null && data[key] !== undefined) {
                cleanData[key] = data[key];
            }
        }

        const url = `https://api.telegram.org/bot${token}/${method}`;
        const response = await fetch(url, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(cleanData),
        });
        return await response.json();
    } catch (err) {
        console.error(`Telegram API [${method}] Error:`, err);
        return { ok: false, description: err.message };
    }
}

// Отправка текстового файла (документа) в Telegram
export async function sendDocument(token, chatId, filename, content, caption = "") {
    try {
        const form = new FormData();
        form.append("chat_id", chatId);
        if (caption) {
            form.append("caption", caption);
            form.append("parse_mode", "HTML");
        }
        form.append("document", new Blob([content], { type: "text/plain;charset=utf-8" }), filename);

        const url = `https://api.telegram.org/bot${token}/sendDocument`;
        const response = await fetch(url, { method: "POST", body: form });
        return await response.json();
    } catch (err) {
        console.error("Telegram API [sendDocument] Error:", err);
        return { ok: false, description: err.message };
    }
}

// Массовое удаление сообщений (пачками по 100 шт. через deleteMessages)
export async function deleteMessagesBatch(token, chatId, messageIds) {
    const uniqueIds = [...new Set(messageIds.filter(Boolean))];
    if (uniqueIds.length === 0) return;

    for (let i = 0; i < uniqueIds.length; i += 100) {
        const chunk = uniqueIds.slice(i, i + 100);
        if (chunk.length === 1) {
            await callApi(token, "deleteMessage", { chat_id: chatId, message_id: chunk[0] });
        } else {
            const res = await callApi(token, "deleteMessages", { chat_id: chatId, message_ids: chunk });
            if (!res.ok) {
                // Фолбэк по одному (ограничиваем до 15, чтобы не упереться в лимит 50 subrequests Cloudflare Workers)
                for (const id of chunk.slice(0, 15)) {
                    await callApi(token, "deleteMessage", { chat_id: chatId, message_id: id });
                }
            }
        }
    }
}
