// Shows a designed "turned off by your workspace admin" state in place of a gated integration view.
import { Lock } from 'lucide-react';
import type { WorkspaceFeature } from '@monolith/shared';
import { FEATURE_DISABLED_HINT, useFeature } from '@/lib/features';
import { navigate, useActiveWorkspace } from '@/store';
import { Button } from '@/ui/Button';

export function FeatureGate({ feature, title, children }: { feature: WorkspaceFeature; title: string; children: React.ReactNode }) {
  const on = useFeature(feature);
  const ws = useActiveWorkspace();
  if (on) return <>{children}</>;
  return (
    <div className="feature-off-panel">
      <span className="feature-off-mark"><Lock size={18} strokeWidth={1.6} /></span>
      <div className="feature-off-title">{title} is turned off{ws ? ` in ${ws.name}` : ''}</div>
      <div className="feature-off-body">{FEATURE_DISABLED_HINT}. Switch to another workspace, or ask an owner or admin to turn it back on.</div>
      {ws && <Button size="sm" variant="secondary" onClick={() => navigate({ name: 'workspace', id: ws.id, tab: 'features' })}>See workspace features</Button>}
    </div>
  );
}
