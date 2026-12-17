export interface DiagnosticItem {
  line: number;
  column?: number;
  message: string;
  friendlyHint?: string;
}

export interface ToolchainGuide {
  id: string;
  displayName: string;
  program: string;
  ubuntu: string;
  arch: string;
  fedora: string;
  official?: string;
  note: string;
}

export const TOOLCHAIN_GUIDES: Record<string, ToolchainGuide> = {
  python: {
    id: "python",
    displayName: "Python 3",
    program: "python3",
    ubuntu: "sudo apt update && sudo apt install -y python3",
    arch: "sudo pacman -S python",
    fedora: "sudo dnf install -y python3",
    note: "几乎所有 Linux 发行版均预装 Python 3，适合编程入门与脚本实验。",
  },
  javascript: {
    id: "javascript",
    displayName: "JavaScript (Node.js)",
    program: "node",
    ubuntu: "sudo apt update && sudo apt install -y nodejs",
    arch: "sudo pacman -S nodejs",
    fedora: "sudo dnf install -y nodejs",
    official: "curl -o- https://raw.githubusercontent.com/nvm-sh/nvm/v0.40.1/install.sh | bash",
    note: "也可使用 nvm 或 fnm 安装最新版本 Node.js，DocRun 会自动探测 PATH。",
  },
  c: {
    id: "c",
    displayName: "C (GCC)",
    program: "gcc",
    ubuntu: "sudo apt update && sudo apt install -y build-essential",
    arch: "sudo pacman -S base-devel",
    fedora: "sudo dnf install -y gcc",
    note: "安装 build-essential 后同时具备 gcc、g++ 与基础 C 标准库头文件。",
  },
  cpp: {
    id: "cpp",
    displayName: "C++ (G++)",
    program: "g++",
    ubuntu: "sudo apt update && sudo apt install -y g++",
    arch: "sudo pacman -S gcc",
    fedora: "sudo dnf install -y gcc-c++",
    note: "默认启用 -std=c++20 编译标准，适合算法题与现代 C++ 学习。",
  },
  rust: {
    id: "rust",
    displayName: "Rust (rustc)",
    program: "rustc",
    ubuntu: "curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh",
    arch: "sudo pacman -S rustup && rustup default stable",
    fedora: "sudo dnf install -y rust cargo",
    official: "curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh",
    note: "推荐通过 rustup 安装，DocRun 沙箱会自动只读挂载 ~/.cargo 与 ~/.rustup。",
  },
  go: {
    id: "go",
    displayName: "Go",
    program: "go",
    ubuntu: "sudo apt update && sudo apt install -y golang-go",
    arch: "sudo pacman -S go",
    fedora: "sudo dnf install -y golang",
    official: "https://go.dev/dl/",
    note: "安装后重开或刷新即可在本地沙箱中运行单文件 Go 程序。",
  },
  bash: {
    id: "bash",
    displayName: "Bash / Shell",
    program: "bash",
    ubuntu: "sudo apt install -y bash",
    arch: "sudo pacman -S bash",
    fedora: "sudo dnf install -y bash",
    note: "Linux 默认自带 Bash，沙箱内仅 /workspace 与 /tmp 可写，安全练习 Shell 命令。",
  },
  sql: {
    id: "sql",
    displayName: "SQL (内置 SQLite)",
    program: "内置 SQLite",
    ubuntu: "# 无需安装！DocRun 已内置零依赖 SQLite 内存沙箱引擎",
    arch: "# 无需安装！DocRun 已内置零依赖 SQLite 内存沙箱引擎",
    fedora: "# 无需安装！DocRun 已内置零依赖 SQLite 内存沙箱引擎",
    note: "直接编写 CREATE TABLE / INSERT / SELECT 即可在内存库运行并输出交互式数据表格。",
  },
  typescript: {
    id: "typescript",
    displayName: "TypeScript (Node)",
    program: "node",
    ubuntu: "sudo apt update && sudo apt install -y nodejs",
    arch: "sudo pacman -S nodejs",
    fedora: "sudo dnf install -y nodejs",
    note: "需要 Node.js 22.6+（原生支持 --experimental-strip-types 运行单文件 .ts）。",
  },
  ruby: {
    id: "ruby",
    displayName: "Ruby",
    program: "ruby",
    ubuntu: "sudo apt update && sudo apt install -y ruby-full",
    arch: "sudo pacman -S ruby",
    fedora: "sudo dnf install -y ruby",
    note: "适合脚本与文本处理实验。",
  },
  java: {
    id: "java",
    displayName: "Java",
    program: "java",
    ubuntu: "sudo apt update && sudo apt install -y default-jdk",
    arch: "sudo pacman -S jdk-openjdk",
    fedora: "sudo dnf install -y java-latest-openjdk-devel",
    note: "JDK 11+ 支持单文件源码直跑（java main.java）。",
  },
  zig: {
    id: "zig",
    displayName: "Zig",
    program: "zig",
    ubuntu: "sudo snap install zig --classic --beta",
    arch: "sudo pacman -S zig",
    fedora: "sudo dnf install -y zig",
    official: "https://ziglang.org/download/",
    note: "系统级现代编程语言，沙箱内编译为本地可执行文件运行。",
  },
};

export function getToolchainGuide(langId: string): ToolchainGuide {
  const key = langId.trim().toLowerCase();
  return (
    TOOLCHAIN_GUIDES[key] ?? {
      id: key,
      displayName: langId,
      program: langId,
      ubuntu: `sudo apt install -y ${key}`,
      arch: `sudo pacman -S ${key}`,
      fedora: `sudo dnf install -y ${key}`,
      note: "可在 Vault 的 .docrun/runners/ 中自定义 TOML 模板扩展任意语言。",
    }
  );
}

const FRIENDLY_PATTERNS: { test: RegExp; hint: string }[] = [
  {
    test: /SyntaxError/i,
    hint: "语法错误：检查括号/引号是否成对闭合、冒号 `:` 或逗号是否漏写。",
  },
  {
    test: /IndentationError|TabError/i,
    hint: "缩进错误：Python 依赖统一缩进（推荐 4 个空格），请勿混用 Tab 与空格。",
  },
  {
    test: /NameError:\s*name '([^']+)' is not defined/i,
    hint: "变量未定义：检查变量或函数名是否拼写错误，或是否在使用前忘记赋值。",
  },
  {
    test: /ZeroDivisionError/i,
    hint: "除零错误：分母变成了 0，请检查除法运算前的边界条件。",
  },
  {
    test: /IndexError|index out of bounds/i,
    hint: "下标越界：访问数组/列表时索引超过了长度范围（注意下标从 0 开始）。",
  },
  {
    test: /TypeError/i,
    hint: "类型不匹配：检查是否把字符串与数字直接相加，或传错了函数参数类型。",
  },
  {
    test: /expected ['`]?;/i,
    hint: "缺少分号 `;`：检查该行或上一行末尾是否漏写了分号。",
  },
  {
    test: /undeclared|was not declared in this scope|cannot find value/i,
    hint: "标识符未声明：检查变量名拼写、作用域范围，或是否漏写了 `#include` / `use`。",
  },
  {
    test: /borrow of moved value|does not live long enough|cannot borrow .* as mutable/i,
    hint: "Rust 所有权/借用检查提示：检查变量是否已被移动（可尝试 `.clone()` 或改用引用 `&`），以及是否需要 `mut`。",
  },
  {
    test: /ReferenceError/i,
    hint: "引用错误：使用了尚未声明的变量或函数，请检查拼写和作用域。",
  },
  {
    test: /command not found/i,
    hint: "命令未找到：检查 Shell 命令拼写，或确认该命令已在宿主机系统中安装。",
  },
  {
    test: /Permission denied|Read-only file system|Network is unreachable|Temporary failure in name resolution/i,
    hint: "被 DocRun 本地沙箱安全策略拦截：默认只读宿主机且断网，如需联网可在代码块顶部切换「允许联网」。",
  },
];

function inferFriendlyHint(fullStderr: string, msg: string): string | undefined {
  const combined = `${msg}\n${fullStderr}`;
  for (const rule of FRIENDLY_PATTERNS) {
    if (rule.test.test(combined)) {
      return rule.hint;
    }
  }
  return undefined;
}

/**
 * Extract line numbers and beginner-friendly hints from compiler / interpreter stderr output.
 */
export function parseDiagnostics(
  language: string,
  stderr: string
): DiagnosticItem[] {
  if (!stderr.trim()) return [];
  const lang = language.trim().toLowerCase();
  const seen = new Set<string>();
  const items: DiagnosticItem[] = [];

  const push = (line: number, message: string, column?: number) => {
    if (!Number.isFinite(line) || line < 1) return;
    const key = `${line}:${message}`;
    if (seen.has(key)) return;
    seen.add(key);
    items.push({
      line,
      column,
      message: message.trim(),
      friendlyHint: inferFriendlyHint(stderr, message),
    });
  };

  const lines = stderr.split(/\r?\n/);

  if (lang === "python" || lang === "py") {
    // Grab final exception summary line (e.g. "NameError: name 'x' is not defined")
    const summaryLine =
      [...lines]
        .reverse()
        .find((l) => /^[A-Z][A-Za-z0-9_]*(?:Error|Exception|Warning):/.test(l.trim())) ??
      "";
    const matches = stderr.matchAll(/File "[^"]*main\.py",\s*line\s+(\d+)/g);
    for (const m of matches) {
      push(Number(m[1]), summaryLine || `第 ${m[1]} 行执行出错`);
    }
  } else if (lang === "rust" || lang === "rs") {
    // Match `error[E0425]: ...` followed by `--> main.rs:4:12`
    let lastErrorMsg = "";
    for (const line of lines) {
      const errHeader = line.match(/^error(?:\[E\d+\])?:\s*(.+)$/);
      if (errHeader) {
        lastErrorMsg = errHeader[1].trim();
        continue;
      }
      const loc = line.match(/-->\s*(?:\.\/)?main\.rs:(\d+):(\d+)/);
      if (loc) {
        push(
          Number(loc[1]),
          lastErrorMsg || `第 ${loc[1]} 行编译错误`,
          Number(loc[2])
        );
        lastErrorMsg = "";
      }
    }
  } else if (lang === "c" || lang === "cpp" || lang === "c++") {
    for (const line of lines) {
      const m = line.match(
        /main\.(?:c|cpp|cc|cxx):(\d+):(\d+):\s*(?:fatal\s+)?error:\s*(.+)$/i
      );
      if (m) {
        push(Number(m[1]), m[3], Number(m[2]));
      }
    }
  } else if (lang === "go" || lang === "golang") {
    for (const line of lines) {
      const m = line.match(/(?:\.\/)?main\.go:(\d+)(?::(\d+))?:\s*(.+)$/);
      if (m) {
        push(Number(m[1]), m[3], m[2] ? Number(m[2]) : undefined);
      }
    }
  } else if (lang === "javascript" || lang === "js" || lang === "node") {
    const errSummary =
      lines.find((l) =>
        /^(?:SyntaxError|ReferenceError|TypeError|RangeError|Error):/.test(
          l.trim()
        )
      ) ?? "";
    for (const line of lines) {
      const m = line.match(/main\.(?:mjs|js):(\d+)(?::(\d+))?/);
      if (m) {
        push(
          Number(m[1]),
          errSummary || `第 ${m[1]} 行运行错误`,
          m[2] ? Number(m[2]) : undefined
        );
      }
    }
  } else if (lang === "bash" || lang === "sh") {
    for (const line of lines) {
      const m = line.match(/main\.sh:\s*line\s+(\d+):\s*(.+)$/i);
      if (m) {
        push(Number(m[1]), m[2]);
      }
    }
  }

  // Generic fallback if no language-specific line pattern matched but a helpful hint applies
  if (items.length === 0) {
    const genericLoc = stderr.match(/main\.[a-z0-9]+:(\d+)(?::(\d+))?/i);
    if (genericLoc) {
      push(
        Number(genericLoc[1]),
        lines.find((l) => l.trim().length > 0) ?? "运行出错",
        genericLoc[2] ? Number(genericLoc[2]) : undefined
      );
    }
  }

  return items;
}
