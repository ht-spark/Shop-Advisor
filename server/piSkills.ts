import { mkdir, mkdtemp, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { crc32 } from 'node:zlib';
import { createReadToolDefinition, defineTool, detectSupportedImageMimeTypeFromFile, loadSkillsFromDir, parseFrontmatter } from '@earendil-works/pi-coding-agent';
import type { Skill } from '@earendil-works/pi-coding-agent';
import { fromBufferPromise, type Entry, type ZipFile } from 'yauzl';
import { skillArchiveLimits } from '../src/skillPackage';

const validName = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
function validPath(path: string) {
  return path.length <= 1024 && path.split('/').every((part) => part && part.length <= 255 && part !== '.' && part !== '..' && !/[\\:\u0000-\u001f]/.test(part));
}

async function archiveEntry(archive: ZipFile, entry: Entry) {
  try {
    const stream = await archive.openReadStreamPromise(entry);
    const chunks: Buffer[] = [];
    for await (const chunk of stream) chunks.push(chunk);
    const data = Buffer.concat(chunks);
    if (crc32(data) !== entry.crc32) throw new Error('ZIP 校验失败。');
    return data;
  } catch {
    throw new Error('无法解压技能文件，请使用未加密且完整的 ZIP。');
  }
}

async function unpackSkill(upload: Buffer) {
  const archive = await fromBufferPromise(upload, { strictFileNames: true })
    .catch(() => { throw new Error('无法打开压缩包，请选择完整的 ZIP 文件。'); });
  try {
    const entries = new Map<string, Entry>();
    let size = 0;
    if (archive.entryCount > 2000) throw new Error('ZIP 中的文件或目录过多。');
    for await (const entry of archive.eachEntry()) {
      const path = entry.fileName.replace(/^\.\//, '');
      if (!path || path.startsWith('__MACOSX/') || path.endsWith('/')) continue;
      if (!validPath(path) || entries.has(path)) throw new Error('ZIP 包含无效或重复的文件路径。');
      const fileType = (entry.externalFileAttributes >>> 16) & 0o170000;
      if (fileType && fileType !== 0o100000) throw new Error('技能 ZIP 只能包含普通文件和目录。');
      size += entry.uncompressedSize;
      if (size > skillArchiveLimits.bytes || entries.size >= skillArchiveLimits.files) {
        throw new Error('技能 ZIP 解压后最多包含 500 个文件，总大小不超过 20 MB。');
      }
      entries.set(path, entry);
    }
    const candidates = entries.has('SKILL.md') ? ['SKILL.md'] : [...entries.keys()].filter((path) => /^[^/]+\/SKILL\.md$/.test(path));
    if (candidates.length === 0) throw new Error('ZIP 根目录或外层技能文件夹中需要包含 SKILL.md。');
    if (candidates.length > 1) throw new Error('每个 ZIP 只能导入一个技能，请分别压缩后上传。');
    const entryPath = candidates[0];
    const entry = entries.get(entryPath)!;
    if (!entry.uncompressedSize || entry.uncompressedSize > skillArchiveLimits.entryBytes) throw new Error('SKILL.md 须为 64 KB 以内的非空文件。');
    const prefix = entryPath.slice(0, -'SKILL.md'.length);
    const files = new Map<string, { bytes: Buffer; mode: number }>();
    for (const [path, entry] of entries) {
      if (path.startsWith(prefix) && !path.endsWith('/.DS_Store') && path !== '.DS_Store') {
        const executable = ((entry.externalFileAttributes >>> 16) & 0o111) !== 0;
        files.set(path.slice(prefix.length), { bytes: await archiveEntry(archive, entry), mode: executable ? 0o700 : 0o600 });
      }
    }
    return files;
  } finally {
    archive.close();
  }
}

export async function installSkill(storage: string, upload: Buffer): Promise<Skill> {
  const files = await unpackSkill(upload);
  const { frontmatter: { name, description } } = parseFrontmatter(files.get('SKILL.md')!.bytes.toString('utf8'));
  if (typeof name !== 'string' || !validName.test(name) || name.length > 64 || typeof description !== 'string' || !description.trim() || description.length > 1024) {
    throw new Error('SKILL.md 须提供 name 和 description，name 使用小写字母、数字和连字符。');
  }

  const directory = await mkdtemp(join(storage, 'skill-'));
  try {
    const root = join(directory, name);
    for (const [path, { bytes, mode }] of files) {
      const target = join(root, path);
      await mkdir(dirname(target), { recursive: true, mode: 0o700 });
      await writeFile(target, bytes, { flag: 'wx', mode });
    }
    const { skills: [skill] } = loadSkillsFromDir({ dir: root, source: 'shop-advisor' });
    if (!skill) throw new Error('无法加载此技能，请检查压缩包里的技能说明。');
    return skill;
  } catch (error) {
    await rm(directory, { recursive: true, force: true });
    if (['EEXIST', 'EISDIR', 'ENOTDIR'].includes((error as NodeJS.ErrnoException).code ?? '')) throw new Error('技能文件夹中有冲突的文件或文件夹名称。');
    throw error;
  }
}

export function removeSkillFiles(skill: Skill) {
  return rm(dirname(skill.baseDir), { recursive: true, force: true });
}

function inside(root: string, file: string) {
  const path = relative(root, file);
  return path && path !== '..' && !path.startsWith(`..${sep}`) && !isAbsolute(path);
}

export const skillReadName = 'read_skill_file';

export function skillReadTool(selected: () => Skill | undefined) {
  const read = createReadToolDefinition('');
  return defineTool({
    name: skillReadName,
    label: '读取技能文件',
    description: '读取当前技能文件夹的文本或图片。path 使用相对 SKILL.md 的路径，例如 references/guide.md。长文本可用 offset 和 limit 分段读取。',
    parameters: read.parameters,
    async execute(id, params, signal, onUpdate, context) {
      const skill = selected();
      if (!skill) throw new Error('请先选择一个技能。');
      const requested = resolve(skill.baseDir, params.path);
      if (!inside(skill.baseDir, requested)) throw new Error('只能读取当前技能文件夹中的文件。');
      const [root, file] = await Promise.all([realpath(skill.baseDir), realpath(requested).catch(() => undefined)]);
      if (!file || !inside(root, file)) throw new Error('当前技能文件夹中没有这个文件。');
      const scopedRead = createReadToolDefinition(root, { operations: {
        async access() { if (!(await stat(file)).isFile()) throw new Error('请选择技能目录中的文件。'); },
        readFile: () => readFile(file),
        detectImageMimeType: () => detectSupportedImageMimeTypeFromFile(file),
      } });
      return scopedRead.execute(id, { ...params, path: file }, signal, onUpdate, context);
    },
  });
}
