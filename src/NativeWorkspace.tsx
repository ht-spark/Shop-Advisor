import { useEffect, useId, useRef, useState } from 'react';
import { FitAddon } from '@xterm/addon-fit';
import { ImageAddon } from '@xterm/addon-image';
import { Terminal } from '@xterm/xterm';
import { Paperclip, RotateCcw, X } from 'lucide-react';
import '@xterm/xterm/css/xterm.css';
import type { ThinkingLevel } from './modelOptions';
import { streamNativeAgent, updateNativeAgent, uploadNativeFile } from './piApi';

export default function NativeWorkspace({ modelId, thinkingLevel, storeId, onClose }: {
  modelId?: string; storeId: string; thinkingLevel?: ThinkingLevel; onClose: () => void;
}) {
  const title = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const mount = useRef<HTMLDivElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const upload = useRef<(files: File[]) => Promise<void>>(undefined);
  const [connection, setConnection] = useState(0);
  const [status, setStatus] = useState<'starting' | 'open' | 'closed'>('starting');
  const [notice, setNotice] = useState('');
  const [uploading, setUploading] = useState(false);

  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => element?.close();
  }, []);

  useEffect(() => {
    const element = mount.current;
    if (!element) return;
    const cancel = new AbortController();
    const { signal } = cancel;
    const style = getComputedStyle(element);
    const token = (name: string) => style.getPropertyValue(name).trim();
    const ansi = {
      red: token('--color-terminal-red'), green: token('--color-terminal-green'),
      yellow: token('--color-terminal-yellow'), blue: token('--color-terminal-blue'),
      magenta: token('--color-terminal-magenta'), cyan: token('--color-terminal-cyan'),
    };
    const terminal = new Terminal({ fontFamily: token('--font-outlier'), fontSize: 13, minimumContrastRatio: 4.5,
      theme: {
        ...ansi, brightRed: ansi.red, brightGreen: ansi.green, brightYellow: ansi.yellow,
        brightBlue: ansi.blue, brightMagenta: ansi.magenta, brightCyan: ansi.cyan,
        background: token('--color-native-terminal'), foreground: token('--color-ink'),
        cursor: token('--color-focus'), cursorAccent: token('--color-paper-raised'),
        selectionBackground: token('--color-paper-3'), black: token('--color-terminal-black'),
        brightBlack: token('--color-terminal-muted'), white: token('--color-terminal-white'), brightWhite: token('--color-paper-raised'),
      },
      linkHandler: { activate: (_event, uri) => {
        if (URL.canParse(uri) && ['https:', 'http:'].includes(new URL(uri).protocol)) window.open(uri, '_blank', 'noopener,noreferrer');
      } },
    });
    const fit = new FitAddon();
    terminal.loadAddon(fit);
    terminal.open(element);
    terminal.loadAddon(new ImageAddon());
    fit.fit();
    terminal.focus();

    let id: string | undefined;
    let input = '';
    let sending = false;
    let exitCode: number | undefined;
    let initialized = false;
    let size = { cols: terminal.cols, rows: terminal.rows };
    let resizing = false;
    const fail = (error: unknown) => {
      if (signal.aborted) return;
      cancel.abort();
      setStatus('closed');
      setNotice(error instanceof Error ? error.message : '工作区连接已中断，请重新连接。');
    };

    async function sendInput(data: string) {
      input += data;
      if (!id || signal.aborted || sending) return;
      sending = true;
      try {
        while (input && !signal.aborted) {
          let end = Math.min(input.length, 32_768);
          if (end < input.length && /[\uD800-\uDBFF]/.test(input[end - 1])) end--;
          const chunk = input.slice(0, end);
          input = input.slice(end);
          await updateNativeAgent('input', { id, data: chunk, storeId }, signal);
        }
      } catch (error) { fail(error); }
      finally { sending = false; }
    }

    async function resize() {
      if (!id || signal.aborted || resizing || (size.cols === terminal.cols && size.rows === terminal.rows)) return;
      resizing = true;
      try {
        do {
          size = { cols: terminal.cols, rows: terminal.rows };
          await updateNativeAgent('resize', { id, ...size, storeId }, signal);
        } while (!signal.aborted && (size.cols !== terminal.cols || size.rows !== terminal.rows));
      } catch (error) { fail(error); }
      finally { resizing = false; }
    }

    terminal.onData(sendInput);
    terminal.onBinary(sendInput);
    terminal.onResize(() => void resize());
    terminal.onTitleChange(() => {
      initialized = true;
      if (!signal.aborted) setStatus('open');
    });
    terminal.attachCustomKeyEventHandler(() => initialized);
    const observer = new ResizeObserver(() => fit.fit());
    observer.observe(element);
    upload.current = async (files) => {
      if (!id || !files.length || signal.aborted) return;
      setUploading(true);
      const paths: string[] = [];
      const errors: string[] = [];
      for (const file of files) {
        try {
          if (file.size > 32 * 1024 * 1024) throw new Error('单个文件不能超过 32 MB。');
          paths.push((await uploadNativeFile(id, file, signal, storeId)).path);
        } catch (error) {
          if (signal.aborted) return;
          errors.push(`${file.name}：${error instanceof Error ? error.message : '上传失败。'}`);
        }
      }
      setUploading(false);
      setNotice([...paths.map((path) => `已上传 @${path}`), ...errors].join('　'));
      if (paths.length) terminal.paste(` ${paths.map((path) => `@${path}`).join(' ')} `);
      terminal.focus();
    };

    void streamNativeAgent({ ...size, modelId, thinkingLevel, storeId }, (event) => {
      if (event.type === 'ready') {
        id = event.id;
        void sendInput('');
        void resize();
      } else if (event.type === 'output') {
        terminal.write(event.data);
      } else {
        exitCode = event.code;
        id = undefined;
        initialized = false;
      }
    }, signal).then(() => {
      if (signal.aborted) return;
      cancel.abort();
      setStatus('closed');
      setUploading(false);
      setNotice(exitCode === 0 ? '工作区已退出。' : exitCode === undefined ? '工作区连接已中断。' : '工作区提前退出，请查看上方输出。');
    }).catch(fail);

    return () => {
      cancel.abort();
      upload.current = undefined;
      observer.disconnect();
      terminal.dispose();
    };
  }, [connection, modelId, thinkingLevel, storeId]);

  return (
    <dialog ref={dialog} className="native-workspace" aria-labelledby={title} onCancel={(event) => event.preventDefault()}>
      <header className="native-workspace-header">
        <h2 id={title}>原生工作区</h2>
        <div className="native-workspace-actions">
          <input ref={picker} type="file" multiple hidden onChange={(event) => {
            const files = Array.from(event.currentTarget.files ?? []);
            event.currentTarget.value = '';
            void upload.current?.(files);
          }} />
          {status === 'closed'
            ? <button type="button" className="button button-outline" onClick={() => {
              setNotice(''); setStatus('starting'); setUploading(false); setConnection((attempt) => attempt + 1);
            }}><RotateCcw size={15} aria-hidden="true" />重新连接</button>
            : <button type="button" className="button button-outline" disabled={status !== 'open' || uploading}
              onClick={() => picker.current?.click()}><Paperclip size={15} aria-hidden="true" />{uploading ? '上传中…' : '上传文件'}</button>}
          <button type="button" className="button button-outline" onClick={onClose}><X size={16} aria-hidden="true" />关闭</button>
        </div>
      </header>
      <div className="native-workspace-terminal" ref={mount} />
      <p className="native-workspace-status" role="status">{notice || (status === 'starting' ? '正在启动…' : '输入 / 查看命令。关闭后可用 /resume 恢复已保存的会话。')}</p>
    </dialog>
  );
}
