// Handoff: the Continue card (bottom-center glass card) and the titlebar devices menu.
import { useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { Laptop, Monitor, Smartphone, Tablet, Globe, X, ArrowRight } from 'lucide-react';
import type { DeviceActivity, DeviceInfo } from '@monolith/shared';
import { useSession, useStore } from '@/store';
import { continueFrom, dismissOffer, useDeviceActivities, useDevices } from '@/store/devices';
import { IconView } from '@/ui/IconView';
import { Popover } from '@/ui/Popover';
import { Tooltip } from '@/ui/Tooltip';
import { relTime } from './format';

const EASE = [0.22, 1, 0.36, 1] as const;

export function DeviceGlyph({ platform, name, size = 15 }: { platform: DeviceInfo['platform']; name?: string; size?: number }) {
  const n = (name ?? '').toLowerCase();
  // A server older than the iOS app files an iPhone under 'web': the name still tells.
  const I = /ipad|tablet/.test(n) ? Tablet : /phone|iphone|pixel/.test(n) || platform === 'ios' ? Smartphone : platform === 'web' ? Globe : /laptop|book|air|surface/.test(n) || platform === 'macos' ? Laptop : Monitor;
  return <I size={size} strokeWidth={1.6} />;
}

function label(a: DeviceActivity) {
  if (!a.route) return 'In the background';
  if (a.route.name === 'page') return a.pageTitle || 'Untitled';
  if (a.route.name === 'home') return 'Home';
  if (a.route.name === 'inbox') return 'Inbox';
  if (a.route.name === 'space') return 'A space overview';
  return 'Workspace settings';
}

export function ContinueCard() {
  const offer = useDevices((s) => s.offer);
  useEffect(() => {
    if (!offer) return;
    const t = setTimeout(dismissOffer, 12_000);
    return () => clearTimeout(t);
  }, [offer]);
  return (
    <AnimatePresence>
      {offer && (
        <motion.div
          key={`${offer.deviceId}:${offer.at}`} className="continue-card" role="dialog" aria-label="Continue from another device"
          initial={{ opacity: 0, y: 24, scale: 0.96, x: '-50%', filter: 'blur(6px)' }} animate={{ opacity: 1, y: 0, scale: 1, x: '-50%', filter: 'blur(0px)' }}
          exit={{ opacity: 0, y: 16, scale: 0.98, x: '-50%', transition: { duration: 0.18 } }} transition={{ duration: 0.42, ease: EASE }}
        >
          <span className="continue-device"><DeviceGlyph platform={offer.platform} name={offer.deviceName} size={18} /></span>
          <div className="continue-text">
            <div className="continue-line">
              Continue <span className="continue-page"><IconView icon={offer.pageIcon} size={14} fallback={null} />{offer.pageTitle || 'Untitled'}</span>
            </div>
            <div className="continue-sub">from {offer.deviceName} · {relTime(offer.at).toLowerCase()}{offer.editing ? ' · was editing' : ''}</div>
          </div>
          <button className="continue-open" onClick={() => continueFrom(offer)} autoFocus>Open <ArrowRight size={14} /></button>
          <button className="continue-x" aria-label="Dismiss" onClick={dismissOffer}><X size={14} /></button>
          <motion.span className="continue-timer" initial={{ scaleX: 1 }} animate={{ scaleX: 0 }} transition={{ duration: 12, ease: 'linear' }} />
        </motion.div>
      )}
    </AnimatePresence>
  );
}

/** Titlebar button listing what's open on my other devices. Hidden for local profiles / single device. */
export function DevicesButton() {
  const cloud = useSession()?.mode === 'cloud';
  const acts = useDeviceActivities();
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const btn = useRef<HTMLButtonElement>(null);
  const recent = acts.filter((a) => Date.now() - a.at < 24 * 3600_000);
  const has = useStore((s) => s.session?.mode === 'cloud') && recent.length > 0;
  if (!cloud || !has) return null;
  const top = recent[0]!;
  return (
    <>
      <Tooltip content="Your other devices">
        <button ref={btn} className="mono-iconbtn tb-devices" aria-label="Your other devices" onClick={() => setAnchor(anchor ? null : btn.current)}>
          <DeviceGlyph platform={top.platform} name={top.deviceName} />
          {top.focused && Date.now() - top.at < 60_000 && <span className="tb-devices-dot" />}
        </button>
      </Tooltip>
      <Popover open={!!anchor} anchor={anchor} onClose={() => setAnchor(null)} placement="bottom-end" width={320}>
        <div className="devices-menu">
          <div className="devices-menu-head">On your other devices</div>
          {recent.map((a) => (
            <button key={a.deviceId} className="devices-menu-row" disabled={a.route?.name !== 'page'} onClick={() => { setAnchor(null); continueFrom(a); }}>
              <span className="devices-menu-glyph"><DeviceGlyph platform={a.platform} name={a.deviceName} /></span>
              <span className="devices-menu-text">
                <span className="devices-menu-name">{a.deviceName}{a.focused && Date.now() - a.at < 60_000 && <span className="online-dot" />}</span>
                <span className="devices-menu-page"><IconView icon={a.pageIcon} size={13} fallback={null} />{label(a)}</span>
              </span>
              <span className="devices-menu-time">{relTime(a.at)}</span>
            </button>
          ))}
        </div>
      </Popover>
    </>
  );
}
