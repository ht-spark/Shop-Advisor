import { spawnSync } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { build } from 'esbuild';

const directory = await mkdtemp(join(tmpdir(), 'shop-semantics-run-'));
try {
  const { outputFiles } = await build({
    entryPoints: ['tests/businessSemantics.test.ts'],
    bundle: true, format: 'esm', platform: 'node', target: 'node22', packages: 'external', write: false,
  });
  const bundled = outputFiles[0].text.replaceAll(/from "(@earendil-works\/[^"]+|marked|yauzl)"/g, (_, name) => `from "${import.meta.resolve(name)}"`)
    .replaceAll(/import\("(xlsx|node-pty)"\)/g, (_, name) => `import("${import.meta.resolve(name)}")`)
    .replaceAll('import.meta.resolve("@earendil-works/pi-coding-agent/rpc-entry")', JSON.stringify(import.meta.resolve('@earendil-works/pi-coding-agent/rpc-entry')));
  const path = join(directory, 'semantics.test.mjs');
  await writeFile(path, bundled);
  const run = spawnSync(process.execPath, ['--test', ...process.argv.slice(2), path], { stdio: 'inherit',
    env: { ...process.env, SHOP_ADVISOR_MODEL_DIR: join(directory, 'models'), PI_CODING_AGENT_DIR: join(directory, 'agent'), PI_OFFLINE: '1' } });
  if (run.error) throw run.error;
  process.exitCode = run.status ?? 1;
} finally {
  await rm(directory, { recursive: true, force: true });
}
