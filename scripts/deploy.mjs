import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const dryRun = process.argv.includes('--dry-run');

function run(file, args, cwd = root, visible = false) {
  try {
    const result = execFileSync(file, args, {
      cwd, encoding: 'utf8', stdio: visible ? 'inherit' : 'pipe',
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
    });
    return result?.trim() ?? '';
  } catch (error) {
    if (!visible) {
      const diagnostic = error.stderr?.toString().trim() || error.stdout?.toString().trim();
      if (diagnostic) console.error(diagnostic);
    }
    throw new Error(`${file === 'git' ? 'git ' + args[0] : 'npm ' + args.at(-1)} failed (exit ${error.status ?? 'unknown'}).`, { cause: error });
  }
}
const git = (args, cwd = root, visible = false) => run('git', args, cwd, visible);

// Explicit traversal avoids a Node/Windows fs.cpSync failure on non-ASCII paths.
// Only regular files and directories from the generated build may be published.
function copyBuild(source, destination) {
  let count = 0;
  for (const entry of readdirSync(source, { withFileTypes: true })) {
    if (entry.name === '.git') throw new Error('A build must not contain a .git directory.');
    const from = join(source, entry.name);
    const to = join(destination, entry.name);
    if (entry.isDirectory()) {
      mkdirSync(to, { recursive: true });
      count += copyBuild(from, to);
    } else if (entry.isFile()) {
      copyFileSync(from, to);
      count++;
    } else throw new Error(`Unsupported build entry: ${entry.name}`);
  }
  return count;
}

function assertTemporaryCheckout(checkout, temporaryParent) {
  const child = relative(temporaryParent, realpathSync(checkout));
  if (isAbsolute(child) || !child.startsWith('teverun-pages-') || child.includes(sep) || child.includes('..')) {
    throw new Error('Refusing to remove an unexpected deployment directory.');
  }
}

function deploy() {
  const npmCli = process.env.npm_execpath;
  if (!npmCli || !existsSync(npmCli)) throw new Error('Run this with npm run deploy (or npm run deploy -- --dry-run).');
  for (const command of ['test', 'build']) {
    run(process.execPath, [npmCli, 'run', command], root, true);
  }
  const dist = join(root, 'dist');
  if (!existsSync(join(dist, 'index.html')) || !lstatSync(dist).isDirectory()) throw new Error('Build output dist/index.html is missing.');

  const remote = git(['remote', 'get-url', 'origin']);
  const name = git(['config', 'user.name']);
  const email = git(['config', 'user.email']);
  const revision = git(['rev-parse', '--short', 'HEAD']);
  const existing = git(['ls-remote', '--heads', 'origin', 'refs/heads/gh-pages']);
  const temporaryParent = realpathSync(tmpdir());
  const checkout = mkdtempSync(join(temporaryParent, 'teverun-pages-'));
  assertTemporaryCheckout(checkout, temporaryParent);
  try {
    console.log('Preparing temporary gh-pages checkout...');
    git(['init', '-b', 'gh-pages'], checkout);
    git(['remote', 'add', 'origin', remote], checkout);
    git(['config', 'user.name', name], checkout);
    git(['config', 'user.email', email], checkout);
    git(['config', 'core.autocrlf', 'false'], checkout);
    if (existing) {
      git(['fetch', '--depth=1', 'origin', 'gh-pages'], checkout, true);
      git(['checkout', '-B', 'gh-pages', 'FETCH_HEAD'], checkout, true);
    }
    for (const entry of readdirSync(checkout)) {
      if (entry !== '.git') rmSync(join(checkout, entry), { recursive: true, force: true });
    }
    const fileCount = copyBuild(dist, checkout);
    writeFileSync(join(checkout, '.nojekyll'), '');
    console.log(`Copied ${fileCount} build files.`);
    git(['add', '--all'], checkout);
    if (!git(['status', '--porcelain'], checkout)) {
      console.log('Published files are already up to date.');
      return;
    }
    git(['commit', '-m', `Publish TEV LAB ${revision}`], checkout, true);
    if (dryRun) {
      console.log('Dry run passed; no remote branch was changed.');
      return;
    }
    // Ordinary push only. A concurrent deployment causes a visible non-fast-forward
    // failure instead of overwriting another deployment or unrelated branches.
    git(['push', 'origin', 'HEAD:refs/heads/gh-pages'], checkout, true);
    console.log('Published build to gh-pages.');
  } finally {
    if (existsSync(checkout)) {
      assertTemporaryCheckout(checkout, temporaryParent);
      rmSync(checkout, { recursive: true, force: true });
      if (existsSync(checkout)) throw new Error('Could not clean up the temporary deployment checkout.');
    }
  }
}

try {
  deploy();
} catch (error) {
  console.error(`Deployment failed: ${error.message}`);
  process.exitCode = 1;
}
