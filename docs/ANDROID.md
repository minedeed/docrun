# DocRun 安卓端使用与原生构建指南

DocRun 同时提供两种安卓端使用方式：

1. **方式一：局域网扫码即用 / 渐进式网页应用（推荐，免安装编译环境）**
   - 直接在安卓手机浏览器扫码连接电脑端 DocRun，自动配对令牌，实时读写电脑端笔记库、使用阅读器抓取网页，并把笔记中的代码片段发送到电脑端沙盒执行。
   - 支持在安卓 Chrome / Edge 浏览器中选择「添加到主屏幕」，像原生应用一样全屏启动。
2. **方式二：原生安卓安装包（Tauri v2 Android APK / AAB）**
   - 将 DocRun 编译为独立运行的安卓安装包，笔记库保存在手机本地应用私有目录，并支持扫描安卓系统字体（`/system/fonts`）与移动端触摸长按菜单。

---

## 方式一：局域网扫码即用（零配置）

### 1. 确保前端静态产物已构建（开发模式下仅需执行一次）

在项目根目录执行：

```bash
pnpm build
```

> 桌面正式打包版本已自动内置前端静态资源，无需手动执行此步骤。

### 2. 在电脑端启动伴侣服务

1. 打开电脑端 DocRun。
2. 点击顶部工具栏的 **「伴侣」** 按钮，打开跨端伴侣弹窗。
3. 在「局域网伴侣服务端」中点击 **「启动服务」**。
4. 页面会自动显示 **离线生成的二维码** 以及局域网访问地址（例如 `http://192.168.1.10:17395/?token=...`）。

### 3. 在安卓手机上扫码打开并安装到桌面

1. 确保安卓手机与电脑处于 **同一局域网（Wi-Fi）**。
2. 用安卓手机相机或浏览器扫描二维码，页面会自动读取并保存配对令牌，同时清理地址栏中的敏感令牌参数。
3. 即可直接浏览、搜索、编辑电脑端笔记库，并远程执行多语言代码片段。
4. 在安卓 Chrome / Edge 右上角菜单点击 **「添加到主屏幕」** 或 **「安装应用」**，即可获得全屏独立图标体验。

### 4. 防火墙提示

如果手机扫码后无法打开，请检查电脑防火墙是否放行了伴侣服务端口（默认 `17395/tcp`）：

- **Linux (ufw)**: `sudo ufw allow 17395/tcp`
- **Windows**: 在「Windows Defender 防火墙」中允许 `DocRun` 通过专用网络。

---

## 方式二：构建原生安卓安装包（Tauri v2 Android）

Rust 后端已完整实现 `#[cfg(mobile)]` / `#[cfg(target_os = "android")]` 条件编译适配：
- 默认笔记库目录自动映射到安卓应用数据目录（`app_local_data_dir()/DocRunVault`）。
- 自动扫描安卓系统字体目录（`/system/fonts`、`/product/fonts`、`/system_ext/fonts`）。
- 桌面专属窗口控件（最小化/最大化/关闭/拖拽）与独立多窗口 WebView 抓取在移动端自动隐藏或安全降级。
- 支持移动端长按（约 520 毫秒）呼出快捷上下文菜单，界面缩放自动回退为根字号缩放。

### 1. 环境准备

1. 安装 **Java JDK 17**（例如 OpenJDK 17）。
2. 安装 **Android Studio**（或 Android 命令行工具），在 SDK Manager 中安装：
   - Android SDK Platform（推荐 API 34+）
   - Android SDK Build-Tools
   - Android NDK（Side by side，推荐 r26+）
3. 配置环境变量（加入 `~/.bashrc` 或 `~/.zshrc`）：

```bash
export JAVA_HOME=/usr/lib/jvm/java-17-openjdk
export ANDROID_HOME=$HOME/Android/Sdk
export NDK_HOME=$ANDROID_HOME/ndk/<你的NDK版本号>
export PATH=$PATH:$ANDROID_HOME/platform-tools
```

4. 安装 Rust 安卓编译目标：

```bash
rustup target add aarch64-linux-android armv7-linux-androideabi x86_64-linux-android
```

### 2. 初始化与构建命令

已在根目录 `package.json` 预置快捷脚本：

```bash
# 1. 首次初始化安卓原生工程（生成 src-tauri/gen/android）
pnpm tauri:android:init

# 2. 连接真机或模拟器进行热重载调试
pnpm tauri:android:dev

# 3. 编译正式版 APK / AAB
pnpm tauri:android:build
```

编译产物位于 `src-tauri/gen/android/app/build/outputs/`。

### 3. 安卓本地能力说明

- **笔记编辑 / 双链图谱 / 全文检索 / 标签 / 回收站 / 历史版本 / 文本工具 / 表格编辑 / 编码转换**：完全在手机本地离线运行。
- **代码沙盒执行**：安卓应用沙盒无法直接运行桌面编译器（如 `rustc`、`gcc`、`python3`），可在手机端「跨端伴侣」中连接电脑端伴侣服务，点击代码块的「运行」按钮即可透明转发到电脑端沙盒并实时回传流式输出。
