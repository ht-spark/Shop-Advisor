import { packager } from '@electron/packager';
import { Resvg } from '@resvg/resvg-js';
import { build } from 'esbuild';
import { execFile } from 'node:child_process';
import { access, chmod, copyFile, cp, mkdir, mkdtemp, readFile, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { releaseGuide } from './releaseGuide.mjs';

const run = promisify(execFile);
const root = fileURLToPath(new URL('..', import.meta.url));
const clean = process.argv.includes('--clean');
const out = clean ? join(root, 'release') : join(root, 'release', 'demo');
const productName = '小店参谋';
const frontend = join(root, clean ? 'dist-clean' : 'dist');
const electronVersion = '45.5.0';
const supportedTargets = {
  'darwin-arm64': { platform: 'darwin', arch: 'arm64', os: 'macOS' },
  'darwin-x64': { platform: 'darwin', arch: 'x64', os: 'macOS' },
  'win32-x64': { platform: 'win32', arch: 'x64', os: 'Windows' },
  'win32-arm64': { platform: 'win32', arch: 'arm64', os: 'Windows' },
};
const requestedTargets = process.argv.filter((argument) => argument.startsWith('--target=')).map((argument) => argument.slice('--target='.length));
const targets = new Set(requestedTargets.length ? requestedTargets : [`${process.platform}-${process.arch}`]);
if (process.platform !== 'darwin') throw new Error('请在 Mac 上运行桌面打包脚本。');
for (const target of targets) {
  if (!Object.hasOwn(supportedTargets, target)) throw new Error(`不支持的桌面打包目标 ${target}。`);
}

const svg = await readFile(join(root, 'desktop', 'app-icon.svg'));
const renderIcon = (size) => new Resvg(svg, { fitTo: { mode: 'width', value: size } }).render().asPng();

async function createMacIcon(work) {
  const sizes = { ic07: 128, ic08: 256, ic09: 512, ic10: 1024, ic11: 32, ic12: 64, ic13: 256, ic14: 512 };
  const images = Object.entries(sizes).map(([type, size]) => {
    const png = renderIcon(size);
    return Buffer.concat([iconHeader(type, png.length), png]);
  });
  const icon = join(work, 'ShopAdvisor.icns');
  await writeFile(icon, Buffer.concat([iconHeader('icns', images.reduce((sum, image) => sum + image.length, 0)), ...images]));
  return icon;
}

async function createWindowsIcon(work) {
  const sizes = [16, 24, 32, 48, 64, 128, 256];
  const header = Buffer.alloc(6 + 16 * sizes.length);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(sizes.length, 4);
  let offset = header.length;
  const images = sizes.map((size, index) => {
    const image = renderIcon(size);
    const entry = 6 + index * 16;
    header[entry] = header[entry + 1] = size % 256;
    header.writeUInt16LE(1, entry + 4);
    header.writeUInt16LE(32, entry + 6);
    header.writeUInt32LE(image.length, entry + 8);
    header.writeUInt32LE(offset, entry + 12);
    offset += image.length;
    return image;
  });
  const icon = join(work, 'ShopAdvisor.ico');
  await writeFile(icon, Buffer.concat([header, ...images]));
  return icon;
}

function iconHeader(type, contentLength) {
  const header = Buffer.alloc(8);
  header.write(type, 'ascii');
  header.writeUInt32BE(header.length + contentLength, 4);
  return header;
}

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
  const guide = await readFile(join(root, 'docs', '小店参谋使用说明.md'), 'utf8');
  await Promise.all([
    writeFile(join(source, 'package.json'), JSON.stringify({
      name: clean ? 'shop-advisor-workspace' : name, version, productName, type: 'module', main: 'desktop/main.mjs', dependencies: runtimeDependencies,
    })),
    symlink(join(root, 'node_modules'), join(source, 'node_modules'), 'dir'),
    cp(frontend, join(source, 'dist'), { recursive: true }),
    writeFile(join(source, 'docs', '小店参谋使用说明.md'), clean ? releaseGuide(guide) : guide),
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
  const icons = { darwin: await createMacIcon(work), win32: await createWindowsIcon(work) };
  const results = await Promise.allSettled([...targets].map(async (target) => {
    const { platform, arch, os } = supportedTargets[target];
    const mac = platform === 'darwin';
    const name = mac ? productName : 'ShopAdvisor';
    const stage = join(work, target);
    await mkdir(stage);
    const expectedNative = mac ? ['pty.node', 'spawn-helper'] : ['conpty.node', 'conpty_console_list.node', 'pty.node', 'winpty.dll', 'winpty-agent.exe'];
    const [folder] = await packager({
      dir: source,
      out,
      tmpdir: stage,
      name,
      platform,
      arch,
      electronVersion,
      electronZipDir: process.env.SHOP_ADVISOR_ELECTRON_ZIPS || undefined,
      download: { cacheRoot: join(root, 'node_modules', '.cache', 'shop-advisor-electron') },
      asar: { unpackDir: 'node_modules/node-pty/**' },
      ignore: [
        /\/node_modules\/\.cache(?:\/|$)/,
        /\/node_modules\/node-pty\/build(?:\/|$)/,
        new RegExp(`/node_modules/node-pty/prebuilds/(?!${target}(?:/|$))[^/]+`),
        /\/node_modules\/node-pty\/prebuilds\/.*\.pdb$/,
      ],
      afterCopy: [async ({ buildPath }) => {
        const prebuild = join(buildPath, 'node_modules', 'node-pty', 'prebuilds', target);
        await Promise.all(expectedNative.map((file) => access(join(prebuild, file))));
        if (mac) await chmod(join(prebuild, 'spawn-helper'), 0o755);
      }],
      icon: icons[platform],
      overwrite: true,
      ...(mac ? {
        appBundleId: clean ? 'com.shopadvisor.workspace' : 'com.shopadvisor.desktop',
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
      } : {
        win32metadata: { ProductName: productName, FileDescription: productName, InternalName: 'ShopAdvisor' },
      }),
    });
    const archiveName = `${productName}-${version}-${os}-${arch}.zip`;
    const archive = join(stage, archiveName);
    const app = mac ? join(folder, `${productName}.app`) : folder;
    await run('ditto', ['-c', '-k', '--keepParent', app, archive]);
    await rename(archive, join(out, archiveName));
    console.log(join(out, archiveName));
  }));
  const failures = results.flatMap((result) => result.status === 'rejected' ? [result.reason] : []);
  if (failures.length) throw new AggregateError(failures, '部分桌面打包目标失败。');
} finally {
  await rm(work, { recursive: true, force: true });
}
