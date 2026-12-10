// Константы и права доступа

export const GROUP_APP_URL = "https://t.me/B0ndMarket_Bot/BondMarket";
export const APPEAL_CONTACT = "@Bond_LS";
export const ANON_ADMIN_ID = "1087968824";

export const mutedPermissions = {
    can_send_messages: false,
    can_send_polls: false,
    can_send_other_messages: false,
    can_add_web_page_previews: false,
    can_change_info: false,
    can_invite_users: false,
    can_pin_messages: false,
    can_send_audios: false,
    can_send_documents: false,
    can_send_photos: false,
    can_send_videos: false,
    can_send_video_notes: false,
    can_send_voice_notes: false,
};

export const unmutedPermissions = {
    can_send_messages: true,
    can_send_polls: true,
    can_send_other_messages: true,
    can_add_web_page_previews: true,
    can_change_info: false,
    can_invite_users: true,
    can_pin_messages: false,
    can_send_audios: true,
    can_send_documents: true,
    can_send_photos: true,
    can_send_videos: true,
    can_send_video_notes: true,
    can_send_voice_notes: true,
};

export function getOwnerId(env) {
    return (env.OWNER_ID || "8908734983").toString();
}
