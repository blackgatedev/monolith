// Loads other agents' modules lazily and safely. `import.meta.glob` resolves to {} when a module
// doesn't exist yet, so the shell builds and runs before (and after) they land.
import { Component, lazy, Suspense, type ComponentType, type ReactNode } from 'react';
import type { PageRecord, AnyRecord } from '@monolith/shared';

type Loader = () => Promise<unknown>;
function once<T>(g: Record<string, Loader>): () => Promise<T | null> {
  const l = Object.values(g)[0];
  let p: Promise<T | null> | null = null;
  return () => (p ??= l ? (l() as Promise<T>).catch((e) => { console.error('[monolith] module failed to load', e); return null; }) : Promise.resolve(null));
}

export const hasModule = {
  intro: Object.keys(import.meta.glob('/src/intro/index.{ts,tsx}')).length > 0,
  editor: Object.keys(import.meta.glob('/src/editor/index.{ts,tsx}')).length > 0,
  database: Object.keys(import.meta.glob('/src/database/index.{ts,tsx}')).length > 0,
};

export interface IntroModule { Intro?: ComponentType<{ onDone: () => void }>; AuthScreen?: ComponentType<{ onDone: () => void }> }
export interface EditorModule {
  PageEditor?: ComponentType<{ page: PageRecord; readOnly?: boolean }>;
  editorToMarkdown?: (json: unknown) => string;
  markdownToEditor?: (md: string) => unknown;
}
export type TemplateId = 'blank' | 'todo' | 'bugs' | 'board' | 'calendar' | 'journal';
export interface DatabaseModule {
  DatabaseView?: ComponentType<{ page: PageRecord; inline?: boolean }>;
  RowProperties?: ComponentType<{ page: PageRecord }>;
  createDatabaseFromTemplate?: (spaceId: string, template: TemplateId, parentId?: string | null) => Promise<PageRecord>;
  getTodayTasks?: (records: Iterable<AnyRecord> | Map<string, AnyRecord> | AnyRecord[]) => unknown[];
  getUpcoming?: (records: Iterable<AnyRecord> | Map<string, AnyRecord> | AnyRecord[], days: number) => unknown[];
}
export interface GoogleModule { GoogleCalendarPanel?: ComponentType; startGoogleSync?: () => void | Promise<void> }
export interface ArtModule { MonolithMark?: ComponentType<{ size?: number; glow?: boolean; animated?: boolean; className?: string }>; Wordmark?: ComponentType<{ size?: number; className?: string }> }

export const loadIntro = once<IntroModule>(import.meta.glob('/src/intro/index.{ts,tsx}'));
export const loadEditor = once<EditorModule>(import.meta.glob('/src/editor/index.{ts,tsx}'));
export const loadDatabase = once<DatabaseModule>(import.meta.glob('/src/database/index.{ts,tsx}'));
export const loadGoogle = once<GoogleModule>(import.meta.glob('/src/integrations/google/index.{ts,tsx}'));
const loadMark = once<ArtModule>(import.meta.glob('/src/art/MonolithMark.tsx'));
const loadWordmark = once<ArtModule>(import.meta.glob('/src/art/Wordmark.tsx'));
export const loadMarkdown = once<{ editorToMarkdown?: (j: unknown) => string; markdownToEditor?: (md: string) => unknown }>(
  import.meta.glob('../../../packages/shared/src/markdown.ts'),
);

/** React.lazy over an optional module export, falling back to a local component. */
export function lazyExport<P extends object>(load: () => Promise<unknown>, pick: (m: any) => ComponentType<P> | undefined, Fallback: ComponentType<P>) {
  return lazy(async (): Promise<{ default: ComponentType<P> }> => {
    const m = await load();
    return { default: (m ? pick(m) : undefined) ?? Fallback };
  });
}

/** Error boundary so a crash inside another agent's component never takes the shell down. */
export class Safe extends Component<{ fallback?: ReactNode; children: ReactNode; resetKey?: unknown }, { error: Error | null; key: unknown }> {
  state: { error: Error | null; key: unknown } = { error: null, key: this.props.resetKey };
  static getDerivedStateFromError(error: Error) { return { error }; }
  static getDerivedStateFromProps(p: { resetKey?: unknown }, s: { error: Error | null; key: unknown }) {
    return p.resetKey !== s.key ? { error: null, key: p.resetKey } : null;
  }
  componentDidCatch(e: Error) { console.error('[monolith] component crashed', e); }
  render() {
    if (this.state.error) return this.props.fallback ?? <div className="safe-fallback">Something went wrong rendering this part. <small>{this.state.error.message}</small></div>;
    return this.props.children;
  }
}

export function Lazy({ children, fallback = null }: { children: ReactNode; fallback?: ReactNode }) {
  return <Safe fallback={fallback}><Suspense fallback={fallback}>{children}</Suspense></Safe>;
}

// ── Brand ───────────────────────────────────────────────────────────────────
function FallbackMark({ size = 20, className }: { size?: number; className?: string }) {
  return (
    <svg className={className} width={size} height={size} viewBox="-1 -1 2 2" aria-hidden>
      <path d="M0 -1 C 0.06 -0.2, 0.2 -0.06, 1 0 C 0.2 0.06, 0.06 0.2, 0 1 C -0.06 0.2, -0.2 0.06, -1 0 C -0.2 -0.06, -0.06 -0.2, 0 -1 Z" fill="currentColor" />
    </svg>
  );
}
function FallbackWordmark({ size = 20, className }: { size?: number; className?: string }) {
  return <span className={className} style={{ fontSize: size, fontWeight: 700, fontStyle: 'italic', letterSpacing: '-0.04em' }}>monolith</span>;
}
const LazyMark = lazyExport(loadMark, (m: ArtModule) => m.MonolithMark, FallbackMark);
const LazyWordmark = lazyExport(loadWordmark, (m: ArtModule) => m.Wordmark, FallbackWordmark);

export function Mark(p: { size?: number; glow?: boolean; animated?: boolean; className?: string }) {
  return <Lazy fallback={<FallbackMark {...p} />}><LazyMark {...p} /></Lazy>;
}
export function WordmarkText(p: { size?: number; className?: string }) {
  return <Lazy fallback={<FallbackWordmark {...p} />}><LazyWordmark {...p} /></Lazy>;
}
