/** These are display candidates only. The linked host owns admission and readback. */
export type ReplyTarget =
  | { action: 'revealFile'; path: string }
  | { action: 'selectObject'; scene: string; object: string };

const device = /^(?:con|prn|aux|nul|clock\$|conin\$|conout\$|com[0-9¹²³]|lpt[0-9¹²³]) *(?:\.|$)/i;
const encoder = new TextEncoder();

// Never run a local path through URL, normalize, trim, or strip a line suffix first.
export function validFile(path: string): boolean {
  if (path.length > 1024 || !/^[A-Za-z]:[\\/]/.test(path) ||
      (path.includes('/') && path.includes('\\')) ||
      /[:<>"'|?*\p{C}]|[^\S ]/u.test(path.slice(2)) ||
      /%[\da-f]{2}|…/i.test(path) || encoder.encode(path).length > 1024) return false;
  return path.slice(3).split(/[\\/]/).every(part =>
    !!part && !/^\s|[.\s]$/.test(part) && !device.test(part));
}

export function pathKey(path: string): string {
  return path.replace(/\\/g, '/').toLowerCase();
}

export function mayaScene(path: string): boolean {
  return validFile(path) && /[^\\/]\.m[ab]$/i.test(path);
}

export function mayaObject(value: string): boolean {
  if (!value || value.length > 256) return false;
  const nodes = value.startsWith('|') ? value.slice(1).split('|') : [value];
  return nodes.every(node => node.split(':').every(part => /^[A-Za-z_][A-Za-z0-9_]*$/.test(part)));
}

function decode(value: string) {
  try { return decodeURIComponent(value); } catch { return ''; }
}

/** Decode URI destinations once. Backtick paths are already native file names. */
export function fileDestination(raw: string, markdown = false): string | undefined {
  const uri = /^file:\/\/\/[A-Za-z]:\//i.test(raw);
  if (!uri && !/^[A-Za-z]:[\\/]/.test(raw)) return;
  if ((uri || markdown) && /[?#]/.test(raw)) return;
  const path = uri ? decode(raw.slice(8)) : markdown ? decode(raw) : raw;
  return validFile(path) ? path : undefined;
}

export function mayaDestination(raw: string) {
  const match = /^dcc:\/\/maya\/(?:select|node|object)\/([^/?#]+)(?:\?scene=([^&#?]+))?$/i.exec(raw);
  if (!match) return;
  const object = decode(match[1]);
  const scene = match[2] === undefined ? undefined : decode(match[2]);
  if (mayaObject(object) && (scene === undefined || mayaScene(scene))) return { object, scene };
}
