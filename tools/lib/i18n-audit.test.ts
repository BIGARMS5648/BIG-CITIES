import { describe, expect, test } from 'vitest';
import { compareKeys, extractTCalls, findUnusedKeys, findUntranslatedText } from './i18n-audit.mjs';

describe('compareKeys', () => {
  test('reports keys missing on either side', () => {
    expect(compareKeys(['a', 'b'], ['b', 'c'])).toEqual({ missingInEn: ['a'], missingInKo: ['c'] });
    expect(compareKeys(['a'], ['a'])).toEqual({ missingInEn: [], missingInKo: [] });
  });
});

describe('extractTCalls', () => {
  test('finds single- and double-quoted literals with line numbers, ignores look-alikes', () => {
    const src = ["const a = t('x.one');", 'const b = t( "x.two", { n: 1 });', 'const c = great(\'x.no\');', 'const d = t(key);'].join('\n');
    expect(extractTCalls(src)).toEqual([
      { key: 'x.one', line: 1 },
      { key: 'x.two', line: 2 },
    ]);
  });
});

describe('findUnusedKeys', () => {
  test('a key counts as used when its quoted literal appears in any source', () => {
    expect(findUnusedKeys(['a.b', 'c.d', 'e.f'], ["t('a.b')", "{ labelKey: \"c.d\" }"])).toEqual(['e.f']);
  });
  test('template literals with interpolation mark every matching key as used', () => {
    expect(findUnusedKeys(['map.bay.name', 'map.bay.desc', 'x.y'], ['t(`map.${id}.name`)'])).toEqual(['map.bay.desc', 'x.y']);
  });
});

describe('findUntranslatedText', () => {
  const find = (s: string) => findUntranslatedText(s).map((f) => `${f.line}:${f.kind}:${f.text}`);

  test('flags JSX text with Latin or Hangul letters', () => {
    expect(find('const a = <div>Hello</div>;')).toEqual(['1:text:Hello']);
    expect(find('const a = <p>\n  안녕 {n}\n</p>;')).toEqual(['2:text:안녕']);
  });

  test('text after an expression container is found too', () => {
    expect(find('const a = <p>{n} items</p>;')).toEqual(['1:text:items']);
  });

  test('allows expressions, numbers, symbols and whitespace', () => {
    expect(find('const a = <p>{t("x")}</p>;')).toEqual([]);
    expect(find('const a = <p> 1,200 </p>;')).toEqual([]);
    expect(find('const a = <p>₵ — ×</p>;')).toEqual([]);
  });

  test('flags literal title, aria-label, placeholder and alt attributes only when they contain letters', () => {
    expect(find('const a = <b title="Close" aria-label=\'닫기\' placeholder="x" alt="">y</b>;')).toEqual([
      '1:attribute:Close',
      '1:attribute:닫기',
      '1:attribute:x',
      '1:text:y',
    ]);
    expect(find('const a = <b title={t("k")} aria-label="123" />;')).toEqual([]);
  });

  test('does not confuse generics, comparisons or strings with JSX', () => {
    const src = [
      'const m = new Map<string, Array<number>>();',
      'const ok = a < b && c > d;',
      "const s = '<div>text</div>';",
      'const f = useRef<HTMLDivElement>(null);',
      '// <p>comment text</p>',
      'const g = (x: number) => x > 0 ? "yes" : "no";',
    ].join('\n');
    expect(find(src)).toEqual([]);
  });

  test('nested JSX inside expressions and attributes is scanned', () => {
    expect(find('const a = <ul>{xs.map((x) => <li>Row</li>)}</ul>;')).toEqual(['1:text:Row']);
    expect(find('const a = <C icon={<i>Hi</i>} />;')).toEqual(['1:text:Hi']);
    expect(find('const a = <>{cond && <b>Yes</b>}</>;')).toEqual(['1:text:Yes']);
  });

  test('template literals with interpolation do not derail the scanner', () => {
    expect(find('const a = <p class={`a ${b ? <i>Q</i> : ""} c`}>Z</p>;')).toEqual(['1:text:Q', '1:text:Z']);
  });

  test('an i18n-ignore marker on the same or the previous line suppresses a finding', () => {
    expect(find('const a = <p>Ok</p>; // i18n-ignore')).toEqual([]);
    expect(find('// i18n-ignore\nconst a = <p>Ok</p>;')).toEqual([]);
  });
});
