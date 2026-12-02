import { accessSync, chmodSync, constants, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

if (process.platform === 'darwin') {
  const require = createRequire(import.meta.url);
  const root = dirname(require.resolve('node-pty/package.json'));
  for (const directory of ['build/Release', 'build/Debug', `prebuilds/darwin-${process.arch}`]) {
    const helper = join(root, directory, 'spawn-helper');
    try {
      accessSync(helper, constants.F_OK);
    } catch {
      continue;
    }
    chmodSync(helper, statSync(helper).mode | 0o111);
    break;
  }
}
