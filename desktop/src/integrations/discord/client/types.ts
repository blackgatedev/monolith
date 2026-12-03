// Shapes of the (trimmed) Discord objects the Rust core forwards. Only what the UI renders.

export interface DUser { id: string; username: string; global_name?: string | null; avatar?: string | null; discriminator?: string; bot?: boolean; system?: boolean }
export interface DRole { id: string; name?: string; color?: number; colors?: { primary_color?: number }; position?: number; permissions?: string; hoist?: boolean; icon?: string | null; unicode_emoji?: string | null }
export interface DOverwrite { id: string; type: 0 | 1 | '0' | '1'; allow: string; deny: string }
export interface DChannel {
  id: string; type: number; guild_id?: string; name?: string | null; position?: number; parent_id?: string | null; topic?: string | null;
  last_message_id?: string | null; permission_overwrites?: DOverwrite[]; nsfw?: boolean; icon?: string | null; recipient_ids?: string[];
  owner_id?: string; thread_metadata?: { archived?: boolean; locked?: boolean }; message_count?: number; flags?: number; user_limit?: number;
}
export interface DEmoji { id: string; name: string; animated?: boolean; available?: boolean }
export interface DGuild {
  id: string; name: string; icon?: string | null; owner_id?: string; channels: DChannel[]; threads: DChannel[]; roles: DRole[]; emojis: DEmoji[];
  member_count?: number; large?: boolean; unavailable?: boolean;
}
export interface DAttachment { id: string; filename: string; size: number; url: string; proxy_url?: string; content_type?: string; width?: number | null; height?: number | null; description?: string; flags?: number; duration_secs?: number }
export interface DEmbedMedia { url?: string; proxy_url?: string; width?: number; height?: number }
export interface DEmbed {
  type?: string; title?: string; description?: string; url?: string; color?: number; timestamp?: string;
  author?: { name?: string; url?: string; icon_url?: string; proxy_icon_url?: string };
  footer?: { text?: string; icon_url?: string; proxy_icon_url?: string };
  image?: DEmbedMedia; thumbnail?: DEmbedMedia; video?: DEmbedMedia;
  provider?: { name?: string; url?: string };
  fields?: { name: string; value: string; inline?: boolean }[];
}
export interface DReactionEmoji { id?: string | null; name?: string | null; animated?: boolean }
export interface DReaction { emoji: DReactionEmoji; count: number; me?: boolean }
export interface DSticker { id: string; name: string; format_type: number }
export interface DMember { nick?: string | null; roles?: string[]; avatar?: string | null }
export interface DMessage {
  id: string; channel_id: string; guild_id?: string; type: number; content: string; timestamp: string; edited_timestamp?: string | null;
  author: DUser; member?: DMember; mentions?: DUser[]; mention_roles?: string[]; mention_everyone?: boolean;
  attachments?: DAttachment[]; embeds?: DEmbed[]; reactions?: DReaction[]; sticker_items?: DSticker[]; flags?: number; pinned?: boolean;
  message_reference?: { message_id?: string; channel_id?: string; guild_id?: string; type?: number };
  referenced_message?: Partial<DMessage> | null;
  thread?: DChannel; webhook_id?: string; call?: { participants?: string[]; ended_timestamp?: string | null };
  /** Local only: optimistic send waiting for the app's MESSAGE_CREATE, or failed. */
  pending?: boolean; failed?: string | null;
}
export interface DReadState { id: string; last_message_id?: string | null; mention_count?: number }
export interface DGuildSettings {
  guild_id?: string | null; muted?: boolean; message_notifications?: number; suppress_everyone?: boolean;
  channel_overrides?: { channel_id: string; muted?: boolean; message_notifications?: number }[];
}
export interface DVoiceState { user_id: string; channel_id: string | null; guild_id?: string; self_mute?: boolean; self_deaf?: boolean; mute?: boolean; deaf?: boolean; self_video?: boolean; self_stream?: boolean }
export interface DFolder { id: number | null; name: string | null; color: number | null; guild_ids: string[] }

export interface DSnapshot {
  ready: boolean;
  user: DUser | null;
  users: DUser[];
  guilds: DGuild[];
  self_members: Record<string, DMember>;
  private_channels: DChannel[];
  read_state: DReadState[];
  user_guild_settings: DGuildSettings[];
  folders: { folders: DFolder[]; positions: string[] } | null;
  voice_states: DVoiceState[];
  presences: { user_id: string; status: string }[];
}

export interface DiscordStatus {
  created: boolean; visible: boolean; loggedIn: boolean; needsLogin: boolean; path: string; unread: boolean; mentions: number;
  voice: DVoiceState | null;
}

export type DAction =
  | { kind: 'navigate'; guildId: string; channelId?: string | null; messageId?: string | null }
  | { kind: 'draft'; guildId: string; channelId: string; text: string }
  | { kind: 'send'; guildId: string; channelId: string; text: string; replyTo?: string | null }
  | { kind: 'edit'; guildId: string; channelId: string; messageId: string; text: string }
  | { kind: 'delete'; guildId: string; channelId: string; messageId: string }
  | { kind: 'react'; guildId: string; channelId: string; messageId: string; emoji: string; name?: string | null }
  | { kind: 'loadOlder'; guildId: string; channelId: string }
  | { kind: 'pins'; guildId: string; channelId: string }
  | { kind: 'search'; guildId: string; channelId: string; query: string }
  | { kind: 'voiceJoin'; guildId: string; channelId: string }
  | { kind: 'voiceMute' } | { kind: 'voiceDeafen' } | { kind: 'voiceLeave' };

// Channel types
export const CH = { TEXT: 0, DM: 1, VOICE: 2, GROUP_DM: 3, CATEGORY: 4, NEWS: 5, NEWS_THREAD: 10, PUBLIC_THREAD: 11, PRIVATE_THREAD: 12, STAGE: 13, DIRECTORY: 14, FORUM: 15, MEDIA: 16 } as const;
export const isTextLike = (t: number) => t === CH.TEXT || t === CH.NEWS || t === CH.FORUM || t === CH.MEDIA || t === CH.DM || t === CH.GROUP_DM || isThread(t);
export const isVoice = (t: number) => t === CH.VOICE || t === CH.STAGE;
export const isThread = (t: number) => t === CH.NEWS_THREAD || t === CH.PUBLIC_THREAD || t === CH.PRIVATE_THREAD;
