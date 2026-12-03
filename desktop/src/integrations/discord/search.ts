// Universal search (Ctrl+Space) source: Discord servers, channels and DMs from the client's in-memory state
// (the index is rebuilt by the lazy client). Purely local, no network; empty until Discord has loaded.
import { useMemo } from 'react';
import { Hash, MessageCircle, Volume2 } from 'lucide-react';
import { fold } from '@monolith/shared';
import { useFeature } from '@/lib/features';
import { navigate } from '@/store';
import { DiscordIcon } from './icon';
import { useDiscord, type DiscordIndexItem } from './state';

export interface DiscordSearchItem {
  key: string;
  title: string;
  crumbs: string[];
  icon: React.ComponentType<{ size?: number; strokeWidth?: number }>;
  run: () => void;
}

function go(it: DiscordIndexItem) {
  navigate({ name: 'discord' });
  void import('./client/store').then((m) => {
    if (it.kind === 'guild') m.openGuild(it.id);
    else m.openChannel(it.guildId, it.id);
  });
}

const ICON = { guild: DiscordIcon, channel: Hash, voice: Volume2, dm: MessageCircle } as const;

export function useDiscordSearch(text: string, open: boolean): DiscordSearchItem[] {
  const index = useDiscord((s) => s.index);
  const enabled = useDiscord((s) => s.prefs.enabled);
  const allowed = useFeature('discord');
  const q = fold(text.trim());
  return useMemo(() => {
    if (!open || !enabled || !allowed || q.length < 2) return [];
    const out: DiscordSearchItem[] = [];
    for (const it of index) {
      if (!fold(it.title).includes(q)) continue;
      out.push({ key: `dc:${it.kind}:${it.id}`, title: it.title, crumbs: it.crumbs, icon: ICON[it.kind], run: () => go(it) });
      if (out.length >= 8) break;
    }
    return out;
  }, [open, enabled, allowed, index, q]);
}
