import { fromBufferPromise } from 'yauzl';
import { attachmentTextLimit, type DocumentFormat } from '../src/attachmentFormats';

const omitted = '\n\n[附件内容已截取。请仅依据已提供的部分，不要将其视为整份文件。]';
export class AttachmentError extends Error {}

export async function validateOfficeFile(bytes: Buffer, format: 'docx' | 'xlsx') {
  const archive = await fromBufferPromise(bytes);
  try {
    const expected = format === 'docx' ? 'word/document.xml' : 'xl/workbook.xml';
    let hasDocument = false;
    let size = 0;
    if (archive.entryCount > 5000) throw new AttachmentError('Office 文件包含过多项目，请拆分后再上传。');
    for await (const entry of archive.eachEntry()) {
      size += entry.uncompressedSize;
      if (size > 50 * 1024 * 1024) throw new AttachmentError('Office 文件解压后超过 50 MB，请拆分后再上传。');
      if (entry.isEncrypted()) throw new AttachmentError('请先解除文件密码再上传。');
      if (entry.fileName === expected) hasDocument = true;
    }
    if (!hasDocument) throw new AttachmentError(`文件内容与 .${format} 格式不符。`);
  } finally { archive.close(); }
}

export async function extractAttachment(bytes: Buffer, format: Exclude<DocumentFormat, 'xlsx'>) {
  const parts: string[] = [];
  const unreadPages: number[] = [];
  let used = 0;
  let truncated = false;
  let hasContent = false;
  const limit = attachmentTextLimit - Buffer.byteLength(omitted);
  function append(value: string) {
    const data = Buffer.from(value);
    const available = limit - used;
    if (data.length <= available) {
      parts.push(value);
      used += data.length;
      return true;
    }
    let end = available;
    while (end > 0 && (data[end] & 0xc0) === 0x80) end -= 1;
    parts.push(data.toString('utf8', 0, end));
    used = limit;
    truncated = true;
    return false;
  }

  if (format === 'pdf') {
    const { getDocumentProxy } = await import('unpdf');
    const pdf = await getDocumentProxy(Uint8Array.from(bytes), { stopAtErrors: true })
      .catch((error: Error) => { throw new AttachmentError(error.name === 'PasswordException' ? '请先解除 PDF 密码再上传。' : '无法读取 PDF，请检查文件能否正常打开。'); });
    try {
      for (let number = 1; number <= Math.min(pdf.numPages, 200); number += 1) {
        const page = await pdf.getPage(number);
        const { items } = await page.getTextContent();
        const text = items.map((item) => 'str' in item ? `${item.str}${item.hasEOL ? '\n' : ' '}` : '').join('').trim();
        page.cleanup();
        if (!text) { unreadPages.push(number); continue; }
        hasContent = true;
        if (!append(`${parts.length ? '\n\n' : ''}[第 ${number} 页]\n${text}`)) break;
      }
      if (pdf.numPages > 200) truncated = true;
    } finally { await pdf.loadingTask.destroy(); }
    if (!hasContent) throw new AttachmentError('PDF 中未提取到可读文字。扫描件请先转成可搜索的 PDF。');
  } else {
    await validateOfficeFile(bytes, format);
    const { default: mammoth } = await import('mammoth');
    const { value } = await mammoth.extractRawText({ buffer: bytes });
    const text = value.trim();
    hasContent = Boolean(text);
    append(text);
    if (!hasContent) throw new AttachmentError('文件中没有可读取的文字或单元格。');
  }
  return { text: parts.join('').trimEnd() + (truncated ? omitted : ''), truncated, unreadPages: unreadPages.length ? unreadPages : undefined };
}
