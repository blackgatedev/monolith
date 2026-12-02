import type { FastifyReply } from 'fastify';
import type { ZodType } from 'zod';

/** Error with an HTTP status and a machine-readable code, serialized as `{ error }`. */
export class HttpError extends Error {
  constructor(public status: number, public code: string, public detail?: unknown) {
    super(code);
  }
}

export const bad = (code = 'invalid', detail?: unknown) => new HttpError(400, code, detail);
export const unauthorized = (code = 'unauthorized') => new HttpError(401, code);
export const forbidden = (code = 'forbidden') => new HttpError(403, code);
export const notFound = (code = 'not_found') => new HttpError(404, code);
export const conflict = (code: string) => new HttpError(409, code);

export function parse<T>(schema: ZodType<T>, value: unknown): T {
  const r = schema.safeParse(value);
  if (!r.success) {
    throw bad('invalid', r.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })));
  }
  return r.data;
}

export function sendError(reply: FastifyReply, e: HttpError) {
  return reply.code(e.status).send(e.detail === undefined ? { error: e.code } : { error: e.code, detail: e.detail });
}
