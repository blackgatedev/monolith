// Gallery + save-as-template open state, and the create/save actions (pure records → store).
import { create } from 'zustand';
import type { ID, PageRecord } from '@monolith/shared';
import { createFromTemplate, keyBetween, saveAsTemplate, type TemplateCategory, type TemplateEntry } from '@monolith/shared';
import { getState, mutateMany, navigate, selectChildren, selectWorkspaceSpaces, selectSpaces } from '@/store';

export interface GalleryOpts { spaceId?: string; parentId?: ID | null; initialCategory?: string }

interface TplState {
  gallery: (GalleryOpts & { at: number }) | null;
  saving: PageRecord | null;
}
export const useTemplatesUi = create<TplState>(() => ({ gallery: null, saving: null }));

/** Open the New gallery. Without spaceId it uses the current space (or the first one). */
export function openTemplateGallery(opts: GalleryOpts = {}) { useTemplatesUi.setState({ gallery: { ...opts, at: Date.now() } }); }
export function closeTemplateGallery() { useTemplatesUi.setState({ gallery: null }); }
/** Open the "Save as template" dialog for a page (page "…" menu). */
export function openSaveAsTemplate(page: PageRecord) { useTemplatesUi.setState({ saving: page }); }
export function closeSaveAsTemplate() { useTemplatesUi.setState({ saving: null }); }

const uid = () => getState().session?.user.id ?? 'local';

async function resolveSpace(spaceId?: string): Promise<string> {
  if (spaceId) return spaceId;
  try {
    const { currentSpaceId } = await import('@/app/actions');
    return await currentSpaceId();
  } catch {
    const first = selectSpaces(getState())[0];
    if (!first) throw new Error('No space to create in');
    return first.id;
  }
}

/** Persist a template instance and open it with the title focused + selected. */
export async function createFromEntry(entry: TemplateEntry, opts: GalleryOpts & { withSamples: boolean; open?: boolean }): Promise<PageRecord> {
  const spaceId = await resolveSpace(opts.spaceId);
  const parentId = opts.parentId ?? null;
  const siblings = selectChildren(getState(), spaceId, parentId).filter((p) => !p.isTemplate);
  const out = createFromTemplate(entry, getState().records.values(), {
    spaceId, userId: uid(), parentId, sortKey: keyBetween(siblings[siblings.length - 1]?.sortKey ?? null, null), withSamples: opts.withSamples,
  });
  const all = [out.root, ...out.children];
  for (let i = 0; i < all.length; i += 300) await mutateMany(all.slice(i, i + 300).map((r) => ({ type: 'page', id: r.id, spaceId: r.spaceId, patch: r })));
  void import('@/app/treeState').then((m) => { m.setExpanded(`space:${spaceId}`, true); if (parentId) m.setExpanded(parentId, true); }).catch(() => {});
  if (opts.open !== false) {
    navigate({ name: 'page', id: out.root.id });
    focusTitleSoon();
  }
  return out.root;
}

/** PageView only auto-focuses untitled pages; templates have titles, so focus + select it ourselves. */
function focusTitleSoon() {
  const start = performance.now();
  const tick = () => {
    const el = document.querySelector<HTMLTextAreaElement>('.page-title');
    if (el && !el.readOnly) { el.focus({ preventScroll: true }); el.select(); return; }
    if (performance.now() - start < 1500) requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}

/** Copy a page into a template. Personal → the page's personal space (or the first personal space); workspace → the page's space. */
export async function savePageAsTemplate(page: PageRecord, o: { name: string; description: string; category: TemplateCategory; scope: 'personal' | 'workspace' }): Promise<PageRecord> {
  const s = getState();
  const home = s.records.get(page.spaceId);
  const homeWs = home && home.type === 'space' ? home.workspaceId ?? null : null;
  let target = page.spaceId;
  if (o.scope === 'personal' && homeWs) {
    const personal = selectWorkspaceSpaces(s, null)[0];
    if (personal) target = personal.id;
    else {
      const { createSpace } = await import('@/app/actions');
      target = (await createSpace({ name: 'Personal', storage: 'local', icon: { type: 'lucide', name: 'House' } })).id;
    }
  }
  const top = selectChildren(getState(), target, null);
  const out = saveAsTemplate(page, getState().records.values(), {
    userId: uid(), spaceId: target, name: o.name.trim() || page.title || 'Untitled template', description: o.description.trim(), category: o.category,
    sortKey: keyBetween(top[top.length - 1]?.sortKey ?? null, null),
  });
  const all = [out.root, ...out.children];
  for (let i = 0; i < all.length; i += 300) await mutateMany(all.slice(i, i + 300).map((r) => ({ type: 'page', id: r.id, spaceId: r.spaceId, patch: r })));
  return out.root;
}
