import type { DefaultTreeAdapterTypes } from 'parse5';
import { reportPresentation } from './reportPresentation';

export type LocalHtmlDocument = string | ((width: number) => string);

export const MAX_LOCAL_HTML_BYTES = 2 * 1024 * 1024;

const dataHeader = /^data:text\/html(?:;charset=utf-?8)?(;base64)?,/i;
const maxNodes = 20_000;
const maxDepth = 96;
const tags = new Set((
  'html head body style main article section aside nav header footer div span p h1 h2 h3 h4 h5 h6 ' +
  'address blockquote pre code samp kbd var b strong i em u small s del ins sub sup mark br wbr hr ' +
  'q cite abbr time ruby rt rp bdi bdo ul ol li dl dt dd table caption colgroup col thead tbody tfoot ' +
  'tr td th figure figcaption picture img a details summary'
).split(' '));
const attributes = new Set('class id lang dir title width height alt colspan rowspan scope start open'.split(' '));
const inlineRaster = /^data:image\/(?:png|jpeg|gif|webp|avif);base64,[a-z0-9+/]+={0,2}$/i;

// No network or executable content, even if a future allowlist change admits a new element.
const policy = "default-src 'none'; script-src 'none'; style-src 'unsafe-inline'; img-src data:; " +
  "connect-src 'none'; object-src 'none'; frame-src 'none'; base-uri 'none'; form-action 'none'";
const prologue = '<meta http-equiv="Content-Security-Policy" content="' + policy + '">' +
  '<meta name="referrer" content="no-referrer"><meta charset="utf-8">' +
  '<style>html{color-scheme:light;background:Canvas;color:CanvasText}body{overflow-wrap:anywhere}' +
  'img{max-width:100%;height:auto}pre{white-space:pre-wrap}</style>';

export function hasInlineHtml(value?: string | null): value is string {
  return typeof value === 'string' && dataHeader.test(value.slice(0, 64));
}

function readUtf8(bytes: Uint8Array): string {
  if (bytes.byteLength > MAX_LOCAL_HTML_BYTES) throw new Error('size');
  const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  if (!text.trim() || text.includes('\0')) throw new Error('content');
  return text;
}

export async function readLocalHtml(file: File): Promise<string> {
  if (!/\.html?$/i.test(file.name)) throw new Error('extension');
  if (file.size > MAX_LOCAL_HTML_BYTES) throw new Error('size');
  // The picker grants only this File. Never resolve names against workspace or OS paths.
  const bytes = await file.slice(0, MAX_LOCAL_HTML_BYTES + 1).arrayBuffer();
  return readUtf8(new Uint8Array(bytes));
}

export function readInlineHtml(value: string): string {
  const header = dataHeader.exec(value.slice(0, 64));
  if (!header) throw new Error('content');
  if (value.length - header[0].length > MAX_LOCAL_HTML_BYTES * 3) throw new Error('size');
  const payload = decodeURIComponent(value.slice(header[0].length));
  const limit = header[1] ? 4 * Math.ceil(MAX_LOCAL_HTML_BYTES / 3) : MAX_LOCAL_HTML_BYTES;
  if (payload.length > limit) throw new Error('size');
  const bytes = header[1]
    ? Uint8Array.from(atob(payload), char => char.charCodeAt(0))
    : new TextEncoder().encode(payload);
  const text = readUtf8(bytes);
  if (!/<(?:!doctype\s+html|[a-z][\w-]*)(?:\s|\/?>)/i.test(text)) throw new Error('content');
  return text;
}

function staticCss(value: string): boolean {
  // Check both the literal and comment-free forms before retaining any styles.
  const unsafe = /[<\\]|@(?:import|font-face|namespace|document)|(?:url|src|image|image-set|expression)\s*\(/i;
  return !unsafe.test(value) && !unsafe.test(value.replace(/\/\*[\s\S]*?(?:\*\/|$)/g, ''));
}

/** Parse without a browsing context, then serialize only passive HTML. No live DOM ever sees the input. */
export async function prepareLocalHtml(source: string): Promise<LocalHtmlDocument | undefined> {
  if (source.length > MAX_LOCAL_HTML_BYTES) throw new Error('size');
  let remaining = maxNodes;
  for (let i = source.indexOf('<'); i >= 0; i = source.indexOf('<', i + 1)) {
    if (--remaining < 0) throw new Error('complexity');
  }
  const { parse, parseFragment, serializeOuter, html } = await import('parse5');
  const document = parse(source, { scriptingEnabled: false });
  const root = document.childNodes.find(node => 'tagName' in node && node.tagName === 'html');
  if (!root || !('tagName' in root)) throw new Error('content');
  const head = root.childNodes.find(node => 'tagName' in node && node.tagName === 'head');
  if (!head || !('tagName' in head)) throw new Error('content');

  let readable = false;
  function sanitize(element: DefaultTreeAdapterTypes.Element, depth: number) {
    if (depth > maxDepth) throw new Error('complexity');
    element.attrs = element.attrs.filter(({ name, value, namespace, prefix }) => {
      if (namespace || prefix) return false;
      if (name === 'style') return staticCss(value);
      if (name === 'src') return element.tagName === 'img' && inlineRaster.test(value);
      return attributes.has(name);
    });
    if (element.tagName === 'img' && element.attrs.some(attr => attr.name === 'src' || attr.name === 'alt')) {
      readable = true;
    }
    element.childNodes = element.childNodes.filter(node => {
      if (node.nodeName === '#text' && 'value' in node) {
        if (element.tagName === 'style') return staticCss(node.value);
        if (node.value.trim()) readable = true;
        return true;
      }
      if (!('tagName' in node) || node.namespaceURI !== html.NS.HTML || !tags.has(node.tagName)) return false;
      sanitize(node, depth + 1);
      return true;
    });
  }
  sanitize(root, 0);
  if (!readable) return;
  // srcdoc inherits the embedder's CSP. An inline style in the document is
  // not evidence that the browser applied it, even if our own policy permits it.
  const presentation = reportPresentation(root);
  if (presentation) return presentation;
  head.childNodes.unshift(...parseFragment(prologue).childNodes);
  return '<!doctype html>' + serializeOuter(root);
}

export async function inertHtmlDocument(source: string): Promise<string | undefined> {
  const page = await prepareLocalHtml(source);
  return typeof page === 'function' ? page(640) : page;
}
