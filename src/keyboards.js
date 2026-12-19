// Клавиатуры и тексты меню

import { sym, formatMuteDuration } from "./utils.js";

export function getVerifyKeyboard(userId) {
    return {
        inline_keyboard: [[{ text: "✅ Я человек — разрешить мне писать", callback_data: `verify:${userId}` }]],
    };
}

export function getOwnerReplyKeyboard() {
    return {
        keyboard: [[{ text: "🔧 Меню владельца" }]],
        resize_keyboard: true,
        one_time_keyboard: false,
    };
}

export function getFinishStateKeyboard() {
    return {
        inline_keyboard: [[{ text: "🔒 Закончить", callback_data: "cancel_state" }]],
    };
}

export function getMainMenuKeyboard() {
    return {
        inline_keyboard: [
            [{ text: "🛡 Защита и фильтры", callback_data: "menu_protection" }],
            [{ text: "📝 Управление спам-базой", callback_data: "menu_spam" }],
            [{ text: "🔍 Проверить текст на спам", callback_data: "test_message" }],
            [{ text: "🤖 Умный автоответчик", callback_data: "menu_triggers" }],
            [{ text: "⚖️ Настройки наказаний", callback_data: "menu_punish" }],
            [{ text: "🧹 Очистка чата", callback_data: "menu_cleanup" }],
            [{ text: "👥 Админы чатов", callback_data: "menu_admins" }],
            [{ text: "📊 Статистика бота", callback_data: "show_stats" }],
            [{ text: "🔒 Закрыть меню", callback_data: "close_menu" }],
        ],
    };
}

export function getProtectionMenuKeyboard(settings) {
    return {
        inline_keyboard: [
            [{ text: `🛡 Капча: ${sym(settings.captcha_enabled)}`, callback_data: "t_captcha" }],
            [{ text: `⚔️ Анти-рейд: ${sym(settings.anti_raid_enabled)}`, callback_data: "t_anti_raid" }],
            [{ text: `🔗 Запрет ссылок/каналов/ботов: ${sym(settings.links_filter_enabled)}`, callback_data: "t_links" }],
            [{ text: `🌐 Запрет смеш. алфавита: ${sym(settings.mixed_alphabet_enabled)}`, callback_data: "t_mixed" }],
            [{ text: `↪️ Запрет пересылки: ${sym(settings.anti_forward_enabled)}`, callback_data: "t_anti_forward" }],
            [{ text: `🖼 Карантин медиа: ${sym(settings.no_naked_media_enabled)}`, callback_data: "t_no_naked" }],
            [{ text: "🔙 Назад на главную", callback_data: "back_to_main" }],
        ],
    };
}

export function getSpamMenuKeyboard(settings) {
    return {
        inline_keyboard: [
            [{ text: `Модуль: Спам-тексты ${sym(settings.spam_messages_enabled)}`, callback_data: "t_spam_msg" }],
            [{ text: `Модуль: Спам-слова/фразы ${sym(settings.spam_words_enabled)}`, callback_data: "t_spam_word" }],
            [
                { text: "➕ Доб. слово/фразу (пачкой)", callback_data: "add_spam_word" },
                { text: "➖ Удал. слово", callback_data: "remove_spam_word" },
            ],
            [
                { text: "➕ Доб. текст", callback_data: "add_spam_msg" },
                { text: "➖ Удал. текст", callback_data: "remove_spam_msg" },
            ],
            [{ text: "📖 Список спам-слов (по стр.)", callback_data: "list_words:0" }],
            [{ text: "📑 Список спам-текстов", callback_data: "list_msgs:0" }],
            [{ text: "📤 Выгрузить спам-базу (.txt)", callback_data: "export_spam" }],
            [{ text: "🔍 Проверить текст на спам", callback_data: "test_message" }],
            [{ text: "🔙 Назад на главную", callback_data: "back_to_main" }],
        ],
    };
}

export function getTriggersMenuKeyboard() {
    return {
        inline_keyboard: [
            [{ text: "➕ Добавить триггер", callback_data: "add_trigger" }],
            [{ text: "➖ Удалить триггер", callback_data: "remove_trigger" }],
            [{ text: "📋 Список триггеров", callback_data: "show_triggers" }],
            [{ text: "📤 Выгрузить триггеры (.txt)", callback_data: "export_triggers" }],
            [{ text: "🔙 Назад на главную", callback_data: "back_to_main" }],
        ],
    };
}

export function getPunishMenuKeyboard(settings) {
    return {
        inline_keyboard: [
            [{ text: `⚠️ Варнов до мута: ${settings.max_warnings}`, callback_data: "cycle_warnings" }],
            [{ text: `⏳ Время мута: ${formatMuteDuration(settings.mute_duration)}`, callback_data: "cycle_mute" }],
            [{ text: "🔙 Назад на главную", callback_data: "back_to_main" }],
        ],
    };
}

export function getCleanupMenuKeyboard(settings) {
    return {
        inline_keyboard: [
            [{ text: `🚪 Удалять входы/выходы: ${sym(settings.auto_cleanup_enabled)}`, callback_data: "t_auto_cleanup" }],
            [{ text: `📌 Системные (закрепы и др): ${sym(settings.system_messages_cleanup_enabled)}`, callback_data: "t_sys_cleanup" }],
            [{ text: `🤖 Авто-удаление ответов бота: ${sym(settings.self_cleanup_enabled)}`, callback_data: "t_self_cleanup" }],
            [{ text: "🔙 Назад на главную", callback_data: "back_to_main" }],
        ],
    };
}

export function getAdminsMenuKeyboard() {
    return {
        inline_keyboard: [
            [{ text: "🔄 Синхронизировать админов сейчас", callback_data: "sync_admins" }],
            [{ text: "👑 Список владельцев бота", callback_data: "list_owners" }],
            [
                { text: "➕ Добавить владельца", callback_data: "add_owner" },
                { text: "➖ Удалить владельца", callback_data: "remove_owner" },
            ],
            [{ text: "🔙 Назад на главную", callback_data: "back_to_main" }],
        ],
    };
}

export function getUserWelcomeText(canSendSpamBlock) {
    let text =
        `👋 <b>Вас приветствует Bond Модератор!</b>\n\n` +
        `🛡 Я слежу за порядком, блокирую спам, рейды и стороннюю рекламу в чатах.\n\n` +
        `💡 <b>Хочешь себе такого же бота или бота на заказ?</b>\n` +
        `Пиши сюда 👉 @iwicb\n\n` +
        `⚠️ <b>Тебе выдали мут по ошибке?</b>\n` +
        `Напиши сюда 👉 @pystak71`;

    if (canSendSpamBlock) {
        text += `\n\n🛑 <i>Если у вас спам-блок и вы не можете написать первым — нажмите кнопку ниже, чтобы уведомить администратора.</i>`;
    } else {
        text += `\n\n<i>ℹ️ Вы уже отправили запрос администратору. Дождитесь ответа или повторите попытку через 24 часа.</i>`;
    }
    return text;
}
