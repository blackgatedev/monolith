// Test-only environment for client.test.ts (evaluated before the mock bridge): the mock bridge opens IndexedDB
// at import, which Node doesn't have. Nothing in these tests touches it, so that rejection is ignored.
process.on('unhandledRejection', (e) => {
  if (e instanceof ReferenceError && /indexedDB/.test(e.message)) return;
  console.error(e);
  process.exit(1);
});
