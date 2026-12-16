// Pure checks behind tools/audit-i18n.mjs.

/** Keys present in only one of the two tables. */
export function compareKeys(ko, en) {
  const k = new Set(ko);
  const e = new Set(en);
  return { missingInEn: ko.filter((x) => !e.has(x)), missingInKo: en.filter((x) => !k.has(x)) };
}

const lineOf = (source, index) => source.slice(0, index).split('\n').length;

/** `t('key')` / `t("key")` literals with their line numbers. */
export function extractTCalls(source) {
  const out = [];
  for (const m of source.matchAll(/(?<![\w$.])t\(\s*(['"])([^'"\n]+)\1/g)) out.push({ key: m[2], line: lineOf(source, m.index) });
  return out;
}

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Keys never referenced as a quoted literal (or a matching `${}` template) in any of `sources`. */
export function findUnusedKeys(keys, sources) {
  const joined = sources.join('\n');
  const patterns = [];
  for (const m of joined.matchAll(/`([^`]*\$\{[^`]*)`/g)) {
    const parts = m[1].split(/\$\{[^}]*\}/).map(escapeRe);
    patterns.push(new RegExp(`^${parts.join('[^.]+')}$`));
  }
  return keys.filter((key) => {
    if (joined.includes(`'${key}'`) || joined.includes(`"${key}"`) || joined.includes(`\`${key}\``)) return false;
    return !patterns.some((p) => p.test(key));
  });
}

const LETTERS = /[A-Za-zㄱ-ㆎ가-힣]/;
const WATCHED_ATTRS = new Set(['title', 'aria-label', 'aria-description', 'aria-valuetext', 'placeholder', 'alt']);
const JSX_PREV = new Set(['(', ',', '=', ':', '?', '&', '|', '{', '}', ';', '[', '>', '!', '+']);
const isIdent = (c) => c !== undefined && /[\w$]/.test(c);

/**
 * Finds user-visible literals that bypass t(): JSX text nodes and string-literal title / aria-label /
 * placeholder / alt attributes containing letters. A small JSX-aware scanner (no parser dependency).
 * A line (or the one before it) containing `i18n-ignore` is skipped.
 */
export function findUntranslatedText(source) {
  const findings = [];
  const n = source.length;
  const lines = source.split('\n');
  const ignored = (line) => /i18n-ignore/.test(lines[line - 1] ?? '') || /i18n-ignore/.test(lines[line - 2] ?? '');
  const report = (index, text, kind) => {
    const line = lineOf(source, index);
    if (!ignored(line)) findings.push({ line, text, kind });
  };

  let i = 0;

  function skipString(q) {
    i++;
    while (i < n && source[i] !== q) i += source[i] === '\\' ? 2 : 1;
    i++;
  }

  function skipTemplate() {
    i++;
    while (i < n && source[i] !== '`') {
      if (source[i] === '\\') i += 2;
      else if (source[i] === '$' && source[i + 1] === '{') {
        i += 2;
        parseCode(true);
      } else i++;
    }
    i++;
  }

  function prevSignificant() {
    let j = i - 1;
    while (j >= 0 && /\s/.test(source[j])) j--;
    if (j < 0) return { ch: undefined, word: '' };
    let k = j;
    while (k >= 0 && isIdent(source[k])) k--;
    return { ch: source[j], word: source.slice(k + 1, j + 1) };
  }

  function startsJsx() {
    const next = source[i + 1];
    if (!(next === '>' || (next !== undefined && /[A-Za-z_$]/.test(next)))) return false;
    const { ch, word } = prevSignificant();
    if (ch === undefined) return true;
    if (word === 'return' || word === 'default' || word === 'yield') return true;
    return JSX_PREV.has(ch) && !isIdent(ch);
  }

  /** Scans JS until the closing `}` when `untilBrace`, else to the end of input. */
  function parseCode(untilBrace) {
    let depth = 0;
    while (i < n) {
      const c = source[i];
      if (c === '/' && source[i + 1] === '/') {
        while (i < n && source[i] !== '\n') i++;
      } else if (c === '/' && source[i + 1] === '*') {
        const end = source.indexOf('*/', i + 2);
        i = end < 0 ? n : end + 2;
      } else if (c === '"' || c === "'") skipString(c);
      else if (c === '`') skipTemplate();
      else if (c === '{') {
        depth++;
        i++;
      } else if (c === '}') {
        if (depth === 0 && untilBrace) {
          i++;
          return;
        }
        depth = Math.max(0, depth - 1);
        i++;
      } else if (c === '<' && startsJsx()) parseElement();
      else i++;
    }
  }

  function parseElement() {
    i++; // '<'
    if (source[i] === '/') {
      // stray closing tag; skip it
      while (i < n && source[i] !== '>') i++;
      i++;
      return;
    }
    while (i < n && /[\w$.:-]/.test(source[i])) i++; // tag name (empty for a fragment)
    // attributes
    for (;;) {
      while (i < n && /\s/.test(source[i])) i++;
      if (i >= n) return;
      if (source[i] === '/' && source[i + 1] === '>') {
        i += 2;
        return;
      }
      if (source[i] === '>') {
        i++;
        break;
      }
      if (source[i] === '{') {
        i++;
        parseCode(true); // spread attribute
        continue;
      }
      const start = i;
      while (i < n && /[\w$:.-]/.test(source[i])) i++;
      if (i === start) {
        i++;
        continue;
      }
      const name = source.slice(start, i);
      while (i < n && /\s/.test(source[i])) i++;
      if (source[i] !== '=') continue;
      i++;
      while (i < n && /\s/.test(source[i])) i++;
      if (source[i] === '"' || source[i] === "'") {
        const q = source[i];
        const at = i;
        skipString(q);
        const value = source.slice(at + 1, i - 1);
        if (WATCHED_ATTRS.has(name) && LETTERS.test(value)) report(at, value.trim(), 'attribute');
      } else if (source[i] === '{') {
        i++;
        parseCode(true);
      }
    }
    // children
    let textStart = i;
    const flush = (end) => {
      const text = source.slice(textStart, end);
      if (LETTERS.test(text)) {
        const lead = text.length - text.trimStart().length;
        report(textStart + lead, text.trim().replace(/\s+/g, ' '), 'text');
      }
    };
    while (i < n) {
      const c = source[i];
      if (c === '<') {
        flush(i);
        if (source[i + 1] === '/') {
          while (i < n && source[i] !== '>') i++;
          i++;
          return;
        }
        parseElement();
        textStart = i;
      } else if (c === '{') {
        flush(i);
        i++;
        parseCode(true);
        textStart = i;
      } else i++;
    }
  }

  parseCode(false);
  return findings;
}
