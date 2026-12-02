// AI tool integrations: endpoints (cloud PAT + local MCP) and auto-install into detected AI clients.
import type { AiAgentKind, AiEndpointConfig, AiToolStatus } from '@monolith/shared';
import { bridge } from '@/lib/bridge';
import { getState } from '@/store';
import { toast } from '@/ui/Toast';

const PAT_SECRET = 'aiToolsPat';

/** Endpoints to write into AI tool configs. Creates/reuses a PAT for cloud, enables the local endpoint. */
export async function aiEndpoints(opts: { enableLocal?: boolean } = { enableLocal: true }): Promise<AiEndpointConfig[]> {
  const out: AiEndpointConfig[] = [];
  const s = getState().session;
  if (s?.mode === 'cloud' && s.serverUrl) {
    try {
      let token = await bridge.secrets.get(PAT_SECRET);
      const server = await bridge.kv.get<string>('aiTools.patServer');
      if (!token || server !== s.serverUrl) {
        const { apiJson, deviceDescriptor } = await import('@/lib/api');
        const dev = await deviceDescriptor();
        const r = await apiJson<{ id: string; token: string }>('/me/tokens', { method: 'POST', body: JSON.stringify({ name: `AI tools · ${dev.name}` }) });
        token = r.token;
        await bridge.secrets.set(PAT_SECRET, token);
        await bridge.kv.set('aiTools.patServer', s.serverUrl);
        await bridge.kv.set('aiTools.patId', r.id);
      }
      out.push({ name: 'monolith', url: `${s.serverUrl}/mcp`, token });
    } catch { /* offline: install local only */ }
  }
  let st = await bridge.mcp.status();
  if (!st.enabled && opts.enableLocal) st = await bridge.mcp.setEnabled(true);
  if (st.enabled && st.url && st.token) out.push({ name: 'monolith-local', url: st.url, token: st.token });
  return out;
}

export async function installTools(tools: AiAgentKind[]): Promise<AiToolStatus[]> {
  const endpoints = await aiEndpoints();
  if (!endpoints.length) throw new Error('No MCP endpoint is available');
  return bridge.aiTools.install({ tools, endpoints });
}

export const autoInstallEnabled = async () => (await bridge.kv.get<boolean>('aiTools.autoInstall')) !== false;
export const setAutoInstall = (v: boolean) => bridge.kv.set('aiTools.autoInstall', v);

function listNames(labels: string[]) {
  if (labels.length <= 1) return labels[0] ?? '';
  return `${labels.slice(0, -1).join(', ')} and ${labels[labels.length - 1]}`;
}

let running = false;
/** After login / endpoint change: install Monolith into every detected AI tool (desktop only). */
export async function runAutoInstall() {
  if (bridge.kind !== 'tauri' || running) return;
  running = true;
  try {
    if (!(await autoInstallEnabled())) return;
    const detected = (await bridge.aiTools.detect()).filter((t) => t.detected);
    if (!detected.length) return;
    const endpoints = await aiEndpoints();
    if (!endpoints.length) return;
    const sig = endpoints.map((e) => `${e.name}|${e.url}|${e.token.slice(-6)}`).join(',');
    const lastSig = await bridge.kv.get<string>('aiTools.lastSig');
    const targets = detected.filter((t) => !t.installed || sig !== lastSig);
    if (!targets.length) return;
    const res = await bridge.aiTools.install({ tools: targets.map((t) => t.tool), endpoints });
    await bridge.kv.set('aiTools.lastSig', sig);
    const ok = res.filter((r) => r.installed && targets.some((t) => t.tool === r.tool));
    const fresh = ok.filter((r) => !detected.find((d) => d.tool === r.tool)?.installed);
    if (fresh.length) {
      toast.success(`Monolith is now available in ${listNames(fresh.map((r) => r.label))}`, {
        duration: 7000,
        action: { label: 'Undo', onClick: () => { void bridge.aiTools.uninstall(fresh.map((r) => r.tool)).then(() => setAutoInstall(false)); } },
      });
    }
  } catch (e) { console.warn('[monolith] AI tool auto-install failed', e); } finally { running = false; }
}
