import stringWidth from 'string-width';

/** Markdown 渲染的样式（映射到 Ink Text 属性） */
export interface MdStyle {
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  dim?: boolean;
  color?: string;
}

export interface MdSpan {
  text: string;
  style: MdStyle;
}

/** 已完成换行、恰好占一行的 span 列表 */
export type MdLine = MdSpan[];

/** 检测文本是否包含 Markdown 语法（无语法时走纯文本快速路径，保持原有逐行行为） */
export function hasMarkdownSyntax(text: string): boolean {
  if (!text) return false;
  const sample = text.length > 4000 ? text.slice(0, 4000) : text;
  if (/(^|\n)\s{0,3}(#{1,6}\s|`{3,}|~{3,})/.test(sample)) return true;
  if (/(^|\n)\s{0,3}>\s?/.test(sample)) return true;
  if (/(^|\n)\s*([-*+]|\d+[.)])\s+/.test(sample)) return true;
  if (/(^|\n)\s*([-*_])(?:\s*\2){2,}\s*(\n|$)/.test(sample)) return true;
  if (/(^|\n)\s*\|.*\|\s*(\n|$)/.test(sample)) return true;
  if (/\*\*[^*\n]+\*\*|__[^_\n]+__|`[^`\n]+`|\[[^\]\n]+\]\([^)\n]+\)/.test(sample)) return true;
  return false;
}

function sameStyle(a: MdStyle, b: MdStyle): boolean {
  return (
    Boolean(a.bold) === Boolean(b.bold) &&
    Boolean(a.italic) === Boolean(b.italic) &&
    Boolean(a.underline) === Boolean(b.underline) &&
    Boolean(a.dim) === Boolean(b.dim) &&
    a.color === b.color
  );
}

function pushSpan(out: MdSpan[], text: string, style: MdStyle): void {
  if (!text) return;
  const last = out[out.length - 1];
  if (last && sameStyle(last.style, style)) last.text += text;
  else out.push({ text, style: { ...style } });
}

function mergeStyle(base: MdStyle, extra: MdStyle): MdStyle {
  return { ...base, ...extra };
}

function findClosingDouble(text: string, from: number, ch: string): number {
  for (let i = from; i < text.length - 1; i++) {
    if (text[i] === '\\') {
      i++;
      continue;
    }
    if (text[i] === ch && text[i + 1] === ch) return i;
  }
  return -1;
}

function findClosingSingle(text: string, from: number, ch: string): number {
  for (let i = from; i < text.length; i++) {
    if (text[i] === '\\') {
      i++;
      continue;
    }
    if (text[i] !== ch) continue;
    if (text[i + 1] === ch) {
      i++;
      continue;
    }
    const next = text[i + 1] ?? '';
    if (ch === '_' && /[A-Za-z0-9]/.test(next)) continue;
    return i;
  }
  return -1;
}

function findClosingBracket(text: string, open: number): number {
  let depth = 0;
  for (let i = open; i < text.length; i++) {
    if (text[i] === '\\') {
      i++;
      continue;
    }
    if (text[i] === '[') depth++;
    else if (text[i] === ']') {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

/** 行内解析：**粗体**、*斜体*、`代码`、[链接](url)、![图](url)、反斜杠转义；不解析删除线 */
export function parseInline(text: string, base: MdStyle = {}, out: MdSpan[] = []): MdSpan[] {
  let buf = '';
  const flush = (): void => {
    if (buf) {
      pushSpan(out, buf, base);
      buf = '';
    }
  };
  let i = 0;
  while (i < text.length) {
    const ch = text[i]!;
    if (ch === '\\' && i + 1 < text.length && /[\\`*_{}[\]()#+\-.!>~|]/.test(text[i + 1]!)) {
      buf += text[i + 1]!;
      i += 2;
      continue;
    }
    if (ch === '`') {
      const m = /^(`+)/.exec(text.slice(i));
      const ticks = m?.[1] ?? '`';
      const close = text.indexOf(ticks, i + ticks.length);
      if (close !== -1) {
        flush();
        let code = text.slice(i + ticks.length, close);
        if (code.startsWith(' ') && code.endsWith(' ') && code.trim().length > 0) code = code.slice(1, -1);
        pushSpan(out, code, mergeStyle(base, { color: 'yellow' }));
        i = close + ticks.length;
        continue;
      }
    }
    if (ch === '[' || (ch === '!' && text[i + 1] === '[')) {
      const image = ch === '!';
      const open = image ? i + 1 : i;
      const closeBracket = findClosingBracket(text, open);
      if (closeBracket !== -1 && text[closeBracket + 1] === '(') {
        const closeParen = text.indexOf(')', closeBracket + 2);
        if (closeParen !== -1) {
          const label = text.slice(open + 1, closeBracket);
          const href = text.slice(closeBracket + 2, closeParen).trim();
          flush();
          if (image) {
            pushSpan(out, label || href, base);
          } else {
            const inner = parseInline(label || href, mergeStyle(base, { underline: true, color: 'cyan' }));
            for (const sp of inner) pushSpan(out, sp.text, sp.style);
          }
          i = closeParen + 1;
          continue;
        }
      }
    }
    if ((ch === '*' || ch === '_') && text[i + 1] === ch) {
      const close = findClosingDouble(text, i + 2, ch);
      if (close !== -1) {
        flush();
        const inner = parseInline(text.slice(i + 2, close), mergeStyle(base, { bold: true }));
        for (const sp of inner) pushSpan(out, sp.text, sp.style);
        i = close + 2;
        continue;
      }
    }
    if (ch === '*' || ch === '_') {
      const prev = i > 0 ? text[i - 1]! : '';
      const next = text[i + 1] ?? '';
      const canOpen = next !== '' && !/\s/.test(next) && (ch === '*' || !/[A-Za-z0-9]/.test(prev));
      if (canOpen) {
        const close = findClosingSingle(text, i + 1, ch);
        if (close > i + 1) {
          flush();
          const inner = parseInline(text.slice(i + 1, close), mergeStyle(base, { italic: true }));
          for (const sp of inner) pushSpan(out, sp.text, sp.style);
          i = close + 1;
          continue;
        }
      }
    }
    buf += ch;
    i++;
  }
  flush();
  return out;
}

interface Cell {
  ch: string;
  w: number;
  style: MdStyle;
}

function spansToCells(spans: MdSpan[]): Cell[] {
  const cells: Cell[] = [];
  for (const span of spans) {
    for (const ch of Array.from(span.text)) {
      const w = stringWidth(ch);
      cells.push({ ch, w: Math.max(w, 0), style: span.style });
    }
  }
  return cells;
}

function cellsToSpans(cells: Cell[], start: number, end: number): MdSpan[] {
  const out: MdSpan[] = [];
  for (let i = start; i < end; i++) pushSpan(out, cells[i]!.ch, cells[i]!.style);
  return out;
}

function spansWidth(spans: MdSpan[]): number {
  return spans.reduce((sum, s) => sum + stringWidth(s.text), 0);
}

/** 按终端显示宽度对带样式的 span 换行（支持悬挂缩进前缀与硬换行） */
export function wrapMdSpans(
  spans: MdSpan[],
  columns: number,
  continuationPrefix: MdSpan[] = [],
  hard = false,
  noBreakBefore = 0,
): MdLine[] {
  const width = Math.max(1, columns);
  const cells = spansToCells(spans);
  if (cells.length === 0) return [[]];
  const lines: MdLine[] = [];
  const contWidth = spansWidth(continuationPrefix);
  let pos = 0;
  let first = true;
  while (pos < cells.length) {
    const prefix: MdSpan[] = first ? [] : continuationPrefix;
    const limit = Math.max(1, width - (first ? 0 : contWidth));
    let end = pos;
    let w = 0;
    let lastBreak = -1;
    while (end < cells.length) {
      const cw = cells[end]!.w;
      if (w + cw > limit) break;
      w += cw;
      if (cells[end]!.ch === ' ' && !(first && end < noBreakBefore)) lastBreak = end + 1;
      end++;
    }
    if (end < cells.length) {
      if (!hard && lastBreak > pos && lastBreak < end) end = lastBreak;
      else if (hard && end === pos) end = pos + 1;
      let next = end;
      if (!hard) {
        while (end > pos && cells[end - 1]!.ch === ' ') end--;
        while (next < cells.length && cells[next]!.ch === ' ') next++;
      }
      lines.push([...prefix, ...cellsToSpans(cells, pos, end)]);
      pos = next;
    } else {
      lines.push([...prefix, ...cellsToSpans(cells, pos, end)]);
      pos = end;
    }
    first = false;
  }
  return lines;
}

interface LogicalLine {
  spans: MdSpan[];
  continuationPrefix?: MdSpan[];
  hard?: boolean;
  /** 与上一逻辑行属于同一块（不插入空行，如列表项之间、段落续行、代码行） */
  joinWithPrev?: boolean;
  /** 行首前缀（列表标记/引用竖线）的 cell 数：换行时不在此前缀内断行 */
  prefixCellCount?: number;
}

function isBlankLine(line: MdLine): boolean {
  return line.every((s) => s.text.trim() === '');
}

function isTableSeparator(line: string): boolean {
  return /^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)+\|?\s*$/.test(line);
}

function splitTableRow(line: string): string[] {
  let s = line.trim();
  if (s.startsWith('|')) s = s.slice(1);
  if (s.endsWith('|')) s = s.slice(0, -1);
  return s.split(/(?<!\\)\|/).map((c) => c.replace(/\\\|/g, '|').trim());
}

function isBlockStart(line: string, next: string | undefined): boolean {
  if (/^\s{0,3}(#{1,6})\s+/.test(line)) return true;
  if (/^\s{0,3}(`{3,}|~{3,})/.test(line)) return true;
  if (/^\s{0,3}([-*_])(?:\s*\1){2,}\s*$/.test(line)) return true;
  if (/^\s{0,3}>\s?/.test(line)) return true;
  if (/^(\s*)([-+*]|\d+[.)])\s+/.test(line)) return true;
  if (line.includes('|') && next !== undefined && isTableSeparator(next)) return true;
  return false;
}

function padSpans(spans: MdSpan[], targetWidth: number): MdSpan[] {
  const out = spans.map((s) => ({ text: s.text, style: s.style }));
  const pad = Math.max(0, targetWidth - spansWidth(out));
  if (pad > 0) pushSpan(out, ' '.repeat(pad), {});
  return out;
}

function addTable(rows: string[][], width: number, out: MdLine[]): void {
  if (rows.length === 0) return;
  const parsed = rows.map((row) => row.map((cell) => parseInline(cell)));
  const colCount = Math.max(...parsed.map((r) => r.length));
  const widths: number[] = [];
  for (let c = 0; c < colCount; c++) {
    let max = 3;
    for (const row of parsed) max = Math.max(max, spansWidth(row[c] ?? []));
    widths.push(max);
  }
  const renderRow = (cells: MdSpan[][]): MdSpan[] => {
    const spans: MdSpan[] = [];
    pushSpan(spans, '| ', {});
    for (let c = 0; c < colCount; c++) {
      const cell = padSpans(cells[c] ?? [], widths[c]!);
      for (const s of cell) pushSpan(spans, s.text, s.style);
      pushSpan(spans, c === colCount - 1 ? ' |' : ' | ', {});
    }
    return spans;
  };
  const header = parsed[0]!;
  for (const line of wrapMdSpans(renderRow(header), width, [{ text: '', style: {} }])) out.push(line);
  const sep: MdSpan[] = [{ text: `|${widths.map((w) => '-'.repeat(w + 2)).join('|')}|`, style: { dim: true } }];
  for (const line of wrapMdSpans(sep, width)) out.push(line);
  for (let r = 1; r < parsed.length; r++) {
    for (const line of wrapMdSpans(renderRow(parsed[r]!), width)) out.push(line);
  }
}

/** 解析 Markdown 并按终端宽度布局为逐行 span（渲染与纯文本复制共用，保证逐行一致） */
export function layoutMarkdown(text: string, columns: number): MdLine[] {
  const width = Math.max(1, columns);
  const rawLines = text.replace(/\r\n?/g, '\n').replace(/\t/g, '    ').split('\n');
  const out: MdLine[] = [];
  const logical: LogicalLine[] = [];

  const addLogical = (line: LogicalLine): void => {
    logical.push(line);
  };
  let i = 0;
  while (i < rawLines.length) {
    const line = rawLines[i]!;
    if (line.trim() === '') {
      i++;
      continue;
    }
    // 代码围栏
    const fence = /^\s{0,3}(`{3,}|~{3,})\s*([^\s`]*)\s*$/.exec(line);
    if (fence) {
      const marker = fence[1]!;
      const fenceChar = marker[0] === '`' ? '`' : '~';
      const closeRe = new RegExp(`^\\s{0,3}${fenceChar === '`' ? '`' : '~'}{${marker.length},}\\s*$`);
      i++;
      let codeCount = 0;
      while (i < rawLines.length) {
        const cl = rawLines[i]!;
        if (closeRe.test(cl)) {
          i++;
          break;
        }
        addLogical({
          spans: [{ text: cl, style: { color: 'gray' } }],
          hard: true,
          joinWithPrev: codeCount > 0,
        });
        codeCount++;
        i++;
      }
      continue;
    }
    // 标题
    const heading = /^\s{0,3}(#{1,6})\s+(.*?)\s*#*\s*$/.exec(line);
    if (heading) {
      const depth = heading[1]!.length;
      const style: MdStyle = depth === 1 ? { bold: true, italic: true, underline: true } : { bold: true };
      addLogical({ spans: parseInline(heading[2]!, style) });
      i++;
      continue;
    }
    // 分隔线
    if (/^\s{0,3}([-*_])(?:\s*\1){2,}\s*$/.test(line)) {
      addLogical({ spans: [{ text: '---', style: { dim: true } }] });
      i++;
      continue;
    }
    // 表格
    if (line.includes('|') && i + 1 < rawLines.length && isTableSeparator(rawLines[i + 1]!)) {
      const rows: string[][] = [splitTableRow(line)];
      i += 2;
      while (i < rawLines.length && rawLines[i]!.trim() !== '' && rawLines[i]!.includes('|')) {
        rows.push(splitTableRow(rawLines[i]!));
        i++;
      }
      const tableOut: MdLine[] = [];
      addTable(rows, width, tableOut);
      // 表格整体作为一个块：已经换行好的行（不再二次换行）
      for (let ti = 0; ti < tableOut.length; ti++) {
        logical.push({ spans: tableOut[ti]!, hard: true, joinWithPrev: ti > 0 });
      }
      continue;
    }
    // 引用
    if (/^\s{0,3}>\s?/.test(line)) {
      const bar: MdSpan[] = [{ text: '│ ', style: { dim: true } }];
      let quoteCount = 0;
      while (i < rawLines.length && /^\s{0,3}>\s?/.test(rawLines[i]!)) {
        const content = rawLines[i]!.replace(/^\s{0,3}>\s?/, '');
        i++;
        if (content.trim() === '') {
          addLogical({ spans: [], joinWithPrev: quoteCount > 0 });
          quoteCount++;
          continue;
        }
        addLogical({
          spans: [...bar, ...parseInline(content, { italic: true })],
          continuationPrefix: bar,
          joinWithPrev: quoteCount > 0,
          prefixCellCount: 2,
        });
        quoteCount++;
      }
      continue;
    }
    // 列表
    const listMatch = /^(\s*)([-+*]|\d+[.)])\s+(.*)$/.exec(line);
    if (listMatch) {
      let listCount = 0;
      while (i < rawLines.length) {
        const lm = /^(\s*)([-+*]|\d+[.)])\s+(.*)$/.exec(rawLines[i]!);
        if (!lm) break;
        const indent = lm[1]!.length;
        const depth = Math.floor(indent / 2);
        const marker = lm[2]!;
        let contentText = lm[3]!;
        let bullet = '- ';
        if (/^[-+*]$/.test(marker)) {
          const task = /^\[([ xX])\]\s+(.*)$/.exec(contentText);
          if (task) {
            bullet = task[1]!.toLowerCase() === 'x' ? '☑ ' : '☐ ';
            contentText = task[2]!;
          }
        } else {
          bullet = `${marker.replace(/[.)]$/, '')}. `;
        }
        i++;
        // 缩进的续行并入当前列表项
        while (
          i < rawLines.length &&
          rawLines[i]!.trim() !== '' &&
          !/^(\s*)([-+*]|\d+[.)])\s+/.test(rawLines[i]!) &&
          !isBlockStart(rawLines[i]!, rawLines[i + 1]) &&
          (rawLines[i]!.match(/^\s*/)?.[0].length ?? 0) > indent
        ) {
          contentText += ` ${rawLines[i]!.trim()}`;
          i++;
        }
        const prefixText = `${'  '.repeat(depth)}${bullet}`;
        const prefix: MdSpan = { text: prefixText, style: { dim: true } };
        const contPrefix: MdSpan[] = [{ text: ' '.repeat(stringWidth(prefixText)), style: {} }];
        addLogical({
          spans: [prefix, ...parseInline(contentText)],
          continuationPrefix: contPrefix,
          joinWithPrev: listCount > 0,
          prefixCellCount: spansToCells([prefix]).length,
        });
        listCount++;
      }
      continue;
    }
    // 段落（逐行保留换行）
    let paraCount = 0;
    while (i < rawLines.length) {
      const l = rawLines[i]!;
      if (l.trim() === '' || isBlockStart(l, rawLines[i + 1])) break;
      addLogical({ spans: parseInline(l), joinWithPrev: paraCount > 0 });
      paraCount++;
      i++;
    }
    if (paraCount === 0) i++;
  }

  // 块之间插入空行（joinWithPrev 的行不插）
  for (let idx = 0; idx < logical.length; idx++) {
    const item = logical[idx]!;
    if (!item.joinWithPrev && idx > 0 && out.length > 0 && !isBlankLine(out[out.length - 1]!)) {
      out.push([]);
    }
    if (item.hard && item.spans.length > 0 && item.spans.every((s) => s.text.trim() === '')) {
      out.push([]);
      continue;
    }
    const wrapped = wrapMdSpans(item.spans, width, item.continuationPrefix, item.hard, item.prefixCellCount ?? 0);
    for (const wl of wrapped) out.push(wl);
  }
  while (out.length > 0 && isBlankLine(out[0]!)) out.shift();
  while (out.length > 0 && isBlankLine(out[out.length - 1]!)) out.pop();
  return out.length > 0 ? out : [[]];
}

/** 纯文本行（用于选区高亮与复制，与 MarkdownView 逐行一致） */
export function markdownPlainLines(text: string, columns: number): string[] {
  return layoutMarkdown(text, columns).map((spans) => spans.map((s) => s.text).join(''));
}
