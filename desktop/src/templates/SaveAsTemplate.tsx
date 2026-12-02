// "Save as template" dialog (page ••• menu). Mounted inside <TemplateGallery/>.
import { useEffect, useState } from 'react';
import { icons, User, Building2, LayoutTemplate } from 'lucide-react';
import type { TemplateCategory } from '@monolith/shared';
import { TEMPLATE_CATEGORIES } from '@monolith/shared';
import { useStore } from '@/store';
import { Modal } from '@/ui/Modal';
import { Button } from '@/ui/Button';
import { toast } from '@/ui/Toast';
import { closeSaveAsTemplate, openTemplateGallery, savePageAsTemplate, useTemplatesUi } from './store';
import './templates.css';

const lucideOf = (name: string) => (icons as Record<string, React.ComponentType<{ size?: number; strokeWidth?: number }>>)[name] ?? LayoutTemplate;

export function SaveAsTemplateDialog() {
  const page = useTemplatesUi((s) => s.saving);
  const space = useStore((s) => (page ? s.records.get(page.spaceId) : undefined));
  const inWorkspace = !!(space && space.type === 'space' && space.workspaceId);
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [category, setCategory] = useState<TemplateCategory>('projects');
  const [scope, setScope] = useState<'personal' | 'workspace'>('personal');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!page) return;
    setName(page.title || ''); setDescription(''); setCategory('projects'); setScope(inWorkspace ? 'workspace' : 'personal'); setBusy(false);
  }, [page?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const save = async () => {
    if (!page || busy) return;
    setBusy(true);
    try {
      await savePageAsTemplate(page, { name, description, category, scope });
      closeSaveAsTemplate();
      toast.success(`Saved “${name.trim() || page.title || 'Untitled'}” as a template`, { action: { label: 'View', onClick: () => openTemplateGallery({ initialCategory: scope === 'workspace' ? 'workspace' : 'your' }) } });
    } catch (e) {
      console.error(e);
      toast.error('Could not save the template');
      setBusy(false);
    }
  };

  return (
    <Modal open={!!page} onClose={closeSaveAsTemplate} width={460} title="Save as template" description="A copy of this page, with its sub-pages and rows, becomes a starting point in the New gallery. The original stays as it is.">
      <form className="st-form" onSubmit={(e) => { e.preventDefault(); void save(); }}>
        <div>
          <label className="mono-label" htmlFor="st-name">Name</label>
          <input id="st-name" className="mono-input" autoFocus value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Sprint kickoff" />
        </div>
        <div>
          <label className="mono-label" htmlFor="st-desc">Description</label>
          <input id="st-desc" className="mono-input" value={description} onChange={(e) => setDescription(e.target.value)} placeholder="One line, shown on the card" maxLength={90} />
        </div>
        <div>
          <span className="mono-label">Category</span>
          <div className="st-cats" role="radiogroup" aria-label="Category">
            {TEMPLATE_CATEGORIES.map((c) => { const I = lucideOf(c.icon); return (
              <button type="button" role="radio" aria-checked={category === c.id} key={c.id} className={`st-chip ${category === c.id ? 'on' : ''}`} onClick={() => setCategory(c.id)}><I size={13} strokeWidth={1.7} />{c.name}</button>
            ); })}
          </div>
        </div>
        {inWorkspace && (
          <div>
            <span className="mono-label">Who can use it</span>
            <div className="st-scope" role="radiogroup" aria-label="Scope">
              <button type="button" role="radio" aria-checked={scope === 'personal'} className={scope === 'personal' ? 'on' : ''} onClick={() => setScope('personal')}><strong><User size={13} />Just me</strong><span>Your templates</span></button>
              <button type="button" role="radio" aria-checked={scope === 'workspace'} className={scope === 'workspace' ? 'on' : ''} onClick={() => setScope('workspace')}><strong><Building2 size={13} />Workspace</strong><span>Everyone in this space</span></button>
            </div>
          </div>
        )}
        <div className="mono-modal-actions">
          <Button type="button" variant="ghost" onClick={closeSaveAsTemplate}>Cancel</Button>
          <Button type="submit" variant="primary" loading={busy}>Save template</Button>
        </div>
      </form>
    </Modal>
  );
}
