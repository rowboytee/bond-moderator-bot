# Bond Модератор (Cloudflare Workers + D1)

Модульный Telegram-бот для модерации чатов на базе Cloudflare Workers и D1.

## Структура проекта
- `src/index.js` — точка входа Worker (`fetch`, `scheduled`), проверка `WEBHOOK_SECRET`, роутинг апдейтов (`message`, `edited_message`, `callback_query`, `chat_member`).
- `src/config.js` — константы, права доступа (`mutedPermissions` / `unmutedPermissions`).
- `src/api.js` — вызовы Telegram Bot API и массовое удаление сообщений (`deleteMessagesBatch`).
- `src/db.js` — схема D1 с индексами, кэширование настроек/спам-базы/триггеров, учёт сообщений пользователей.
- `src/utils.js` — фильтры (поиск спам-слов строго по границам слов, смешанный алфавит, ссылки + умная проверка `@username` на каналы/ботов).
- `src/keyboards.js` — меню и клавиатуры.
- `src/worker.js` — фоновый воркер очистки и перевод истёкших капч в мут на 7 дней.
- `src/handlers/adminCommands.js` — команды `мут <дней>` и `пред <причина>` (только владелец и админ от лица чата).
- `src/handlers/message.js` — модерация, капча, анти-рейд, ЛС владельца, автоответчик.
- `src/handlers/callback.js` — обработка кнопок админки, капчи и спам-блока.
- `src/handlers/chatMember.js` — синхронизация админов и сброс варнов при размуте.

## Настройка и деплой
1. Укажите `database_id` вашей D1-базы в `wrangler.toml`.
2. Задайте секреты в Cloudflare Workers:
   ```bash
   npx wrangler secret put BOT_TOKEN
   npx wrangler secret put OWNER_ID
   npx wrangler secret put WEBHOOK_SECRET
   ```
3. Задеплойте:
   ```bash
   npm run deploy
   ```
4. Установите вебхук с тем же `secret_token` (и `allowed_updates`, включая `edited_message` и `chat_member`):
   ```
   https://api.telegram.org/bot<BOT_TOKEN>/setWebhook?url=https://<YOUR_WORKER_URL>&secret_token=<WEBHOOK_SECRET>&allowed_updates=["message","edited_message","callback_query","chat_member"]
   ```
