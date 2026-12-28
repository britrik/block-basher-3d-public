/** The headers Cloudflare Pages would send for a path: every matching rule in order, `! Name` taking one away. */
export function headersFor(file, pathname) {
  const headers = {};
  let selected = false;
  for (const line of file.split(/\r?\n/)) {
    if (!line.trim() || line.trim().startsWith('#')) continue;
    if (!/^\s/.test(line)) {
      const pattern = line.trim().split('*').map(part => part.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*');
      selected = new RegExp(`^${pattern}$`).test(pathname);
      continue;
    }
    if (!selected) continue;
    const text = line.trim();
    if (text.startsWith('!')) {
      delete headers[text.slice(1).trim()];
      continue;
    }
    const colon = text.indexOf(':');
    const name = text.slice(0, colon).trim();
    const value = text.slice(colon + 1).trim();
    // As Pages does, a header set twice is joined rather than replaced.
    headers[name] = name in headers ? `${headers[name]}, ${value}` : value;
  }
  return headers;
}
