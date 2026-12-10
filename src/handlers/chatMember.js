// Обработка обновлений участников чата (размут, назначение/снятие админов)

export async function handleChatMemberUpdate(chatMemberUpdate, db) {
    const chatId = chatMemberUpdate.chat.id.toString();
    const userId = chatMemberUpdate.new_chat_member.user.id.toString();
    const oldStatus = chatMemberUpdate.old_chat_member.status;
    const newStatus = chatMemberUpdate.new_chat_member.status;

    if (
        oldStatus === "restricted" &&
        (newStatus === "member" || newStatus === "administrator" || newStatus === "creator")
    ) {
        await db.prepare(`DELETE FROM warnings WHERE chat_id = ? AND user_id = ?`).bind(chatId, userId).run();
    }

    if (newStatus === "administrator" || newStatus === "creator") {
        await db.prepare(`INSERT OR REPLACE INTO admins (chat_id, user_id) VALUES (?, ?)`).bind(chatId, userId).run();
    } else if (oldStatus === "administrator" && newStatus !== "administrator") {
        await db.prepare(`DELETE FROM admins WHERE chat_id = ? AND user_id = ?`).bind(chatId, userId).run();
    }
}
