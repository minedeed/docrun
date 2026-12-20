use std::collections::{HashMap, HashSet};
use std::env;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, Instant};

use docrun_sandbox::{ExecCommand, ExecOutcome, RunEvent, SandboxBackend, SandboxPolicy};
use serde::{Deserialize, Serialize};
use tempfile::TempDir;
use thiserror::Error;
use tokio::sync::mpsc;
use tokio_util::sync::CancellationToken;

pub mod snippet;
pub mod sql;
pub use snippet::{prepare_snippet, remap_stderr_lines, PreparedSnippet};
pub use sql::{execute_sql_snippet, SqlTablePayload, SQL_TABLE_PREFIX};

#[derive(Debug, Error)]
pub enum RunnerError {
    #[error("failed to read runner directory {path}: {source}")]
    Io {
        path: String,
        #[source]
        source: std::io::Error,
    },
    #[error("failed to parse runner config {path}: {source}")]
    Parse {
        path: String,
        #[source]
        source: toml::de::Error,
    },
    #[error("unknown language runner: {0}")]
    UnknownLanguage(String),
    #[error("required toolchain `{program}` for `{lang}` was not found in PATH")]
    ToolchainNotFound { lang: String, program: String },
    #[error("sandbox execution failed: {0}")]
    Execution(String),
}

/// Optional OS-specific overrides so a single TOML works across Linux, macOS, and Windows.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct PlatformOverride {
    pub compile: Option<Vec<String>>,
    pub run: Option<Vec<String>>,
    pub bin_ext: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct PlatformOverrides {
    pub linux: Option<PlatformOverride>,
    pub macos: Option<PlatformOverride>,
    pub windows: Option<PlatformOverride>,
}

/// Declarative language runner specification loaded from `runners/*.toml`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RunnerSpec {
    pub id: String,
    pub display_name: String,
    #[serde(default)]
    pub aliases: Vec<String>,
    pub file_ext: String,
    #[serde(default)]
    pub compile: Option<Vec<String>>,
    pub run: Vec<String>,
    #[serde(default = "default_timeout_secs")]
    pub timeout_secs: u64,
    #[serde(default = "default_memory_mb")]
    pub memory_mb: u64,
    #[serde(default)]
    pub allow_network: bool,
    #[serde(default)]
    pub platform: PlatformOverrides,
}

/// Runner metadata enriched with host toolchain availability for the UI.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RunnerInfo {
    #[serde(flatten)]
    pub spec: RunnerSpec,
    pub installed: bool,
    pub resolved_program: Option<String>,
}

/// User/caller options for running a single snippet.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct RunOptions {
    pub stdin: Option<String>,
    pub allow_network: Option<bool>,
    pub timeout_secs: Option<u64>,
    pub max_output_bytes: Option<usize>,
    #[serde(default)]
    pub interactive_stdin: bool,
}

/// Custom user-defined runner TOML file stored in `<vault>/.docrun/runners/<id>.toml`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CustomRunnerFile {
    pub id: String,
    pub display_name: String,
    pub toml_content: String,
}

pub fn list_custom_runner_files(vault_root: &Path) -> Vec<CustomRunnerFile> {
    let dir = vault_root.join(".docrun").join("runners");
    let Ok(entries) = fs::read_dir(dir) else {
        return Vec::new();
    };
    let mut out = Vec::new();
    for entry in entries.flatten() {
        let path = entry.path();
        if path.extension().and_then(|s| s.to_str()) != Some("toml") {
            continue;
        }
        let Ok(raw) = fs::read_to_string(&path) else {
            continue;
        };
        if let Ok(spec) = toml::from_str::<RunnerSpec>(&raw) {
            out.push(CustomRunnerFile {
                id: spec.id,
                display_name: spec.display_name,
                toml_content: raw,
            });
        }
    }
    out.sort_by(|a, b| a.id.cmp(&b.id));
    out
}

pub fn save_custom_runner_toml(
    vault_root: &Path,
    toml_content: &str,
) -> Result<CustomRunnerFile, String> {
    let spec: RunnerSpec = toml::from_str(toml_content)
        .map_err(|e| format!("TOML 语法或字段校验失败：{e}"))?;
    let clean_id: String = spec
        .id
        .trim()
        .to_ascii_lowercase()
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_'))
        .collect();
    if clean_id.is_empty() {
        return Err("语言 id 不能为空，且仅允许英文字母、数字、- 和 _".to_string());
    }
    if spec.run.is_empty() {
        return Err("run 命令数组不能为空".to_string());
    }
    let dir = vault_root.join(".docrun").join("runners");
    fs::create_dir_all(&dir).map_err(|e| format!("无法创建自定义 Runner 目录: {e}"))?;
    let path = dir.join(format!("{clean_id}.toml"));
    fs::write(&path, toml_content).map_err(|e| format!("保存 Runner 配置失败: {e}"))?;
    Ok(CustomRunnerFile {
        id: clean_id,
        display_name: spec.display_name,
        toml_content: toml_content.to_string(),
    })
}

pub fn delete_custom_runner_toml(vault_root: &Path, id: &str) -> Result<bool, String> {
    let clean_id: String = id
        .trim()
        .to_ascii_lowercase()
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_'))
        .collect();
    if clean_id.is_empty() {
        return Err("无效的 Runner id".to_string());
    }
    let path = vault_root
        .join(".docrun")
        .join("runners")
        .join(format!("{clean_id}.toml"));
    if path.is_file() {
        fs::remove_file(&path).map_err(|e| format!("删除 Runner 配置失败: {e}"))?;
        return Ok(true);
    }
    Ok(false)
}

fn default_timeout_secs() -> u64 {
    10
}

fn default_memory_mb() -> u64 {
    256
}

impl RunnerSpec {
    /// Resolve the effective compile & run commands for the current OS.
    pub fn effective_commands(&self) -> (Option<&[String]>, &[String], &str) {
        let override_cfg = if cfg!(target_os = "windows") {
            self.platform.windows.as_ref()
        } else if cfg!(target_os = "macos") {
            self.platform.macos.as_ref()
        } else {
            self.platform.linux.as_ref()
        };

        let compile = override_cfg
            .and_then(|o| o.compile.as_deref())
            .or(self.compile.as_deref());
        let run = override_cfg
            .and_then(|o| o.run.as_deref())
            .unwrap_or(&self.run);
        let bin_ext = override_cfg
            .and_then(|o| o.bin_ext.as_deref())
            .unwrap_or(if cfg!(target_os = "windows") {
                ".exe"
            } else {
                ""
            });

        (compile, run, bin_ext)
    }

    /// Primary executable required on the host (compiler if compiled, otherwise interpreter).
    pub fn primary_program(&self) -> Option<&str> {
        let (compile, run, _) = self.effective_commands();
        let first = compile
            .and_then(|c| c.first())
            .or_else(|| run.first())
            .map(|s| s.as_str())?;
        if first == "{out}" || first == "{file}" {
            None
        } else {
            Some(first)
        }
    }

    pub fn probe_info(&self) -> RunnerInfo {
        if self.run.first().map(|s| s.as_str()) == Some("__builtin_sql__") {
            return RunnerInfo {
                spec: self.clone(),
                installed: true,
                resolved_program: Some("内置 SQLite 内存沙箱（零外部依赖）".into()),
            };
        }
        let resolved = self
            .primary_program()
            .and_then(find_executable_in_path)
            .map(|p| p.to_string_lossy().into_owned());
        RunnerInfo {
            spec: self.clone(),
            installed: resolved.is_some(),
            resolved_program: resolved,
        }
    }
}

/// Registry storing all loaded language runner specs and alias lookups.
#[derive(Debug, Default)]
pub struct RunnerRegistry {
    specs: HashMap<String, RunnerSpec>,
    aliases: HashMap<String, String>,
}

impl RunnerRegistry {
    pub fn load_from_dir(dir: &Path) -> Result<Self, RunnerError> {
        let mut registry = Self::default();
        registry.load_overlay_dir(dir)?;
        Ok(registry)
    }

    /// Load all `*.toml` runner specs from `dir`, overriding any existing spec with the same `id`.
    /// Returns the number of runner files loaded; returns `Ok(0)` if `dir` does not exist.
    pub fn load_overlay_dir(&mut self, dir: &Path) -> Result<usize, RunnerError> {
        if !dir.exists() {
            return Ok(0);
        }

        let entries = fs::read_dir(dir).map_err(|source| RunnerError::Io {
            path: dir.display().to_string(),
            source,
        })?;

        let mut loaded = 0usize;
        for entry in entries.flatten() {
            let path = entry.path();
            if path.extension().and_then(|e| e.to_str()) != Some("toml") {
                continue;
            }
            let raw = fs::read_to_string(&path).map_err(|source| RunnerError::Io {
                path: path.display().to_string(),
                source,
            })?;
            let spec: RunnerSpec = toml::from_str(&raw).map_err(|source| RunnerError::Parse {
                path: path.display().to_string(),
                source,
            })?;
            self.register(spec);
            loaded += 1;
        }

        Ok(loaded)
    }

    pub fn register(&mut self, spec: RunnerSpec) {
        let id_key = spec.id.to_lowercase();
        for alias in &spec.aliases {
            self.aliases.insert(alias.to_lowercase(), id_key.clone());
        }
        self.specs.insert(id_key, spec);
    }

    pub fn resolve(&self, lang: &str) -> Result<&RunnerSpec, RunnerError> {
        let key = lang.trim().to_lowercase();
        if let Some(spec) = self.specs.get(&key) {
            return Ok(spec);
        }
        if let Some(target_id) = self.aliases.get(&key) {
            if let Some(spec) = self.specs.get(target_id) {
                return Ok(spec);
            }
        }
        Err(RunnerError::UnknownLanguage(lang.to_string()))
    }

    pub fn list(&self) -> Vec<&RunnerSpec> {
        let mut items: Vec<&RunnerSpec> = self.specs.values().collect();
        items.sort_by(|a, b| a.id.cmp(&b.id));
        items
    }

    pub fn list_with_status(&self) -> Vec<RunnerInfo> {
        self.list().into_iter().map(|s| s.probe_info()).collect()
    }
}

/// Orchestrate compiling (if applicable) and running a code snippet inside `backend`.
/// Emits `RunEvent::Stage`, `Stdout`, `Stderr`, `Truncated`, and always finishes with `Finished`.
pub async fn execute_snippet(
    spec: &RunnerSpec,
    code: &str,
    options: RunOptions,
    backend: Arc<dyn SandboxBackend>,
    event_tx: mpsc::Sender<RunEvent>,
    cancel: CancellationToken,
) -> Result<ExecOutcome, RunnerError> {
    execute_snippet_with_stdin(spec, code, options, backend, None, event_tx, cancel).await
}

/// Same as `execute_snippet`, with an optional live interactive `stdin` channel.
pub async fn execute_snippet_with_stdin(
    spec: &RunnerSpec,
    code: &str,
    options: RunOptions,
    backend: Arc<dyn SandboxBackend>,
    live_stdin_rx: Option<mpsc::Receiver<String>>,
    event_tx: mpsc::Sender<RunEvent>,
    cancel: CancellationToken,
) -> Result<ExecOutcome, RunnerError> {
    if spec.run.first().map(|s| s.as_str()) == Some("__builtin_sql__") {
        let timeout_secs = options.timeout_secs.unwrap_or(spec.timeout_secs);
        return execute_sql_snippet(code, timeout_secs, event_tx, cancel).await;
    }

    let started = Instant::now();
    let tempdir = TempDir::new().map_err(|source| RunnerError::Io {
        path: "tempdir".to_string(),
        source,
    })?;
    let workdir = tempdir.path().to_path_buf();

    let (compile_tpl, run_tpl, bin_ext) = spec.effective_commands();
    let src_rel = format!("main.{}", spec.file_ext);
    let out_rel = format!("./main{bin_ext}");

    let prepared = prepare_snippet(&spec.id, code);
    if prepared.wrapped {
        let note = prepared.note.clone().unwrap_or_default();
        let _ = event_tx
            .send(RunEvent::Stage {
                name: format!("wrapped:{note}"),
            })
            .await;
    }

    fs::write(workdir.join(&src_rel), &prepared.code).map_err(|source| RunnerError::Io {
        path: workdir.join(&src_rel).display().to_string(),
        source,
    })?;

    // If synthetic header lines were prepended (e.g. Rust / Go), remap stderr line numbers
    // so compiler diagnostics highlight the exact line in the user's original snippet.
    let (inner_tx, remap_handle) = if prepared.line_offset > 0 {
        let (tx, mut rx) = mpsc::channel::<RunEvent>(64);
        let outer_tx = event_tx.clone();
        let src_name = src_rel.clone();
        let offset = prepared.line_offset;
        let handle = tokio::spawn(async move {
            while let Some(ev) = rx.recv().await {
                let mapped = match ev {
                    RunEvent::Stderr { chunk } => RunEvent::Stderr {
                        chunk: remap_stderr_lines(&chunk, &src_name, offset),
                    },
                    other => other,
                };
                if outer_tx.send(mapped).await.is_err() {
                    break;
                }
            }
        });
        (tx, Some(handle))
    } else {
        (event_tx.clone(), None)
    };

    let mut policy = SandboxPolicy {
        allow_network: options.allow_network.unwrap_or(spec.allow_network),
        timeout: Duration::from_secs(options.timeout_secs.unwrap_or(spec.timeout_secs)),
        memory_limit_mb: spec.memory_mb,
        ..SandboxPolicy::default()
    };
    if let Some(max_out) = options.max_output_bytes {
        policy.max_output_bytes = max_out;
    }

    let mut env_pairs: Vec<(String, String)> = if cfg!(target_os = "windows") {
        vec![
            (
                "GOCACHE".into(),
                workdir.join(".gocache").to_string_lossy().into_owned(),
            ),
            (
                "GOPATH".into(),
                workdir.join(".gopath").to_string_lossy().into_owned(),
            ),
        ]
    } else {
        vec![
            ("GOCACHE".into(), "/tmp/gocache".into()),
            ("GOPATH".into(), "/tmp/gopath".into()),
        ]
    };
    let mut path_dirs: Vec<String> = if cfg!(target_os = "windows") {
        Vec::new()
    } else if cfg!(target_os = "macos") {
        vec![
            "/opt/homebrew/bin".into(),
            "/usr/local/bin".into(),
            "/usr/bin".into(),
            "/bin".into(),
        ]
    } else {
        vec![
            "/usr/local/bin".into(),
            "/usr/bin".into(),
            "/bin".into(),
        ]
    };

    // Prepare compile stage if configured.
    let compile_cmd = if let Some(tpl) = compile_tpl {
        let expanded = expand_template(tpl, &src_rel, &out_rel);
        let resolved = resolve_command_program(
            &spec.id,
            &expanded,
            &workdir,
            &mut policy.extra_ro_paths,
            &mut path_dirs,
            &mut env_pairs,
        )?;
        Some(resolved)
    } else {
        None
    };

    // Prepare run stage.
    let expanded_run = expand_template(run_tpl, &src_rel, &out_rel);
    let mut run_cmd = resolve_command_program(
        &spec.id,
        &expanded_run,
        &workdir,
        &mut policy.extra_ro_paths,
        &mut path_dirs,
        &mut env_pairs,
    )?;

    let joined_path = dedup_join_path(&path_dirs);
    env_pairs.push(("PATH".into(), joined_path));

    // Stage 1: Compile (always strictly offline even if runtime allows network).
    if let Some(mut c_cmd) = compile_cmd {
        c_cmd.env = env_pairs.clone();
        let _ = event_tx
            .send(RunEvent::Stage {
                name: "compiling".into(),
            })
            .await;

        let mut compile_policy = policy.clone();
        compile_policy.allow_network = false;

        let (_tx, rx) = mpsc::channel(1);
        let outcome = backend
            .execute(c_cmd, compile_policy, rx, inner_tx.clone(), cancel.clone())
            .await
            .map_err(|e| RunnerError::Execution(e.to_string()))?;

        if outcome.timed_out || outcome.cancelled || outcome.exit_code != Some(0) {
            drop(inner_tx);
            if let Some(h) = remap_handle {
                let _ = h.await;
            }
            let final_outcome = ExecOutcome {
                exit_code: outcome.exit_code,
                elapsed_ms: started.elapsed().as_millis() as u64,
                timed_out: outcome.timed_out,
                cancelled: outcome.cancelled,
            };
            let _ = event_tx
                .send(RunEvent::Finished {
                    exit_code: final_outcome.exit_code,
                    elapsed_ms: final_outcome.elapsed_ms,
                    timed_out: final_outcome.timed_out,
                    cancelled: final_outcome.cancelled,
                })
                .await;
            return Ok(final_outcome);
        }
    }

    // Stage 2: Run
    run_cmd.env = env_pairs;
    let _ = event_tx
        .send(RunEvent::Stage {
            name: "running".into(),
        })
        .await;

    let stdin_rx = if let Some(mut live_rx) = live_stdin_rx {
        let (tx, rx) = mpsc::channel(16);
        let initial = options.stdin;
        tokio::spawn(async move {
            if let Some(input) = initial {
                if !input.is_empty() {
                    let _ = tx.send(input).await;
                }
            }
            while let Some(chunk) = live_rx.recv().await {
                if tx.send(chunk).await.is_err() {
                    break;
                }
            }
        });
        rx
    } else {
        let (stdin_tx, stdin_rx) = mpsc::channel(4);
        if let Some(input) = options.stdin {
            if !input.is_empty() {
                let _ = stdin_tx.send(input).await;
            }
        }
        drop(stdin_tx); // Close stdin so programs expecting EOF finish immediately.
        stdin_rx
    };

    let outcome = backend
        .execute(run_cmd, policy, stdin_rx, inner_tx.clone(), cancel)
        .await
        .map_err(|e| RunnerError::Execution(e.to_string()))?;

    drop(inner_tx);
    if let Some(h) = remap_handle {
        let _ = h.await;
    }

    let final_outcome = ExecOutcome {
        exit_code: outcome.exit_code,
        elapsed_ms: started.elapsed().as_millis() as u64,
        timed_out: outcome.timed_out,
        cancelled: outcome.cancelled,
    };
    let _ = event_tx
        .send(RunEvent::Finished {
            exit_code: final_outcome.exit_code,
            elapsed_ms: final_outcome.elapsed_ms,
            timed_out: final_outcome.timed_out,
            cancelled: final_outcome.cancelled,
        })
        .await;

    Ok(final_outcome)
}

fn expand_template(tpl: &[String], file_rel: &str, out_rel: &str) -> Vec<String> {
    tpl.iter()
        .map(|arg| arg.replace("{file}", file_rel).replace("{out}", out_rel))
        .collect()
}

fn resolve_command_program(
    lang: &str,
    argv: &[String],
    workdir: &Path,
    extra_ro_paths: &mut Vec<PathBuf>,
    path_dirs: &mut Vec<String>,
    env_pairs: &mut Vec<(String, String)>,
) -> Result<ExecCommand, RunnerError> {
    let program = argv
        .first()
        .ok_or_else(|| RunnerError::Execution("empty runner command".into()))?;
    let args = argv[1..].to_vec();

    // Relative binary produced in workspace (e.g. `./main`).
    if program.starts_with("./") || program.starts_with(".\\") {
        return Ok(ExecCommand {
            program: program.clone(),
            args,
            workdir: workdir.to_path_buf(),
            env: Vec::new(),
        });
    }

    let found = find_executable_in_path(program).ok_or_else(|| RunnerError::ToolchainNotFound {
        lang: lang.to_string(),
        program: program.clone(),
    })?;

    let canonical = fs::canonicalize(&found).unwrap_or_else(|_| found.clone());
    register_toolchain_mounts(&found, &canonical, program, extra_ro_paths, path_dirs, env_pairs);

    // Keep `found` (not `canonical`) as argv[0] so multi-call symlinks like `rustc -> rustup`
    // or Python virtualenv shims preserve their expected binary name inside the sandbox.
    Ok(ExecCommand {
        program: found.to_string_lossy().into_owned(),
        args,
        workdir: workdir.to_path_buf(),
        env: Vec::new(),
    })
}

/// Mount user-installed toolchain directories read-only without ever mounting `$HOME` itself.
fn register_toolchain_mounts(
    found: &Path,
    canonical: &Path,
    program_name: &str,
    extra_ro_paths: &mut Vec<PathBuf>,
    path_dirs: &mut Vec<String>,
    env_pairs: &mut Vec<(String, String)>,
) {
    let home = env::var_os("HOME").map(PathBuf::from);

    for candidate in [found, canonical] {
        if let Some(bin_dir) = candidate.parent() {
            path_dirs.push(bin_dir.to_string_lossy().into_owned());
            if let Some(mount_root) = safe_toolchain_root(bin_dir, home.as_deref()) {
                extra_ro_paths.push(mount_root);
            }
        }
    }

    // Rustup proxies (`rustc` / `cargo`) live in `$CARGO_HOME/bin` and invoke toolchains in `$RUSTUP_HOME`.
    if matches!(program_name, "rustc" | "cargo") {
        let cargo_home = env::var_os("CARGO_HOME")
            .map(PathBuf::from)
            .or_else(|| home.as_ref().map(|h| h.join(".cargo")));
        let rustup_home = env::var_os("RUSTUP_HOME")
            .map(PathBuf::from)
            .or_else(|| home.as_ref().map(|h| h.join(".rustup")));

        if let Some(ch) = cargo_home {
            if ch.exists() {
                env_pairs.push(("CARGO_HOME".into(), ch.to_string_lossy().into_owned()));
                extra_ro_paths.push(ch);
            }
        }
        if let Some(rh) = rustup_home {
            if rh.exists() {
                env_pairs.push(("RUSTUP_HOME".into(), rh.to_string_lossy().into_owned()));
                extra_ro_paths.push(rh);
            }
        }
    }
}

/// Given a binary's parent directory (e.g. `~/.local/node/bin`), return the safest read-only mount root
/// (`~/.local/node`), while refusing to broaden mounts to `/`, `$HOME`, or `$HOME/.local`.
fn safe_toolchain_root(bin_dir: &Path, home: Option<&Path>) -> Option<PathBuf> {
    if bin_dir.starts_with("/usr") || bin_dir.starts_with("/bin") || bin_dir.starts_with("/sbin") {
        return None;
    }
    if bin_dir.file_name().and_then(|n| n.to_str()) == Some("bin") {
        if let Some(parent) = bin_dir.parent() {
            let is_too_broad = parent == Path::new("/")
                || home.map(|h| parent == h || parent == h.join(".local")).unwrap_or(false);
            if !is_too_broad {
                return Some(parent.to_path_buf());
            }
        }
    }
    if home.map(|h| bin_dir == h).unwrap_or(false) {
        return None;
    }
    Some(bin_dir.to_path_buf())
}

/// Locate an executable in `PATH` (also probing common user-space bin dirs like `~/.cargo/bin` and `~/.local/bin`).
pub fn find_executable_in_path(program: &str) -> Option<PathBuf> {
    let direct = Path::new(program);
    if direct.components().count() > 1 {
        return direct.is_file().then(|| direct.to_path_buf());
    }

    let mut search_dirs: Vec<PathBuf> = Vec::new();
    if let Some(path_var) = env::var_os("PATH") {
        search_dirs.extend(env::split_paths(&path_var));
    }
    if let Some(home) = env::var_os("HOME")
        .or_else(|| env::var_os("USERPROFILE"))
        .map(PathBuf::from)
    {
        search_dirs.push(home.join(".cargo").join("bin"));
        search_dirs.push(home.join(".local").join("bin"));
    }
    #[cfg(target_os = "macos")]
    {
        search_dirs.push(PathBuf::from("/opt/homebrew/bin"));
        search_dirs.push(PathBuf::from("/usr/local/bin"));
    }

    for dir in search_dirs {
        let candidate = dir.join(program);
        if candidate.is_file() {
            return Some(candidate);
        }
        #[cfg(target_os = "windows")]
        {
            for ext in ["exe", "cmd", "bat"] {
                let exe = dir.join(format!("{program}.{ext}"));
                if exe.is_file() {
                    return Some(exe);
                }
            }
        }
    }
    None
}

fn dedup_join_path(dirs: &[String]) -> String {
    let mut seen = HashSet::new();
    let mut ordered = Vec::new();
    for d in dirs {
        if !d.is_empty() && seen.insert(d.clone()) {
            ordered.push(d.as_str());
        }
    }
    let sep = if cfg!(target_os = "windows") { ";" } else { ":" };
    ordered.join(sep)
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::TempDir;

    #[test]
    fn test_overlay_dir_adds_and_overrides_runners() {
        let builtin_dir = TempDir::new().unwrap();
        let custom_dir = TempDir::new().unwrap();

        fs::write(
            builtin_dir.path().join("python.toml"),
            r#"
id = "python"
display_name = "Python"
aliases = ["py"]
file_ext = "py"
run = ["python3", "{file}"]
timeout_secs = 10
"#,
        )
        .unwrap();

        fs::write(
            custom_dir.path().join("python.toml"),
            r#"
id = "python"
display_name = "Python Custom"
aliases = ["py", "py3"]
file_ext = "py"
run = ["python3", "-O", "{file}"]
timeout_secs = 20
"#,
        )
        .unwrap();

        fs::write(
            custom_dir.path().join("ruby.toml"),
            r#"
id = "ruby"
display_name = "Ruby"
aliases = ["rb"]
file_ext = "rb"
run = ["ruby", "{file}"]
"#,
        )
        .unwrap();

        let mut reg = RunnerRegistry::load_from_dir(builtin_dir.path()).unwrap();
        assert_eq!(reg.resolve("py").unwrap().timeout_secs, 10);

        let count = reg.load_overlay_dir(custom_dir.path()).unwrap();
        assert_eq!(count, 2);
        assert_eq!(reg.resolve("python").unwrap().display_name, "Python Custom");
        assert_eq!(reg.resolve("py3").unwrap().timeout_secs, 20);
        assert_eq!(reg.resolve("rb").unwrap().id, "ruby");
    }

    #[test]
    fn test_custom_runner_toml_crud_and_validation() {
        let vault = TempDir::new().unwrap();

        // Invalid TOML must fail validation cleanly
        assert!(save_custom_runner_toml(vault.path(), "id = 123\nnot valid toml [").is_err());
        // Empty run array must be rejected
        assert!(save_custom_runner_toml(
            vault.path(),
            r#"
id = "empty"
display_name = "Empty"
file_ext = "txt"
run = []
"#
        )
        .is_err());

        let saved = save_custom_runner_toml(
            vault.path(),
            r#"
id = "lua"
display_name = "Lua"
aliases = ["lua5"]
file_ext = "lua"
run = ["lua", "{file}"]
timeout_secs = 15
"#,
        )
        .unwrap();
        assert_eq!(saved.id, "lua");
        assert_eq!(saved.display_name, "Lua");

        let list = list_custom_runner_files(vault.path());
        assert_eq!(list.len(), 1);
        assert_eq!(list[0].id, "lua");

        assert!(delete_custom_runner_toml(vault.path(), "lua").unwrap());
        assert!(list_custom_runner_files(vault.path()).is_empty());
    }
}
