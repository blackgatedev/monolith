#!/usr/bin/env node
// Usage: npm run release -- 0.2.0 ["Release notes…"]
// Bumps the version everywhere, commits, tags v<version> and pushes. CI builds + publishes the update.
import { readFileSync, writeFileSync } from 'node:fs';
import { execSync } from 'node:child_process';

const [version, notes] = process.argv.slice(2);
if (!/^\d+\.\d+\.\d+(-[\w.]+)?$/.test(version ?? '')) {
  console.error('usage: npm run release -- <semver> ["notes"]');
  process.exit(1);
}
const sh = (c) => execSync(c, { stdio: 'inherit' });
const status = execSync('git status --porcelain').toString().trim();
if (status) { console.error('working tree not clean — commit first'); process.exit(1); }

const json = (p, fn) => { const o = JSON.parse(readFileSync(p, 'utf8')); fn(o); writeFileSync(p, JSON.stringify(o, null, 2) + '\n'); };
json('package.json', (o) => { o.version = version; });
json('desktop/package.json', (o) => { o.version = version; });
json('desktop/src-tauri/tauri.conf.json', (o) => { o.version = version; });
const cargo = 'desktop/src-tauri/Cargo.toml';
writeFileSync(cargo, readFileSync(cargo, 'utf8').replace(/^version = ".*?"/m, `version = "${version}"`));
try { sh('cargo update -p monolith --manifest-path desktop/src-tauri/Cargo.toml --offline'); } catch { /* lock refreshes on build */ }

sh('git add -A package.json desktop/package.json desktop/src-tauri/tauri.conf.json desktop/src-tauri/Cargo.toml desktop/src-tauri/Cargo.lock');
writeFileSync('.git/RELEASE_MSG', `Release v${version}\n\n${notes ?? ''}\n`);
sh('git commit -F .git/RELEASE_MSG');
sh(`git tag -a v${version} -F .git/RELEASE_MSG`);
sh('git push --follow-tags');
console.log(`\n✦ v${version} pushed — GitHub Actions is building the signed release.`);
