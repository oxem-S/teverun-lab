import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const git = (args, cwd = root) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
const npmCli = process.env.npm_execpath;
if (!npmCli || !existsSync(npmCli)) throw new Error('Run this with npm run deploy.');
for (const command of ['test', 'build']) {
  execFileSync(process.execPath, [npmCli, 'run', command], { cwd: root, stdio: 'inherit' });
}

const remote = git(['remote', 'get-url', 'origin']);
const name = git(['config', 'user.name']);
const email = git(['config', 'user.email']);
const existing = git(['ls-remote', '--heads', 'origin', 'gh-pages']);
const checkout = mkdtempSync(join(tmpdir(), 'teverun-pages-'));
const temporaryRelative = relative(resolve(tmpdir()), resolve(checkout));
if (!temporaryRelative.startsWith('teverun-pages-') || isAbsolute(temporaryRelative) || temporaryRelative.includes('..')) {
  throw new Error('Unexpected deployment temporary directory.');
}
try {
  git(['init', '-b', 'gh-pages'], checkout);
  git(['remote', 'add', 'origin', remote], checkout);
  git(['config', 'user.name', name], checkout);
  git(['config', 'user.email', email], checkout);
  if (existing) {
    git(['fetch', '--depth=1', 'origin', 'gh-pages'], checkout);
    git(['checkout', '-B', 'gh-pages', 'FETCH_HEAD'], checkout);
  }
  for (const entry of readdirSync(checkout)) {
    if (entry !== '.git') rmSync(join(checkout, entry), { recursive: true, force: true });
  }
  cpSync(join(root, 'dist'), checkout, { recursive: true });
  writeFileSync(join(checkout, '.nojekyll'), '');
  git(['add', '--all'], checkout);
  if (git(['status', '--porcelain'], checkout)) {
    git(['commit', '-m', `Publish TEV LAB ${git(['rev-parse', '--short', 'HEAD'])}`], checkout);
    execFileSync('git', ['push', 'origin', 'gh-pages'], { cwd: checkout, stdio: 'inherit' });
  } else console.log('Published files are already up to date.');
} finally {
  // This path is created by mkdtemp above and is never supplied by the caller.
  rmSync(checkout, { recursive: true, force: true });
}
