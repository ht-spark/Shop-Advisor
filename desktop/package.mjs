import { packager } from '@electron/packager';
import { Resvg } from '@resvg/resvg-js';
import { build } from 'esbuild';
import { execFile } from 'node:child_process';
import { copyFile, cp, mkdir, mkdtemp, readFile, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const run = promisify(execFile);
const root = fileURLToPath(new URL('..', import.meta.url));
const clean = process.argv.includes('--clean');
const out = clean ? join(root, 'release') : join(root, 'release', 'demo');
const productName = '小店参谋';
const frontend = join(root, clean ? 'dist-clean' : 'dist');
const electronVersion = '45.5.0';

async function createIcon(work) {
  const svg = await readFile(join(root, 'desktop', 'app-icon.svg'));
  const sizes = { ic07: 128, ic08: 256, ic09: 512, ic10: 1024, ic11: 32, ic12: 64, ic13: 256, ic14: 512 };
  const images = Object.entries(sizes).map(([type, size]) => {
    const png = new Resvg(svg, { fitTo: { mode: 'width', value: size } }).render().asPng();
    return Buffer.concat([iconHeader(type, png.length), png]);
  });
  const icon = join(work, 'ShopAdvisor.icns');
  await writeFile(icon, Buffer.concat([iconHeader('icns', images.reduce((sum, image) => sum + image.length, 0)), ...images]));
  return icon;
}

function iconHeader(type, contentLength) {
  const header = Buffer.alloc(8);
  header.write(type, 'ascii');
  header.writeUInt32BE(header.length + contentLength, 4);
  return header;
}

if (process.platform !== 'darwin') throw new Error('请在 Mac 上构建 macOS 桌面应用。');
const work = await mkdtemp(join(tmpdir(), 'shop-advisor-package-'));
try {
  const source = join(work, 'app');
  const desktop = join(source, 'desktop');
  const { name, version, dependencies } = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'));
  const runtimeDependencies = Object.fromEntries(
    ['@earendil-works/pi-coding-agent', '@earendil-works/pi-schema', 'mammoth', 'node-pty', 'unpdf', 'xlsx', 'yauzl'].map((name) => [name, dependencies[name]]),
  );
  await mkdir(desktop, { recursive: true });
  await mkdir(join(source, 'docs'));
  await Promise.all([
    writeFile(join(source, 'package.json'), JSON.stringify({
      name: clean ? 'shop-advisor-workspace' : name, version, productName, type: 'module', main: 'desktop/main.mjs', dependencies: runtimeDependencies,
    })),
    symlink(join(root, 'node_modules'), join(source, 'node_modules'), 'dir'),
    cp(frontend, join(source, 'dist'), { recursive: true }),
    copyFile(join(root, 'docs', '小店参谋使用说明.md'), join(source, 'docs', '小店参谋使用说明.md')),
    copyFile(join(root, 'server', 'nativeModelExtension.mjs'), join(desktop, 'nativeModelExtension.mjs')),
    build({
      entryPoints: { main: join(root, 'desktop', 'main.mjs'), 'pi-handler': join(root, 'server', 'piServer.ts') },
      outdir: desktop,
      outExtension: { '.js': '.mjs' },
      bundle: true,
      platform: 'node',
      target: 'node22',
      format: 'esm',
      minifySyntax: clean,
      define: { __SHOP_ADVISOR_CLEAN__: JSON.stringify(clean) },
      external: ['electron', './pi-handler.mjs', ...Object.keys(runtimeDependencies)],
    }),
  ]);
  const [folder] = await packager({
    dir: source,
    out,
    name: productName,
    appBundleId: clean ? 'com.shopadvisor.workspace' : 'com.shopadvisor.desktop',
    platform: 'darwin',
    arch: process.arch,
    electronVersion,
    download: { cacheRoot: join(root, 'node_modules', '.cache', 'shop-advisor-electron') },
    asar: { unpackDir: 'node_modules/node-pty/**' },
    ignore: [/\/node_modules\/\.cache(?:\/|$)/],
    icon: await createIcon(work),
    extendInfo: { CFBundleIconFile: 'ShopAdvisor.icns' },
    afterExtract: [async ({ buildPath }) => {
      const resources = join(buildPath, 'Electron.app', 'Contents', 'Resources');
      await Promise.all([
        copyFile(join(buildPath, 'LICENSE'), join(resources, 'LICENSE.electron.txt')),
        copyFile(join(buildPath, 'LICENSES.chromium.html'), join(resources, 'LICENSES.chromium.html')),
        copyFile(join(frontend, 'THIRD-PARTY-NOTICES.txt'), join(resources, 'THIRD-PARTY-NOTICES.txt')),
      ]);
    }],
    osxSign: {
      identity: '-', identityValidation: false, preAutoEntitlements: false, preEmbedProvisioningProfile: false, continueOnError: false,
      optionsForFile: () => ({ hardenedRuntime: false, timestamp: 'none' }),
    },
    overwrite: true,
  });
  const archiveName = `${productName}-${version}-macOS-${process.arch}.zip`;
  const archive = join(work, archiveName);
  await run('ditto', ['-c', '-k', '--keepParent', join(folder, `${productName}.app`), archive]);
  await rename(archive, join(out, archiveName));
  console.log(join(out, archiveName));
} finally {
  await rm(work, { recursive: true, force: true });
}
