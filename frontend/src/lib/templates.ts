export interface NoteTemplate {
  id: string;
  name: string;
  category: string;
  description: string;
  suggestedPath: string;
  content: string;
  isCustom?: boolean;
}

export const BUILTIN_TEMPLATES: readonly NoteTemplate[] = [
  {
    id: "meeting",
    name: "会议纪要",
    category: "工作协作",
    description: "包含议程、参会人、结论与行动项追踪",
    suggestedPath: "meetings/{{date}}-会议纪要.md",
    content: `---
title: "{{title}}"
date: {{date}}
tags: [会议纪要]
---

# {{title}}

- **日期**：{{datetime}}
- **参会人**：
- **目标**：

## 会议议程

1. 
2. 

## 关键结论

- ==核心决定==：

## 行动项（Action Items）

- [ ] 负责人：任务描述（截止日期：）
- [ ] 负责人：任务描述（截止日期：）
`,
  },
  {
    id: "reading-note",
    name: "深度读书笔记",
    category: "知识管理",
    description: "书目元数据、核心观点、金句摘录与延伸双链",
    suggestedPath: "reading/{{title}}.md",
    content: `---
title: "{{title}}"
date: {{date}}
tags: [读书笔记]
---

# 《{{title}}》读书笔记

[TOC]

## 一句话总结

> 

## 核心观点

1. **观点一**：
2. **观点二**：

## 精彩摘录与思考

> 原文摘录[^1]

<details>
<summary>我的延伸思考</summary>

在这里写下结合自身实践的反思。

</details>

## 相关笔记

- [[欢迎使用 DocRun]]

[^1]: 来源章节与页码说明
`,
  },
  {
    id: "algorithm",
    name: "算法题解 / 刷题模板",
    category: "编程学习",
    description: "题意分析、复杂度、可运行代码与测试思路",
    suggestedPath: "algorithms/{{date}}-{{title}}.md",
    content: `---
title: "{{title}}"
date: {{date}}
tags: [算法, 题解]
---

# {{title}}

## 题意与约束

- 输入规模：
- 目标：

## 解题思路

1. 关键洞察：==用哈希表 / 双指针将复杂度降到 O(n)==
2. 边界条件：空输入、重复元素、溢出

## 代码实现（可直接 Ctrl+Enter 运行）

\`\`\`python
def solve(nums: list[int], target: int) -> list[int]:
    seen: dict[int, int] = {}
    for i, x in enumerate(nums):
        if target - x in seen:
            return [seen[target - x], i]
        seen[x] = i
    return []

print(solve([2, 7, 11, 15], 9))
\`\`\`

## 复杂度分析

| 维度 | 复杂度 | 说明 |
| --- | --- | --- |
| 时间 | \`O(n)\` | 单次线性扫描 |
| 空间 | \`O(n)\` | 哈希表存储已遍历元素 |
`,
  },
  {
    id: "weekly-review",
    name: "每周复盘（Weekly Review）",
    category: "效率复盘",
    description: "本周成果、卡点复盘、下周 3 件最重要的事",
    suggestedPath: "reviews/{{date}}-周复盘.md",
    content: `---
title: "{{title}}"
date: {{date}}
tags: [周复盘]
---

# {{title}}

## 本周最重要的 3 项推进

1. 
2. 
3. 

## 遇到的卡点与改进

- **问题**：
- **根因**：
- **下周改进**：

## 下周计划

- [ ] 重点任务 1
- [ ] 重点任务 2
- [ ] 重点任务 3
`,
  },
  {
    id: "rfc-design",
    name: "技术方案设计（RFC）",
    category: "工程研发",
    description: "背景、架构图、接口设计、风险与回滚预案",
    suggestedPath: "design/{{date}}-{{title}}.md",
    content: `---
title: "{{title}}"
date: {{date}}
tags: [技术方案, RFC]
---

# {{title}}

[TOC]

## 1. 背景与目标

- 现状痛点：
- 设计目标：
- 非目标（Non-Goals）：

## 2. 架构设计

\`\`\`mermaid
flowchart LR
  Client[客户端] --> API[网关服务]
  API --> Worker[异步任务]
  Worker --> DB[(存储层)]
\`\`\`

## 3. 详细设计与权衡

<details>
<summary>备选方案对比</summary>

| 方案 | 优点 | 缺点 |
| --- | --- | --- |
| 方案 A | 简单直观 | 扩展性一般 |
| 方案 B | 性能更优 | 维护成本稍高 |

</details>

## 4. 风险与回滚预案

- [ ] 灰度发布策略确认
- [ ] 监控告警与回滚脚本就绪
`,
  },
];

export function renderTemplateVariables(
  raw: string,
  title: string
): string {
  const now = new Date();
  const yyyy = now.getFullYear();
  const mm = String(now.getMonth() + 1).padStart(2, "0");
  const dd = String(now.getDate()).padStart(2, "0");
  const hh = String(now.getHours()).padStart(2, "0");
  const min = String(now.getMinutes()).padStart(2, "0");
  const date = `${yyyy}-${mm}-${dd}`;
  const datetime = `${date} ${hh}:${min}`;
  const cleanTitle = title.trim() || "未命名笔记";

  return raw
    .replace(/\{\{\s*date\s*\}\}/gi, date)
    .replace(/\{\{\s*datetime\s*\}\}/gi, datetime)
    .replace(/\{\{\s*title\s*\}\}/gi, cleanTitle);
}

export interface DiffLine {
  kind: "same" | "added" | "removed";
  text: string;
}

/** Lightweight LCS line-by-line diff for Note History comparison (capped for large files). */
export function computeLineDiff(oldText: string, newText: string): DiffLine[] {
  const a = oldText.split(/\r?\n/);
  const b = newText.split(/\r?\n/);

  // Fallback for very huge files so UI stays instant
  if (a.length * b.length > 160_000) {
    const out: DiffLine[] = [];
    const maxLen = Math.max(a.length, b.length);
    for (let i = 0; i < maxLen; i++) {
      if (a[i] === b[i]) {
        out.push({ kind: "same", text: a[i] ?? "" });
      } else {
        if (i < a.length) out.push({ kind: "removed", text: a[i] });
        if (i < b.length) out.push({ kind: "added", text: b[i] });
      }
    }
    return out;
  }

  const m = a.length;
  const n = b.length;
  const dp: number[][] = Array.from({ length: m + 1 }, () =>
    new Array<number>(n + 1).fill(0)
  );
  for (let i = m - 1; i >= 0; i--) {
    for (let j = n - 1; j >= 0; j--) {
      if (a[i] === b[j]) {
        dp[i][j] = dp[i + 1][j + 1] + 1;
      } else {
        dp[i][j] = Math.max(dp[i + 1][j], dp[i][j + 1]);
      }
    }
  }

  const result: DiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < m && j < n) {
    if (a[i] === b[j]) {
      result.push({ kind: "same", text: a[i] });
      i++;
      j++;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      result.push({ kind: "removed", text: a[i] });
      i++;
    } else {
      result.push({ kind: "added", text: b[j] });
      j++;
    }
  }
  while (i < m) {
    result.push({ kind: "removed", text: a[i++] });
  }
  while (j < n) {
    result.push({ kind: "added", text: b[j++] });
  }
  return result;
}
