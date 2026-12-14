export interface DiffLine {
  type: "same" | "add" | "del";
  text: string;
  oldNum?: number;
  newNum?: number;
}

/** 轻量 LCS 行级配置变更 Diff（用于修改远端配置前的红绿变更预览） */
export function computeLineDiff(before: string, after: string): DiffLine[] {
  const a = before.replace(/\r\n/g, "\n").split("\n");
  const b = after.replace(/\r\n/g, "\n").split("\n");
  const m = a.length;
  const n = b.length;

  // 超大文件直接退化为前后分块，避免 O(m*n) 阻塞
  if (m * n > 250000) {
    return [
      ...a.map((text, idx) => ({ type: "del" as const, text, oldNum: idx + 1 })),
      ...b.map((text, idx) => ({ type: "add" as const, text, newNum: idx + 1 })),
    ];
  }

  const dp: number[][] = Array.from({ length: m + 1 }, () => new Array(n + 1).fill(0));
  for (let i = m - 1; i >= 0; i--) {
    for (let j = n - 1; j >= 0; j--) {
      if (a[i] === b[j]) {
        dp[i][j] = dp[i + 1][j + 1] + 1;
      } else {
        dp[i][j] = Math.max(dp[i + 1][j], dp[i][j + 1]);
      }
    }
  }

  const out: DiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < m && j < n) {
    if (a[i] === b[j]) {
      out.push({ type: "same", text: a[i], oldNum: i + 1, newNum: j + 1 });
      i++;
      j++;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      out.push({ type: "del", text: a[i], oldNum: i + 1 });
      i++;
    } else {
      out.push({ type: "add", text: b[j], newNum: j + 1 });
      j++;
    }
  }
  while (i < m) {
    out.push({ type: "del", text: a[i], oldNum: i + 1 });
    i++;
  }
  while (j < n) {
    out.push({ type: "add", text: b[j], newNum: j + 1 });
    j++;
  }
  return out;
}
