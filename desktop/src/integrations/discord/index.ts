// Discord integration. Eager-safe exports only; the views load lazily:
// './DiscordView' (route), './DiscordSidebar' (sidebar mode), './DiscordHost' (task dialog), './Panel' (settings).
export { DiscordIcon } from './icon';
export { useDiscord, loadDiscordPrefs, openDiscord, leaveDiscord, selectBadge } from './state';
export { useDiscordSearch } from './search';
