// Universal search (Ctrl+Space) source: Discord servers, channels and DMs from the last snapshot.
// Purely local (no network); empty until Discord has been opened and signed in this session.
import { useMemo } from 'react';
import { Hash, MessageCircle, Volume2 } from 'lucide-react';
import { fold } from '@monolith/shared';
import { useFeature } from '@/lib/features';
import { navigate } from '@/store';
import { DiscordIcon } from './icon';
import { useDiscord } from './state';

export interface DiscordSearchItem {
  key: string;
  title: string;
  crumbs: string[];
  icon: React.ComponentType<{ size?: number; strokeWidth?: number }>;
  run: () => void;
}

function go(guild: string, channel?: string) {
  navigate({ name: 'discord' });
  useDiscord.setState({ pane: guild === '@me' ? { kind: 'dms' } : { kind: 'guild', id: guild } });
  void import('./controller').then((m) => m.discordNav(guild, channel ?? null));
}

export function useDiscordSearch(text: string, open: boolean): DiscordSearchItem[] {
  const snap = useDiscord((s) => s.snap);
  const dms = useDiscord((s) => s.dms);
  const channels = useDiscord((s) => s.channels);
  const enabled = useDiscord((s) => s.prefs.enabled);
  const allowed = useFeature('discord');
  const q = fold(text.trim());
  return useMemo(() => {
    if (!open || !enabled || !allowed || !snap?.loggedIn || q.length < 2) return [];
    const out: DiscordSearchItem[] = [];
    const hit = (s: string) => fold(s).includes(q);
    const names = new Map(snap.guilds.map((g) => [g.id, g.name]));
    for (const g of snap.guilds) {
      if (!g.dm && hit(g.name)) out.push({ key: `dc:g:${g.id}`, title: g.name, crumbs: ['Discord server'], icon: DiscordIcon, run: () => go(g.id) });
    }
    for (const [gid, cats] of Object.entries(channels)) {
      for (const c of cats) for (const ch of c.channels) {
        if (ch.kind === 'thread' || !hit(ch.name)) continue;
        const voice = ch.kind === 'voice' || ch.kind === 'stage';
        out.push({ key: `dc:c:${ch.id}`, title: voice ? ch.name : `#${ch.name}`, crumbs: ['Discord', names.get(gid) ?? 'Server'], icon: voice ? Volume2 : Hash, run: () => go(gid, ch.id) });
      }
    }
    for (const d of dms) {
      if (hit(d.name)) out.push({ key: `dc:d:${d.id}`, title: d.name, crumbs: ['Discord', 'Direct message'], icon: MessageCircle, run: () => go('@me', d.id) });
    }
    return out.slice(0, 8);
  }, [open, enabled, allowed, snap, dms, channels, q]);
}
