import { customAlphabet } from 'nanoid';

// Server-side ids. (shared util `newId()` currently indexes a 62-char alphabet with `& 63`,
// which yields "undefined" substrings; this avoids it until the shared util is fixed.)
export const newId: () => string = customAlphabet('0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz', 21);
