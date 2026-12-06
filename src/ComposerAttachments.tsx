import { Paperclip, X } from 'lucide-react';
import { useRef, type ClipboardEvent, type KeyboardEvent } from 'react';
import type { PiAttachment } from './piApi';

export function submitComposerOnEnter(event: KeyboardEvent<HTMLTextAreaElement>) {
  if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing && event.keyCode !== 229) {
    event.preventDefault();
    event.currentTarget.form?.requestSubmit();
  }
}

export function pasteComposerImages(event: ClipboardEvent<HTMLTextAreaElement>, onFiles: (files: File[]) => void, disabled = false) {
  if (disabled) return;
  const { files, items } = event.clipboardData;
  const images = Array.from(files).filter((file) => file.type.startsWith('image/'));
  if (!images.length) {
    for (const item of Array.from(items)) {
      if (item.kind !== 'file' || !item.type.startsWith('image/')) continue;
      const file = item.getAsFile();
      if (file) images.push(file);
    }
  }
  if (!images.length) return;
  event.preventDefault();
  onFiles(images);
}

export function ComposerUpload({ accept, disabled, onFiles }: {
  accept: string; disabled: boolean; onFiles: (files: File[]) => void;
}) {
  const picker = useRef<HTMLInputElement>(null);
  return <>
    <input type="file" hidden ref={picker} accept={accept} multiple onChange={(event) => {
      const files = [...(event.target.files ?? [])];
      event.target.value = '';
      onFiles(files);
    }} />
    <button type="button" className="text-button button-icon" disabled={disabled}
      aria-label="上传文件" title="上传文件" onClick={() => picker.current?.click()}>
      <Paperclip size={17} aria-hidden="true" />
    </button>
  </>;
}

export function ComposerAttachments({ files, onRemove, disabled, label = '待发送附件' }: {
  files: PiAttachment[]; onRemove: (index: number) => void; disabled?: boolean; label?: string;
}) {
  if (!files.length) return null;
  return <ul className="composer-attachments" aria-label={label}>
    {files.map((file, index) => <li key={`${file.name}-${index}`}>
      <span title={file.name}>{file.name}{'truncated' in file && file.truncated ? '（内容已截取）' : ''}</span>
      <button type="button" className="button button-icon" disabled={disabled} aria-label={`移除 ${file.name}`} onClick={() => onRemove(index)}>
        <X size={14} aria-hidden="true" />
      </button>
    </li>)}
  </ul>;
}
