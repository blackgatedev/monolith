import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, rename, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { FastifyInstance } from 'fastify';
import type { AssetRecord } from '@monolith/shared';
import { newId } from './ids.ts';
import { atLeast, explicitRole, reviewsRequestOf, roleOf, sharesSpace, userScopeOf, workspaceRoleOf, workspaceScopeOf, wsAtLeast } from './access.ts';
import { all, get } from './db.ts';
import { authenticate, uid } from './auth.ts';
import { config } from './config.ts';
import { bad, forbidden, HttpError, notFound } from './http.ts';
import { getRecord, serverCreate, serverWrite } from './records.ts';

const ID_RE = /^[A-Za-z0-9_\-:.]{1,128}$/;
const HASH_RE = /^[a-f0-9]{64}$/;

export const assetPath = (sha: string) => path.join(config.assetsDir, sha.slice(0, 2), sha);

function canWrite(userId: string, spaceId: string) {
  const owner = userScopeOf(spaceId);
  if (owner !== null) return owner === userId;
  // Workspace icon/banner images live in the workspace scope; only admins edit the workspace record.
  const ws = workspaceScopeOf(spaceId);
  if (ws !== null) return wsAtLeast(workspaceRoleOf(userId, ws), 'admin');
  return atLeast(roleOf(userId, spaceId), 'editor');
}

function canReadScope(userId: string, spaceId: string) {
  const owner = userScopeOf(spaceId);
  // Avatars / profile assets: readable by anyone sharing a space with the owner.
  if (owner !== null) return owner === userId || sharesSpace(userId, owner);
  const ws = workspaceScopeOf(spaceId);
  if (ws !== null) return workspaceRoleOf(userId, ws) !== null;
  return roleOf(userId, spaceId) !== null;
}

/**
 * Space / workspace icons and banners are shown wherever the space or workspace is listed: to every member of
 * the workspace (sidebar, Browse spaces, switcher), not only to members of the space whose scope holds the image.
 * Visibility mirrors GET /workspaces/:id/spaces (private spaces only to admins and explicit members).
 */
function canReadAsPresentation(userId: string, assetId: string): boolean {
  const rows = all<{ id: string; type: string; space_id: string }>(
    `SELECT id, type, space_id FROM records
      WHERE type IN ('space', 'workspace') AND deleted = 0
        AND (json_extract(data, '$.icon.assetId') = ?1 OR json_extract(data, '$.banner.assetId') = ?1)`,
    assetId,
  );
  for (const r of rows) {
    if (r.type === 'workspace') { if (workspaceRoleOf(userId, r.id) !== null) return true; continue; }
    if (roleOf(userId, r.id) !== null) return true;
    const s = get<{ w: string | null; visibility: string }>(`SELECT workspace_id AS w, visibility FROM spaces WHERE id = ? AND deleted = 0`, r.id);
    if (!s?.w) continue;
    const wr = workspaceRoleOf(userId, s.w);
    if (wr && (wsAtLeast(wr, 'admin') || s.visibility !== 'private' || explicitRole(userId, r.id) !== null)) return true;
  }
  return false;
}

/** A user's current profile picture is also visible to admins reviewing that user's pending join request. */
function canReadAsRequesterAvatar(userId: string, rec: { id: string; spaceId: string }): boolean {
  const owner = userScopeOf(rec.spaceId);
  if (owner === null) return false;
  if (!get(`SELECT 1 FROM users WHERE id = ? AND avatar_asset_id = ?`, owner, rec.id)) return false;
  return reviewsRequestOf(userId, owner);
}

function canRead(userId: string, rec: { id: string; spaceId: string }) {
  return canReadScope(userId, rec.spaceId) || canReadAsPresentation(userId, rec.id) || canReadAsRequesterAvatar(userId, rec);
}

function decodeHeader(v: string | string[] | undefined): string | undefined {
  const s = Array.isArray(v) ? v[0] : v;
  if (s === undefined) return undefined;
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}

export interface StoreAssetInput {
  id: string;
  /** Required for a new asset; must match an existing record's space. */
  spaceId?: string;
  name?: string;
  mime?: string;
  body: Readable | Uint8Array;
  declaredSize?: number;
}

/** The single upload path (REST PUT and MCP): permission check, hash, store, upsert record, broadcast. */
export async function storeAsset(me: string, input: StoreAssetInput): Promise<AssetRecord> {
  const { id } = input;
  if (!ID_RE.test(id)) throw bad('invalid_id');
  const existing = getRecord(id);
  if (existing && existing.type !== 'asset') throw forbidden();
  const spaceId = existing?.spaceId ?? input.spaceId;
  if (!spaceId) throw bad('missing_space');
  if (existing && input.spaceId && input.spaceId !== existing.spaceId) throw forbidden();
  if (!canWrite(me, spaceId)) throw forbidden();
  if (input.declaredSize !== undefined && Number.isFinite(input.declaredSize) && input.declaredSize > config.maxUploadBytes) {
    throw new HttpError(413, 'too_large');
  }
  const mime = (input.mime ?? 'application/octet-stream').split(';')[0]!.trim() || 'application/octet-stream';
  const name = input.name ?? (existing as AssetRecord | null)?.name ?? 'file';

  // Stream to a temp file while hashing; enforce the size limit ourselves.
  const tmp = path.join(config.tmpDir, `${newId()}.part`);
  const hash = createHash('sha256');
  let size = 0;
  const meter = new Transform({
    transform(chunk: Buffer, _enc, cb) {
      size += chunk.length;
      if (size > config.maxUploadBytes) return cb(new HttpError(413, 'too_large'));
      hash.update(chunk);
      cb(null, chunk);
    },
  });
  const source = input.body instanceof Uint8Array ? Readable.from([Buffer.from(input.body)]) : input.body;
  try {
    await pipeline(source, meter, createWriteStream(tmp));
  } catch (e) {
    await rm(tmp, { force: true });
    throw e instanceof HttpError ? e : bad('upload_failed');
  }
  if (size === 0) {
    await rm(tmp, { force: true });
    throw bad('empty_body');
  }
  const sha = hash.digest('hex');
  const dest = assetPath(sha);
  const already = await stat(dest).then(() => true, () => false);
  if (already) await rm(tmp, { force: true });
  else {
    await mkdir(path.dirname(dest), { recursive: true });
    await rename(tmp, dest);
  }

  const fields = { name: name.slice(0, 255), mime, size, sha256: sha };
  return (existing
    ? serverWrite(id, fields)
    : serverCreate({
        id, type: 'asset', spaceId, createdAt: Date.now(), updatedAt: Date.now(), createdBy: me, updatedBy: me,
        deleted: false, seq: 0, ...fields,
      } satisfies AssetRecord)) as AssetRecord;
}

export async function assetRoutes(app: FastifyInstance) {
  // Raw-body route: replace all parsers so the request stream reaches the handler untouched.
  app.register(async (r) => {
    r.removeAllContentTypeParsers();
    r.addContentTypeParser('*', (_req, _payload, done) => done(null));

    r.put<{ Params: { id: string } }>('/assets/:id', { bodyLimit: config.maxUploadBytes }, async (req) => {
      await authenticate(req);
      return storeAsset(uid(req), {
        id: req.params.id,
        spaceId: req.headers['x-space-id'] as string | undefined,
        name: decodeHeader(req.headers['x-asset-name']),
        mime: req.headers['content-type'],
        body: req.raw,
        declaredSize: req.headers['content-length'] ? Number(req.headers['content-length']) : undefined,
      });
    });
  });

  app.get<{ Params: { id: string } }>('/assets/:id', async (req, reply) => {
    await authenticate(req, { allowQuery: true });
    const rec = getRecord(req.params.id);
    if (!rec || rec.type !== 'asset' || rec.deleted || !HASH_RE.test(rec.sha256 ?? '')) throw notFound();
    if (!canRead(uid(req), rec)) throw notFound();
    const file = assetPath(rec.sha256);
    const st = await stat(file).catch(() => null);
    if (!st) throw notFound('bytes_missing');
    const etag = `"${rec.sha256}"`;
    reply
      .header('ETag', etag)
      .header('Cache-Control', 'private, max-age=31536000, immutable')
      .header('X-Content-Type-Options', 'nosniff')
      // Mime is client-supplied: an uploaded text/html or SVG opened via ?token= must not run script on this origin.
      .header('Content-Security-Policy', "sandbox; default-src 'none'; img-src 'self' data:; media-src 'self'; style-src 'unsafe-inline'")
      .header('Content-Disposition', `inline; filename*=UTF-8''${encodeURIComponent(rec.name || 'file')}`);
    if (req.headers['if-none-match'] === etag) return reply.code(304).send();
    return reply.type(rec.mime || 'application/octet-stream').header('Content-Length', st.size).send(createReadStream(file));
  });
}
