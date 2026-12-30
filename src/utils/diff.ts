export interface DiffLine {
  op: 'equal' | 'del' | 'add';
  text: string;
}

/** 行级 LCS diff（先裁剪公共前后缀；过大时退化为整体删除+整体新增） */
export function diffLines(oldText: string, newText: string): DiffLine[] {
  const a = oldText.split('\n');
  const b = newText.split('\n');

  let prefix = 0;
  while (prefix < a.length && prefix < b.length && a[prefix] === b[prefix]) prefix++;
  let suffix = 0;
  while (
    suffix < a.length - prefix &&
    suffix < b.length - prefix &&
    a[a.length - 1 - suffix] === b[b.length - 1 - suffix]
  ) {
    suffix++;
  }

  const midA = a.slice(prefix, a.length - suffix);
  const midB = b.slice(prefix, b.length - suffix);

  const out: DiffLine[] = [];
  for (let i = 0; i < prefix; i++) out.push({ op: 'equal', text: a[i]! });

  const n = midA.length;
  const m = midB.length;
  if (n * m > 250_000) {
    for (const t of midA) out.push({ op: 'del', text: t });
    for (const t of midB) out.push({ op: 'add', text: t });
  } else {
    // dp[i][j] = LCS length of midA[i..], midB[j..]
    const dp: Uint16Array[] = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
    for (let i = n - 1; i >= 0; i--) {
      for (let j = m - 1; j >= 0; j--) {
        dp[i]![j] = midA[i] === midB[j] ? dp[i + 1]![j + 1]! + 1 : Math.max(dp[i + 1]![j]!, dp[i]![j + 1]!);
      }
    }
    let i = 0;
    let j = 0;
    while (i < n && j < m) {
      if (midA[i] === midB[j]) {
        out.push({ op: 'equal', text: midA[i]! });
        i++;
        j++;
      } else if (dp[i + 1]![j]! >= dp[i]![j + 1]!) {
        out.push({ op: 'del', text: midA[i]! });
        i++;
      } else {
        out.push({ op: 'add', text: midB[j]! });
        j++;
      }
    }
    while (i < n) out.push({ op: 'del', text: midA[i++]! });
    while (j < m) out.push({ op: 'add', text: midB[j++]! });
  }

  for (let k = a.length - suffix; k < a.length; k++) out.push({ op: 'equal', text: a[k]! });
  return out;
}

/** 生成 -/+ 前缀的紧凑 diff 文本（只保留变更与少量上下文） */
export function formatDiff(oldText: string, newText: string, maxLines = 40, context = 2): string {
  const lines = diffLines(oldText, newText);
  // 找出变更行索引
  const changeIdx: number[] = [];
  lines.forEach((l, idx) => {
    if (l.op !== 'equal') changeIdx.push(idx);
  });
  if (changeIdx.length === 0) return '(无变化)';
  const keep = new Set<number>();
  for (const idx of changeIdx) {
    for (let k = idx - context; k <= idx + context; k++) {
      if (k >= 0 && k < lines.length) keep.add(k);
    }
  }
  const rendered: string[] = [];
  let last = -2;
  for (let i = 0; i < lines.length; i++) {
    if (!keep.has(i)) continue;
    if (i > last + 1) rendered.push('  …');
    const l = lines[i]!;
    const prefix = l.op === 'equal' ? '  ' : l.op === 'del' ? '- ' : '+ ';
    rendered.push(prefix + l.text);
    last = i;
  }
  if (rendered.length > maxLines) {
    return `${rendered.slice(0, maxLines).join('\n')}\n…（diff 共 ${rendered.length} 行，已截断）`;
  }
  return rendered.join('\n');
}
