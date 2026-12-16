// Minimal glob matching on '/'-separated relative paths: `*` and `?` stay inside one path
// segment, `**` crosses segments (`**/` also matches zero directories). Nothing else is special.
const cache = new Map();

export function globToRegExp(glob) {
  let re = cache.get(glob);
  if (re) return re;
  let src = '';
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === '*') {
      if (glob[i + 1] === '*') {
        if (glob[i + 2] === '/') {
          src += '(?:.*/)?';
          i += 2;
        } else {
          src += '.*';
          i += 1;
        }
      } else src += '[^/]*';
    } else if (c === '?') src += '[^/]';
    else src += c.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  re = new RegExp(`^${src}$`);
  cache.set(glob, re);
  return re;
}

export function matchGlob(glob, relPath) {
  return globToRegExp(glob).test(relPath);
}
