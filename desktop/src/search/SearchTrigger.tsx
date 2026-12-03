// Sidebar "Search  Ctrl Space" row. Drop-in for the shell's NavItem (same .sb-item look).
import { Search } from 'lucide-react';
import { Kbd } from '@/ui/Button';
import { openSearch } from './state';

export function SearchTrigger({ label = 'Search', className }: { label?: string; className?: string }) {
  return (
    <button className={`sb-item us-trigger ${className ?? ''}`} onClick={() => openSearch()} aria-keyshortcuts="Control+K">
      <Search size={17} strokeWidth={1.6} />
      <span className="sb-item-label">{label}</span>
      <Kbd>Ctrl Space</Kbd>
    </button>
  );
}
