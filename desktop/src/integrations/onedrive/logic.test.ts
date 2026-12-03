// Two-way sync decisions for linked OneDrive markdown pages.
// Run: npx tsx desktop/src/integrations/onedrive/logic.test.ts
import { decideOnFile, decideOnLocal, fileKind, hashText, matchesFilter, relativeSegments, samePath, titleFromName, type SyncState } from './logic';

let failures = 0;
const check = (c: unknown, msg: string) => {
  if (!c) { failures++; console.log(`✗ ${msg}`); } else console.log(`✓ ${msg}`);
};

const file0 = '# Todo\n\n- [ ] milk\n';
const md0 = '# Todo\n\n- [ ] milk';
const st: SyncState = { fileHash: hashText(file0), mdHash: hashText(md0), mtime: 1, syncedAt: 1 };

// hashing
check(hashText('a\r\nb\r\n') === hashText('a\nb'), 'hash ignores CRLF and trailing newlines');
check(hashText('\uFEFFa') === hashText('a'), 'hash ignores a BOM');
check(hashText('a') !== hashText('b'), 'hash differs for different text');

// file side
check(decideOnFile(undefined, hashText('x'), hashText('y')) === 'pull', 'no sync state yet: pull the file');
check(decideOnFile(st, hashText(file0), st.mdHash) === 'noop', 'same file hash (our own write / touch): noop');
check(decideOnFile(st, hashText(file0 + 'eggs\n'), st.mdHash) === 'pull', 'file edited, page untouched: pull');
check(decideOnFile(st, hashText(file0 + 'eggs\n'), hashText(md0 + '\n- [ ] bread')) === 'conflict', 'both edited: conflict');

// page side
check(decideOnLocal(st, st.mdHash, st.fileHash) === 'noop', 'page unchanged since sync: noop');
check(decideOnLocal(st, hashText(md0 + '\nmore'), st.fileHash) === 'push', 'page edited, file untouched: push');
check(decideOnLocal(st, hashText(md0 + '\nmore'), null) === 'push', 'page edited, file unreadable: push');
check(decideOnLocal(st, hashText(md0 + '\nmore'), hashText('changed elsewhere')) === 'conflict', 'both edited: conflict');
check(decideOnLocal({ ...st, missing: true }, hashText('new'), null) === 'noop', 'missing file: never recreate it');
check(decideOnLocal(undefined, hashText('new'), hashText('whatever')) === 'push', 'no state: push');

// after a push, our own write must read back as noop
{
  const written = md0 + '\nmore';
  const next: SyncState = { ...st, fileHash: hashText(written), mdHash: hashText(written) };
  check(decideOnFile(next, hashText(written + '\r\n'), next.mdHash) === 'noop', 'own write echoes back as noop (even with CRLF)');
}

// helpers
check(fileKind('MD') === 'markdown' && fileKind('txt') === 'markdown', 'md/txt are markdown');
check(fileKind('docx') === 'docx' && fileKind('jpeg') === 'image' && fileKind('pdf') === 'pdf' && fileKind('zip') === 'other', 'file kinds');
check(titleFromName('Reading list.md') === 'Reading list' && titleFromName('.env') === '.env', 'title from file name');
check(samePath('C:\\Users\\John\\OneDrive\\a.md', 'c:/users/john/onedrive/A.md'), 'paths compare case-insensitively');
check(relativeSegments('C:\\Users\\John\\OneDrive', 'C:\\Users\\John\\OneDrive\\Documents\\Notes').join('/') === 'Documents/Notes', 'breadcrumb segments');
check(relativeSegments('C:\\Users\\John\\OneDrive', 'C:\\Users\\John\\OneDrive').length === 0, 'root has no segments');
check(relativeSegments('C:\\Users\\John\\OneDrive', 'C:\\Users\\John\\OneDrive-evil\\x').length === 0, 'sibling prefix is not inside');
check(matchesFilter('Résumé 2026.docx', 'resume 2026') && !matchesFilter('Budget.xlsx', 'resume'), 'filter is accent/case-insensitive');

if (failures) throw new Error(`${failures} check(s) failed`);
console.log('all onedrive sync checks passed');
