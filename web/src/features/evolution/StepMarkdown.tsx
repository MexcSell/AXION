import { Fragment, type ReactNode } from 'react';

/**
 * Evolution step 15 (Task 11): a small, safe markdown renderer for a step's design (S15-R3). It builds React nodes (never HTML strings, so
 * nothing in a design can inject markup): headings, paragraphs, bullet and numbered lists, block quotes, fenced code, rules, pipe tables and
 * the inline code, bold, italic and http(s) links. Anything else is plain text.
 */

const SAFE_URL = /^https?:\/\/[^\s<>"']+$/i;

/** Inline spans: `code`, **bold**, *italic*, [text](https://url). Unmatched markers stay as text. */
export function inline(text: string, keyBase = 'i'): ReactNode[] {
  const out: ReactNode[] = [];
  const re = /(`[^`\n]+`)|(\*\*[^*\n]+\*\*)|(\*[^*\n]+\*)|(\[[^\]\n]+\]\([^)\s]+\))/g;
  let last = 0, m: RegExpExecArray | null, i = 0;
  while ((m = re.exec(text))) {
    if (m.index > last) out.push(text.slice(last, m.index));
    const t = m[0], key = `${keyBase}${i++}`;
    if (m[1]) out.push(<code key={key}>{t.slice(1, -1)}</code>);
    else if (m[2]) out.push(<strong key={key}>{inline(t.slice(2, -2), key + 'b')}</strong>);
    else if (m[3]) out.push(<em key={key}>{inline(t.slice(1, -1), key + 'e')}</em>);
    else {
      const lm = /^\[([^\]]+)\]\(([^)]+)\)$/.exec(t);
      if (lm && SAFE_URL.test(lm[2])) out.push(<a key={key} href={lm[2]} target="_blank" rel="noopener noreferrer">{lm[1]}</a>);
      else out.push(t);
    }
    last = m.index + t.length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

const isTableSep = (l: string) => /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(l) && l.includes('|');
const cells = (l: string) => l.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((c) => c.trim());

/** The blocks of a markdown text, as React nodes. */
export function StepMarkdown({ text }: { text: string }) {
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  const nodes: ReactNode[] = [];
  let i = 0, k = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) { i++; continue; }
    const fence = /^\s*```/.exec(line);
    if (fence) {
      const body: string[] = [];
      i++;
      while (i < lines.length && !/^\s*```/.test(lines[i])) body.push(lines[i++]);
      i++;
      nodes.push(<pre key={k++}><code>{body.join('\n')}</code></pre>);
      continue;
    }
    const h = /^(#{1,4})\s+(.*)$/.exec(line);
    if (h) {
      const L = h[1].length;
      const kids = inline(h[2], `h${k}`);
      nodes.push(L === 1 ? <h3 key={k++}>{kids}</h3> : L === 2 ? <h4 key={k++}>{kids}</h4> : <h5 key={k++}>{kids}</h5>);
      i++;
      continue;
    }
    if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) { nodes.push(<hr key={k++} />); i++; continue; }
    if (line.includes('|') && i + 1 < lines.length && isTableSep(lines[i + 1])) {
      const head = cells(line);
      i += 2;
      const rows: string[][] = [];
      while (i < lines.length && lines[i].includes('|') && lines[i].trim()) rows.push(cells(lines[i++]));
      nodes.push(
        <div className="stp-md-table" key={k++}><table className="table"><thead><tr>{head.map((c, j) => <th key={j} scope="col">{inline(c, `t${j}`)}</th>)}</tr></thead>
          <tbody>{rows.map((r, a) => <tr key={a}>{head.map((_, j) => <td key={j}>{inline(r[j] ?? '', `t${a}-${j}`)}</td>)}</tr>)}</tbody></table></div>,
      );
      continue;
    }
    if (/^\s*>/.test(line)) {
      const body: string[] = [];
      while (i < lines.length && /^\s*>/.test(lines[i])) body.push(lines[i++].replace(/^\s*>\s?/, ''));
      nodes.push(<blockquote key={k++}>{inline(body.join(' '), `q${k}`)}</blockquote>);
      continue;
    }
    const li = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/.exec(line);
    if (li) {
      const ordered = /\d/.test(li[2]);
      const items: { depth: number; text: string }[] = [];
      while (i < lines.length) {
        const m = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/.exec(lines[i]);
        if (m) { items.push({ depth: Math.min(2, Math.floor(m[1].replace(/\t/g, '  ').length / 2)), text: m[3] }); i++; }
        else if (lines[i].trim() && /^\s{2,}\S/.test(lines[i]) && items.length) { items[items.length - 1].text += ' ' + lines[i].trim(); i++; }
        else break;
      }
      const List = ordered ? 'ol' : 'ul';
      nodes.push(<List key={k++}>{items.map((it, j) => <li key={j} style={it.depth ? { marginLeft: it.depth * 14 } : undefined}>{inline(it.text, `l${j}`)}</li>)}</List>);
      continue;
    }
    const para: string[] = [];
    while (i < lines.length && lines[i].trim() && !/^\s*```|^#{1,4}\s|^\s*>|^\s*([-*+]|\d+[.)])\s/.test(lines[i])) para.push(lines[i++].trim());
    if (!para.length) { para.push(line.trim()); i++; }
    nodes.push(<p key={k++}>{inline(para.join(' '), `p${k}`)}</p>);
  }
  return <div className="stp-md">{nodes.map((n, j) => <Fragment key={j}>{n}</Fragment>)}</div>;
}
