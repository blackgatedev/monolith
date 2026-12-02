// Toggle node view: plain DOM (no React) so documents with many toggles stay cheap.
import type { NodeViewRenderer } from '@tiptap/core';

const CHEVRON = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="m9 18 6-6-6-6"/></svg>';

export function createToggleView(): NodeViewRenderer {
  return ({ node, editor, getPos, HTMLAttributes }) => {
    let current = node;
    const dom = document.createElement('div');
    dom.className = 'mn-toggle';
    dom.setAttribute('data-type', 'toggle');
    if (HTMLAttributes['data-block-color']) dom.setAttribute('data-block-color', HTMLAttributes['data-block-color']);
    dom.dataset.open = String(node.attrs.open);

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'mn-toggle-btn';
    btn.contentEditable = 'false';
    btn.tabIndex = -1;
    btn.setAttribute('aria-label', 'Toggle');
    btn.innerHTML = CHEVRON;

    const content = document.createElement('div');
    content.className = 'mn-toggle-content';
    dom.append(btn, content);

    const animateBody = () => {
      const body = content.querySelector(':scope > .mn-toggle-body') as HTMLElement | null;
      if (!body || document.documentElement.dataset.reduceMotion === 'true') return;
      body.animate(
        [{ opacity: 0, transform: 'translateY(-4px)' }, { opacity: 1, transform: 'translateY(0)' }],
        { duration: 200, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' },
      );
    };

    btn.addEventListener('mousedown', (e) => e.preventDefault());
    btn.addEventListener('click', (e) => {
      e.preventDefault();
      const open = !(dom.dataset.open === 'true');
      if (!editor.isEditable) {
        // viewers: toggle locally only, never write
        dom.dataset.open = String(open);
        if (open) animateBody();
        return;
      }
      const pos = typeof getPos === 'function' ? getPos() : undefined;
      if (pos === undefined) return;
      editor.view.dispatch(editor.view.state.tr.setNodeMarkup(pos, undefined, { ...current.attrs, open }).setMeta('addToHistory', false));
    });

    return {
      dom,
      contentDOM: content,
      update(next) {
        if (next.type !== current.type) return false;
        const wasOpen = current.attrs.open;
        current = next;
        dom.dataset.open = String(next.attrs.open);
        if (next.attrs.blockColor) dom.setAttribute('data-block-color', next.attrs.blockColor);
        else dom.removeAttribute('data-block-color');
        if (!wasOpen && next.attrs.open) animateBody();
        return true;
      },
      ignoreMutation(m) { return m.type === 'attributes' && m.target === dom; },
      stopEvent(e) { return btn.contains(e.target as globalThis.Node); },
    };
  };
}
