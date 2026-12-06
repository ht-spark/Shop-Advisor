import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import type { ServerResponse } from 'node:http';
import { delimiter, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { IPty } from 'node-pty';
import { providerDefinition, type StoredModel } from './piModels';
import { isThinkingLevel } from '../src/modelOptions';

export const nativeUploadLimit = 32 * 1024 * 1024;
export type NativeEvent = { type: 'ready'; id: string } | { type: 'output'; data: string } | { type: 'exit'; code: number };
type Size = { cols: number; rows: number };
type Session = { client: string; terminal: IPty };
const launcher = '#!/bin/sh\nexec "$SHOP_ADVISOR_NATIVE_NODE" "$SHOP_ADVISOR_NATIVE_CLI" "$@"\n';

function dimensions(input: Partial<Size>): Size {
  if (!Number.isInteger(input.cols) || !Number.isInteger(input.rows)
    || input.cols! < 8 || input.cols! > 1000 || input.rows! < 3 || input.rows! > 1000) {
    throw new Error('工作区显示尺寸无效。');
  }
  return { cols: input.cols!, rows: input.rows! };
}

export function createNativeWorkspace(directory: string, modelExtension: string, storeScoped = false) {
  const workspace = join(directory, 'workspace');
  const agentDir = join(directory, 'agent');
  const toolsDir = join(directory, 'bin');
  const sessions = new Map<string, Session>();

  async function start(client: string, body: Partial<Size> & { thinkingLevel?: unknown }, response: ServerResponse,
    skills: string[], model?: { config: StoredModel; path: string }) {
    const size = dimensions(body);
    await mkdir(workspace, { recursive: true, mode: 0o700 });
    const { default: pty } = await import('node-pty');
    if (response.destroyed) return;

    const cli = fileURLToPath(new URL('./cli.js', import.meta.resolve('@earendil-works/pi-coding-agent/rpc-entry')));
    const env: NodeJS.ProcessEnv = { ...process.env, TERM: 'xterm-256color', TERM_PROGRAM: 'xterm.js', COLORTERM: 'truecolor',
      PI_IMAGE_PROTOCOL: 'iterm2', PI_HYPERLINKS: '1',
      PI_CODING_AGENT_DIR: (!storeScoped && process.env.PI_CODING_AGENT_DIR) || agentDir,
    };
    for (const key of ['KITTY_WINDOW_ID', 'ITERM_SESSION_ID', 'WEZTERM_PANE', 'WT_SESSION', 'TMUX', 'STY']) delete env[key];
    if (process.versions.electron) env.ELECTRON_RUN_AS_NODE = '1';
    if (process.platform !== 'win32') {
      await mkdir(toolsDir, { recursive: true, mode: 0o700 });
      await writeFile(join(toolsDir, 'pi'), launcher, { mode: 0o700, flag: 'wx' }).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== 'EEXIST') throw error;
      });
      env.SHOP_ADVISOR_NATIVE_NODE = process.execPath;
      env.SHOP_ADVISOR_NATIVE_CLI = cli;
      env.PATH = [toolsDir, env.PATH].filter(Boolean).join(delimiter);
    }
    const args = [cli, ...skills.flatMap((path) => ['--skill', path])];
    if (model) {
      env.SHOP_ADVISOR_NATIVE_MODEL = JSON.stringify({ path: model.path, provider: providerDefinition(model.config) });
      args.push('--extension', modelExtension, '--provider', 'shop-advisor', '--model', model.config.model);
      if (isThinkingLevel(body.thinkingLevel)) args.push('--thinking', body.thinkingLevel);
      else if (model.config.thinkingLevel) args.push('--thinking', model.config.thinkingLevel);
    }
    if (response.destroyed) return;
    let terminal: IPty;
    try {
      terminal = pty.spawn(process.execPath, args, { ...size, name: env.TERM, cwd: workspace, env });
    } catch {
      throw new Error('无法启动原生工作区，请重启本机服务后重试。');
    }

    const id = randomUUID();
    sessions.set(id, { client, terminal });
    const send = (event: NativeEvent) => response.write(`${JSON.stringify(event)}\n`);
    response.on('close', () => {
      if (!sessions.delete(id)) return;
      try { terminal.kill(); } catch { /* It may have already exited. */ }
    });
    response.on('drain', () => terminal.resume());
    terminal.onData((data) => {
      if (!response.destroyed && !send({ type: 'output', data })) terminal.pause();
    });
    terminal.onExit(({ exitCode }) => {
      sessions.delete(id);
      if (response.destroyed) return;
      send({ type: 'exit', code: exitCode });
      response.end();
    });
    response.writeHead(200, { 'Content-Type': 'application/x-ndjson; charset=utf-8', 'Cache-Control': 'no-store, no-transform' });
    send({ type: 'ready', id });
  }

  function getTerminal(client: string, id: string) {
    const session = sessions.get(id);
    if (!session || session.client !== client) throw new Error('原生工作区连接已结束，请重新打开。');
    return session.terminal;
  }

  function input(client: string, id: string, data: unknown) {
    if (typeof data !== 'string' || data.length > 65_536) throw new Error('工作区输入无效。');
    getTerminal(client, id).write(data);
  }

  function resize(client: string, id: string, raw: Partial<Size>) {
    const { cols, rows } = dimensions(raw);
    getTerminal(client, id).resize(cols, rows);
  }

  async function upload(client: string, id: string, name: string | null, bytes: Buffer) {
    getTerminal(client, id);
    if (!name || !bytes.length) throw new Error('请选择非空文件。');
    const filename = name.replace(/[^\p{L}\p{N}_.-]/gu, '_').replace(/^\.+/, '').slice(0, 64) || 'file';
    const folder = join('uploads', randomUUID().slice(0, 8));
    await mkdir(join(workspace, folder), { recursive: true, mode: 0o700 });
    await writeFile(join(workspace, folder, filename), bytes, { mode: 0o600, flag: 'wx' });
    return { path: `${folder.replaceAll('\\', '/')}/${filename}` };
  }

  return { start, input, resize, upload, active: () => sessions.size > 0 };
}
