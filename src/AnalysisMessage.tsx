import createDOMPurify from 'dompurify';
import { Marked, Renderer } from 'marked';
import markedCjkFriendly from 'marked-cjk-friendly';
import { memo } from 'react';
import type { Message } from './analysisTasks';
import { analysisMessageText } from './analysisCopy';

const markdown = new Marked({ gfm: true, breaks: true }, markedCjkFriendly(), {
  renderer: {
    html: () => '',
    image({ text }) {
      return this.parser.parseInline([{ type: 'text', raw: text, text }]);
    },
    heading({ depth, tokens }) {
      const level = Math.min(depth + 2, 6);
      return `<h${level}>${this.parser.parseInline(tokens)}</h${level}>`;
    },
    table(token) {
      return `<div class="message-table" role="region" aria-label="回复中的表格" tabindex="0">${Renderer.prototype.table.call(this, token)}</div>`;
    },
  },
});

const sanitizer = createDOMPurify(window);
sanitizer.addHook('afterSanitizeAttributes', (element) => {
  if (element.tagName === 'A' && element.hasAttribute('href')) {
    element.setAttribute('target', '_blank');
    element.setAttribute('rel', 'noopener noreferrer');
  }
  if (element.tagName === 'PRE') {
    element.setAttribute('tabindex', '0');
    element.setAttribute('aria-label', '代码块');
  }
  if (element.tagName === 'TH') element.setAttribute('scope', 'col');
});

function renderMarkdown(text: string) {
  try {
    return sanitizer.sanitize(markdown.parse(text, { async: false }), {
      ALLOWED_TAGS: ['a', 'blockquote', 'br', 'code', 'del', 'div', 'em', 'h3', 'h4', 'h5', 'h6', 'hr', 'input', 'li', 'ol', 'p', 'pre', 'strong', 'table', 'tbody', 'td', 'th', 'thead', 'tr', 'ul'],
      ALLOWED_ATTR: ['align', 'checked', 'class', 'disabled', 'href', 'role', 'start', 'tabindex', 'title', 'type'],
      ADD_URI_SAFE_ATTR: ['align', 'start', 'tabindex', 'type'],
      ALLOWED_URI_REGEXP: /^https?:\/\//i,
      ALLOW_DATA_ATTR: false,
    });
  } catch {
    return null;
  }
}

export const MarkdownContent = memo(function MarkdownContent({ text }: { text: string }) {
  const html = renderMarkdown(text);
  return html === null ? <p>{text}</p> : <div className="message-markdown" dangerouslySetInnerHTML={{ __html: html }} />;
});

export const AnalysisMessage = memo(function AnalysisMessage({ author, text, live = false }: Message & { live?: boolean }) {
  if (!text) return null;
  const visibleText = author === 'assistant' ? analysisMessageText(text) : text;
  const html = author === 'assistant' ? renderMarkdown(visibleText) : null;
  return (
    <div className={`message message-${author}`} aria-live={live ? 'off' : undefined}>
      <span className="message-author">{author === 'assistant' ? '小店参谋' : '店主'}</span>
      {html === null ? <p className="message-text">{visibleText}</p> : <div className="message-markdown" dangerouslySetInnerHTML={{ __html: html }} />}
    </div>
  );
});
