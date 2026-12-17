# 自定义多语言 Runner 指南（TOML）

DocRun 的本地沙箱引擎 **不硬编码任何编程语言**。所有语言均通过声明式 TOML 文件描述编译与运行步骤，支持两级加载：

1. **内置模板**：随应用安装包分发的 `runners/*.toml`（Python、JavaScript、C、C++、Rust、Go、Bash）。
2. **Vault 自定义模板**：放在你笔记仓库下的 `<你的Vault>/.docrun/runners/*.toml`。
   - 新增文件即可添加一门全新语言；
   - 使用与内置模板相同的 `id`（例如 `python`）即可覆盖默认参数（如延长超时、切换解释器参数或指定虚拟环境）。

修改或新增 TOML 后，点击左侧边栏右上角 **刷新目录** 按钮即可立即生效，无需重启软件。

---

## TOML 字段说明

```toml
id = "rust"                       # 语言唯一标识（用于 Markdown 代码块 ```rust）
display_name = "Rust (rustc)"     # 界面下拉框显示名称
aliases = ["rs"]                  # 代码块别名（```rs 同样可识别）
file_ext = "rs"                   # 写入沙箱临时目录时的源文件后缀（main.<file_ext>）
compile = ["rustc", "{file}", "-o", "{out}"]  # 可选：编译阶段命令（强制断网）
run = ["{out}"]                   # 必填：运行阶段命令
timeout_secs = 15                 # 默认超时秒数（默认 10）
memory_mb = 512                   # 内存提示上限 MiB（默认 256）
allow_network = false             # 默认是否允许联网（建议保持 false，按块手动放开）

# 可选：分操作系统覆写，保证同一份配置跨 Linux / macOS / Windows 通用
[platform.windows]
bin_ext = ".exe"
```

### 可用占位符

- `{file}`：沙箱工作区内的源文件名（如 `main.py`、`main.rs`）。
- `{out}`：编译产物的相对路径（Linux/macOS 下为 `./main`，Windows 下默认为 `./main.exe`）。

### 沙箱安全机制说明

- **宿主机只读隔离**：仅临时工作目录 `/workspace` 与 `/tmp` 可写，绝不挂载用户 `$HOME`。
- **自动工具链只读挂载**：当编译器/解释器位于用户目录（如 `~/.cargo/bin/rustc`、`~/.nvm/.../node`、`~/.local/...`）时，DocRun 会解析符号链接并仅将该工具链根目录只读挂入沙箱，既可正常执行又不暴露个人文件。
- **编译阶段恒定断网**：即便用户在编辑器里为某代码块开启了「允许联网」，`compile` 阶段仍然强制断网。

---

## 常见扩展语言示例

将以下任意配置保存为 `<你的Vault>/.docrun/runners/<lang>.toml` 即可使用：

### 1. TypeScript（使用 Node.js 22+ 原生类型擦除或 `tsx`）

```toml
id = "typescript"
display_name = "TypeScript (Node)"
aliases = ["ts"]
file_ext = "ts"
run = ["node", "--experimental-strip-types", "{file}"]
timeout_secs = 10
memory_mb = 256
allow_network = false
```

### 2. Ruby

```toml
id = "ruby"
display_name = "Ruby"
aliases = ["rb"]
file_ext = "rb"
run = ["ruby", "{file}"]
timeout_secs = 10
memory_mb = 256
allow_network = false
```

### 3. Java（单文件源码直跑，JDK 11+）

```toml
id = "java"
display_name = "Java"
aliases = ["jdk"]
file_ext = "java"
run = ["java", "{file}"]
timeout_secs = 15
memory_mb = 512
allow_network = false
```

### 4. Zig

```toml
id = "zig"
display_name = "Zig"
aliases = []
file_ext = "zig"
compile = ["zig", "build-exe", "{file}", "-femit-bin={out}"]
run = ["{out}"]
timeout_secs = 20
memory_mb = 512
allow_network = false
```

### 5. 覆盖内置 Python 使用自定义虚拟环境

```toml
id = "python"
display_name = "Python (venv)"
aliases = ["py", "python3"]
file_ext = "py"
run = ["/opt/my-venv/bin/python", "-u", "{file}"]
timeout_secs = 15
memory_mb = 512
allow_network = false
```
