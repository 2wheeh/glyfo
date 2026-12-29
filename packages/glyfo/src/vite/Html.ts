const RAW_TEXT_ELEMENTS = new Set(['script', 'style', 'title', 'textarea']);
const CLOSING_STYLE_TAG_RE = /<\/style(?=[\s/>]|$)/i;

export type HeadInjection =
  | {
      readonly kind: 'stylesheet';
      readonly href: string;
      readonly preloads?: readonly string[];
      readonly cspNonce?: string;
    }
  | {
      readonly kind: 'style';
      readonly css: string;
      readonly preloads?: readonly string[];
      readonly dev?: boolean;
      readonly cspNonce?: string;
    };

function escapeAttr(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('"', '&quot;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');
}

function findTagEnd(html: string, start: number): number {
  let quote: string | null = null;
  for (let i = start; i < html.length; i += 1) {
    const ch = html.charAt(i);
    if (quote !== null) {
      if (ch === quote) {
        quote = null;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === '>') {
      return i;
    }
  }
  return html.length - 1;
}

function findRawTextEnd(html: string, start: number, tagName: string): number {
  const needle = `</${tagName}`;
  const lower = html.toLowerCase();
  let cursor = start;
  for (;;) {
    const idx = lower.indexOf(needle, cursor);
    if (idx === -1) {
      return html.length;
    }
    const after = html.charAt(idx + needle.length);
    if (after === '' || /[\s/>]/.test(after)) {
      return findTagEnd(html, idx + needle.length) + 1;
    }
    cursor = idx + needle.length;
  }
}

function findHeadInsertIndex(html: string): number {
  const n = html.length;
  let i = 0;
  let bodyStart = -1;
  let headOpenEnd = -1;
  let htmlOpenEnd = -1;
  let doctypeEnd = -1;

  while (i < n) {
    const lt = html.indexOf('<', i);
    if (lt === -1) {
      break;
    }

    if (html.startsWith('<!--', lt)) {
      const end = html.indexOf('-->', lt + 4);
      i = end === -1 ? n : end + 3;
      continue;
    }

    if (html.startsWith('<![CDATA[', lt)) {
      const end = html.indexOf(']]>', lt + 9);
      i = end === -1 ? n : end + 3;
      continue;
    }

    if (html.startsWith('<?', lt)) {
      const end = html.indexOf('?>', lt + 2);
      i = end === -1 ? n : end + 2;
      continue;
    }

    if (html.startsWith('<!', lt)) {
      const end = html.indexOf('>', lt + 2);
      const next = end === -1 ? n : end + 1;
      if (doctypeEnd === -1 && /^<!doctype\b/i.test(html.slice(lt, next))) {
        doctypeEnd = next;
      }
      i = next;
      continue;
    }

    const isClose = html.charAt(lt + 1) === '/';
    const nameStart = isClose ? lt + 2 : lt + 1;
    let nameEnd = nameStart;
    while (nameEnd < n && /[A-Za-z0-9:-]/.test(html.charAt(nameEnd))) {
      nameEnd += 1;
    }
    if (nameEnd === nameStart) {
      i = lt + 1;
      continue;
    }

    const tagName = html.slice(nameStart, nameEnd).toLowerCase();
    const tagEnd = findTagEnd(html, nameEnd);
    const next = tagEnd + 1;

    if (isClose) {
      if (tagName === 'head') {
        return lt;
      }
      i = next;
      continue;
    }

    if (tagName === 'head' && headOpenEnd === -1) {
      headOpenEnd = next;
    } else if (tagName === 'body' && bodyStart === -1) {
      bodyStart = lt;
    } else if (tagName === 'html' && htmlOpenEnd === -1) {
      htmlOpenEnd = next;
    }

    if (RAW_TEXT_ELEMENTS.has(tagName)) {
      i = findRawTextEnd(html, next, tagName);
      continue;
    }

    i = next;
  }

  if (bodyStart !== -1) {
    return bodyStart;
  }
  if (headOpenEnd !== -1) {
    return headOpenEnd;
  }
  if (htmlOpenEnd !== -1) {
    return htmlOpenEnd;
  }
  if (doctypeEnd !== -1) {
    return doctypeEnd;
  }
  return 0;
}

function formatNonceAttr(cspNonce: string | undefined): string {
  return cspNonce !== undefined && cspNonce.length > 0 ? ` nonce="${escapeAttr(cspNonce)}"` : '';
}

function renderPreloadTags(preloads: readonly string[] | undefined): string {
  if (preloads === undefined || preloads.length === 0) {
    return '';
  }
  const seen = new Set<string>();
  const tags: string[] = [];
  for (const href of preloads) {
    if (!seen.has(href)) {
      seen.add(href);
      tags.push(
        `    <link rel="preload" as="font" type="font/woff2" crossorigin href="${escapeAttr(href)}">\n`,
      );
    }
  }
  return tags.join('');
}

export function injectHead(html: string, target: HeadInjection): string {
  const preloadMarkup = renderPreloadTags(target.preloads);
  const nonceAttr = formatNonceAttr(target.cspNonce);
  let bodyMarkup: string;

  if (target.kind === 'stylesheet') {
    bodyMarkup = `    <link rel="stylesheet" crossorigin${nonceAttr} href="${escapeAttr(target.href)}">\n`;
  } else {
    if (CLOSING_STYLE_TAG_RE.test(target.css)) {
      throw new Error('[glyfo] Generated inline CSS contains an unsafe </style> closing sequence.');
    }
    const marker = target.dev === true ? 'data-glyfo-dev' : 'data-glyfo';
    bodyMarkup = `    <style ${marker}${nonceAttr}>\n${target.css}</style>\n`;
  }

  const pos = findHeadInsertIndex(html);
  return `${html.slice(0, pos)}${preloadMarkup}${bodyMarkup}${html.slice(pos)}`;
}
