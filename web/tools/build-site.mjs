// Builds the published site from the committed web/, so that a browser never mixes files
// of two deploys. GitHub Pages lets a browser keep each file for 10 minutes on its own
// clock: with every file at a fixed URL, a new index.html can run an old main.js.
//
//   <out>/             web/ as committed, with index.html loading its files from v/<id>/
//   <out>/v/<id>/      a whole copy of web/ per version, <id> being the commit that last
//                      changed web/. The modules, the worklet, the worker and qs.wasm
//                      are all addressed relative to main.js, so they follow it there.
//
// The last KEEP versions are published, because a browser may still hold an index.html
// from an earlier deploy after its scripts have expired.
//
//   node web/tools/build-site.mjs <out>     (<out> must not exist, or be empty)
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const KEEP = 10;
const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const git = (...args) => execFileSync('git', ['-C', root, ...args], { maxBuffer: 1 << 28 });

if (!process.argv[2]) throw new Error('usage: node web/tools/build-site.mjs <out>');
const out = resolve(process.argv[2]);
if (existsSync(out) && readdirSync(out).length) throw new Error(`${out} is not empty`);
// a shallow clone has no earlier versions to publish
if (git('rev-parse', '--is-shallow-repository').toString().trim() === 'true') throw new Error('needs the full history (fetch-depth: 0)');

function extract(commit, dir) {
  mkdirSync(dir, { recursive: true });
  execFileSync('tar', ['-x', '-C', dir], { input: git('archive', '--format=tar', `${commit}:web`) });
}

const commits = git('log', '--first-parent', `-${KEEP}`, '--format=%H', '--', 'web').toString().trim().split('\n');
const id = (commit) => commit.slice(0, 12);
extract(commits[0], out);
for (const commit of commits) extract(commit, join(out, 'v', id(commit)));

const page = join(out, 'index.html');
let html = readFileSync(page, 'utf8');
for (const ref of ['href="style.css"', 'src="main.js"']) {
  if (html.split(ref).length !== 2) throw new Error(`index.html must have ${ref} exactly once`);
  html = html.replace(ref, ref.replace('="', `="v/${id(commits[0])}/`));
}
writeFileSync(page, html);
console.log(`${out}: version ${id(commits[0])}, ${commits.length} versions kept`);
