use std::path::PathBuf;
use std::sync::Arc;

use docrun_runner::{execute_snippet, RunOptions, RunnerRegistry};
use docrun_sandbox::{default_backend, RunEvent, SandboxBackend};
use tokio::sync::mpsc;
use tokio_util::sync::CancellationToken;

fn runners_dir() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../runners")
}

async fn run_and_collect(
    lang: &str,
    code: &str,
    options: RunOptions,
    backend: Arc<dyn SandboxBackend>,
) -> (String, String, bool, Option<i32>, bool) {
    let registry = RunnerRegistry::load_from_dir(&runners_dir()).expect("load runners");
    let spec = registry.resolve(lang).expect("resolve language");

    let (tx, mut rx) = mpsc::channel(64);
    let cancel = CancellationToken::new();

    let handle = tokio::spawn(async move {
        let mut stdout = String::new();
        let mut stderr = String::new();
        let mut truncated = false;
        while let Some(ev) = rx.recv().await {
            match ev {
                RunEvent::Stdout { chunk } => stdout.push_str(&chunk),
                RunEvent::Stderr { chunk } => stderr.push_str(&chunk),
                RunEvent::Truncated => truncated = true,
                _ => {}
            }
        }
        (stdout, stderr, truncated)
    });

    let outcome = execute_snippet(spec, code, options, backend, tx, cancel)
        .await
        .expect("execute_snippet");
    let (stdout, stderr, truncated) = handle.await.expect("collector");
    (stdout, stderr, truncated, outcome.exit_code, outcome.timed_out)
}

#[tokio::test]
async fn test_python_stdout_and_stdin() {
    let backend = default_backend().expect("default backend");
    let code = r#"
name = input().strip()
print(f"Hello, {name}!")
"#;
    let (stdout, stderr, _, exit_code, timed_out) = run_and_collect(
        "py",
        code,
        RunOptions {
            stdin: Some("DocRun\n".into()),
            ..Default::default()
        },
        backend,
    )
    .await;

    assert!(!timed_out);
    assert_eq!(exit_code, Some(0), "stderr: {stderr}");
    assert_eq!(stdout.trim(), "Hello, DocRun!");
}

#[tokio::test]
async fn test_javascript_user_home_node_toolchain() {
    let backend = default_backend().expect("default backend");
    let code = r#"console.log("JS sum =", [1, 2, 3, 4].reduce((a, b) => a + b, 0));"#;
    let (stdout, stderr, _, exit_code, timed_out) =
        run_and_collect("js", code, RunOptions::default(), backend).await;

    assert!(!timed_out);
    assert_eq!(exit_code, Some(0), "stderr: {stderr}");
    assert_eq!(stdout.trim(), "JS sum = 10");
}

#[tokio::test]
async fn test_c_compile_and_run() {
    let backend = default_backend().expect("default backend");
    let code = r#"
#include <stdio.h>
int main(void) {
    printf("C works: %d\n", 6 * 7);
    return 0;
}
"#;
    let (stdout, stderr, _, exit_code, timed_out) =
        run_and_collect("c", code, RunOptions::default(), backend).await;

    assert!(!timed_out);
    assert_eq!(exit_code, Some(0), "stderr: {stderr}");
    assert_eq!(stdout.trim(), "C works: 42");
}

#[tokio::test]
async fn test_rust_compile_and_run() {
    let backend = default_backend().expect("default backend");
    let code = r#"
fn main() {
    println!("Rust works: {}", (1..=5).sum::<i32>());
}
"#;
    let (stdout, stderr, _, exit_code, timed_out) =
        run_and_collect("rs", code, RunOptions::default(), backend).await;

    assert!(!timed_out);
    assert_eq!(exit_code, Some(0), "stderr: {stderr}");
    assert_eq!(stdout.trim(), "Rust works: 15");
}

#[tokio::test]
async fn test_compile_error_captures_stderr() {
    let backend = default_backend().expect("default backend");
    let code = r#"int main() { return missing_var; }"#;
    let (_stdout, stderr, _, exit_code, timed_out) =
        run_and_collect("c", code, RunOptions::default(), backend).await;

    assert!(!timed_out);
    assert_ne!(exit_code, Some(0));
    assert!(
        stderr.contains("missing_var"),
        "expected compiler diagnostic in stderr, got: {stderr}"
    );
}

#[tokio::test]
async fn test_timeout_kills_infinite_loop() {
    let backend = default_backend().expect("default backend");
    let code = "while True:\n    pass\n";
    let (_stdout, _stderr, _, exit_code, timed_out) = run_and_collect(
        "python",
        code,
        RunOptions {
            timeout_secs: Some(1),
            ..Default::default()
        },
        backend,
    )
    .await;

    assert!(timed_out, "infinite loop must time out");
    assert_eq!(exit_code, None);
}

#[tokio::test]
async fn test_output_truncation_protection() {
    let backend = default_backend().expect("default backend");
    let code = "print('A' * 100000)\n";
    let (stdout, stderr, truncated, exit_code, timed_out) = run_and_collect(
        "python",
        code,
        RunOptions {
            max_output_bytes: Some(2048),
            ..Default::default()
        },
        backend,
    )
    .await;

    assert!(!timed_out);
    assert_eq!(exit_code, Some(0), "stderr: {stderr}");
    assert!(truncated, "expected RunEvent::Truncated");
    assert!(stdout.len() <= 2048);
}

#[tokio::test]
async fn test_security_blocks_host_home_read_write_and_env_leak() {
    std::env::set_var("DOCRUN_TEST_SECRET_TOKEN", "super-secret-value");
    let home = std::env::var("HOME").expect("HOME set");

    let backend = default_backend().expect("default backend");
    let code = format!(
        r#"
import os, pathlib, sys
secret = os.environ.get("DOCRUN_TEST_SECRET_TOKEN")
assert secret is None, f"secret leaked: {{secret}}"

home_bashrc = pathlib.Path("{home}/.bashrc")
assert not home_bashrc.exists(), "host .bashrc should not be visible in sandbox"

try:
    pathlib.Path("/usr/docrun_escape_test").write_text("nope")
    sys.exit(2)
except OSError:
    pass

print("SANDBOX_OK")
"#
    );

    let (stdout, stderr, _, exit_code, timed_out) =
        run_and_collect("python", &code, RunOptions::default(), backend).await;

    assert!(!timed_out);
    assert_eq!(exit_code, Some(0), "stderr: {stderr}");
    assert_eq!(stdout.trim(), "SANDBOX_OK");
}

#[tokio::test]
async fn test_security_blocks_network_by_default() {
    let backend = default_backend().expect("default backend");
    let code = r#"
import socket, sys
s = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
s.settimeout(1.5)
try:
    s.connect(("1.1.1.1", 80))
    print("CONNECTED")
    sys.exit(1)
except OSError as e:
    print("NET_BLOCKED", type(e).__name__)
"#;

    let (stdout, stderr, _, exit_code, timed_out) = run_and_collect(
        "python",
        code,
        RunOptions {
            allow_network: Some(false),
            ..Default::default()
        },
        backend,
    )
    .await;

    assert!(!timed_out);
    assert_eq!(exit_code, Some(0), "stderr: {stderr}");
    assert!(stdout.contains("NET_BLOCKED"), "stdout: {stdout}");
}

#[cfg(target_os = "linux")]
#[tokio::test]
async fn test_landlock_fallback_blocks_home_read() {
    let home = std::env::var("HOME").expect("HOME set");
    let backend: Arc<dyn SandboxBackend> = Arc::new(docrun_sandbox::linux::LandlockBackend);
    let code = format!(
        r#"
import pathlib, sys
try:
    pathlib.Path("{home}/.bashrc").read_text()
    sys.exit(2)
except PermissionError:
    print("LANDLOCK_BLOCKED")
"#
    );

    let (stdout, stderr, _, exit_code, timed_out) =
        run_and_collect("python", &code, RunOptions::default(), backend).await;

    assert!(!timed_out);
    assert_eq!(exit_code, Some(0), "stderr: {stderr}");
    assert_eq!(stdout.trim(), "LANDLOCK_BLOCKED");
}

#[tokio::test]
async fn test_partial_rust_snippets_run_without_main() {
    let backend = default_backend().expect("default backend");

    // 1. Multi-statement fragment without fn main()
    let frag = r#"
let nums = [1, 2, 3, 4, 5];
let sum: i32 = nums.iter().sum();
println!("frag sum = {sum}");
"#;
    let (stdout, stderr, _, exit_code, timed_out) =
        run_and_collect("rust", frag, RunOptions::default(), Arc::clone(&backend)).await;
    assert!(!timed_out);
    assert_eq!(exit_code, Some(0), "stderr: {stderr}");
    assert_eq!(stdout.trim(), "frag sum = 15");

    // 2. Fragment using `?` error propagation without fn main()
    let try_frag = r#"let n: i32 = "42".parse()?; println!("parsed = {n}");"#;
    let (stdout, stderr, _, exit_code, _) =
        run_and_collect("rust", try_frag, RunOptions::default(), Arc::clone(&backend)).await;
    assert_eq!(exit_code, Some(0), "stderr: {stderr}");
    assert_eq!(stdout.trim(), "parsed = 42");

    // 3. Single bare expression
    let (stdout, stderr, _, exit_code, _) =
        run_and_collect("rust", "6 * 7", RunOptions::default(), Arc::clone(&backend)).await;
    assert_eq!(exit_code, Some(0), "stderr: {stderr}");
    assert_eq!(stdout.trim(), "42");

    // 4. Error line number in wrapped snippet maps back to user's original line 2
    let err_frag = "let ok = 1;\nprintln!(\"{}\", unknown_var);";
    let (_stdout, stderr, _, exit_code, _) =
        run_and_collect("rust", err_frag, RunOptions::default(), backend).await;
    assert_ne!(exit_code, Some(0));
    assert!(
        stderr.contains("main.rs:2:"),
        "expected remapped line 2 in stderr, got: {stderr}"
    );
}

#[tokio::test]
async fn test_partial_c_and_cpp_snippets_run_without_headers_or_main() {
    let backend = default_backend().expect("default backend");

    // C fragment with helper function + printf + math.h sqrt, no #include, no main()
    let c_frag = r#"
int add(int a, int b) {
    return a + b;
}
int r = (int)sqrt(16.0);
printf("c_frag=%d\n", add(38, r));
"#;
    let (stdout, stderr, _, exit_code, _) =
        run_and_collect("c", c_frag, RunOptions::default(), Arc::clone(&backend)).await;
    assert_eq!(exit_code, Some(0), "stderr: {stderr}");
    assert_eq!(stdout.trim(), "c_frag=42");

    // C++ fragment using vector/sort/cout with zero headers and no main()
    let cpp_frag = r#"
vector<int> v = {30, 10, 20};
sort(v.begin(), v.end());
cout << "cpp_frag=" << v[0] << "," << v[2] << endl;
"#;
    let (stdout, stderr, _, exit_code, _) =
        run_and_collect("cpp", cpp_frag, RunOptions::default(), backend).await;
    assert_eq!(exit_code, Some(0), "stderr: {stderr}");
    assert_eq!(stdout.trim(), "cpp_frag=10,30");
}

#[tokio::test]
async fn test_partial_python_js_and_bash_snippets() {
    let backend = default_backend().expect("default backend");

    // Python interactive REPL prompt copied from docs
    let py_repl = ">>> nums = [1, 2, 3]\n>>> print(sum(nums))\n6\n";
    let (stdout, stderr, _, exit_code, _) =
        run_and_collect("python", py_repl, RunOptions::default(), Arc::clone(&backend)).await;
    assert_eq!(exit_code, Some(0), "stderr: {stderr}");
    assert_eq!(stdout.trim(), "6");

    // Python single bare expression
    let (stdout, stderr, _, exit_code, _) =
        run_and_collect("python", "2 ** 10", RunOptions::default(), Arc::clone(&backend)).await;
    assert_eq!(exit_code, Some(0), "stderr: {stderr}");
    assert_eq!(stdout.trim(), "1024");

    // JavaScript single bare expression
    let (stdout, stderr, _, exit_code, _) = run_and_collect(
        "js",
        "[1, 2, 3].map(x => x * 10).join('-')",
        RunOptions::default(),
        Arc::clone(&backend),
    )
    .await;
    assert_eq!(exit_code, Some(0), "stderr: {stderr}");
    assert_eq!(stdout.trim(), "10-20-30");

    // Bash with `$ ` terminal prompt copied from tutorial
    let (stdout, stderr, _, exit_code, _) =
        run_and_collect("bash", "$ echo bash_frag_ok", RunOptions::default(), backend).await;
    assert_eq!(exit_code, Some(0), "stderr: {stderr}");
    assert_eq!(stdout.trim(), "bash_frag_ok");
}

#[tokio::test]
async fn test_non_main_functions_and_expressions_across_languages() {
    let backend = default_backend().expect("default backend");

    // 1. Rust: non-main function returning value + #[test] + trailing expression + struct/impl
    let rs_fn = r#"
fn helper(x: i32) -> i32 { x * 2 }
fn answer() -> i32 {
    helper(21)
}
"#;
    let (stdout, stderr, _, exit_code, _) =
        run_and_collect("rust", rs_fn, RunOptions::default(), Arc::clone(&backend)).await;
    assert_eq!(exit_code, Some(0), "rust fn stderr: {stderr}");
    assert_eq!(stdout.trim(), "42");

    let rs_test = r#"
#[test]
fn check_math() {
    assert_eq!(6 * 7, 42);
}
"#;
    let (stdout, stderr, _, exit_code, _) =
        run_and_collect("rust", rs_test, RunOptions::default(), Arc::clone(&backend)).await;
    assert_eq!(exit_code, Some(0), "rust test stderr: {stderr}");
    assert!(stdout.contains("test check_math ... ok"), "stdout: {stdout}");

    let rs_struct = r#"
#[derive(Debug)]
struct Point { x: i32, y: i32 }
impl Point {
    fn sum(&self) -> i32 { self.x + self.y }
}
let p = Point { x: 19, y: 23 };
p.sum()
"#;
    let (stdout, stderr, _, exit_code, _) =
        run_and_collect("rust", rs_struct, RunOptions::default(), Arc::clone(&backend)).await;
    assert_eq!(exit_code, Some(0), "rust struct stderr: {stderr}");
    assert_eq!(stdout.trim(), "42");

    // 2. C: non-main zero-arg function + bare expression
    let c_fn = r#"
int answer(void) {
    return 6 * 7;
}
"#;
    let (stdout, stderr, _, exit_code, _) =
        run_and_collect("c", c_fn, RunOptions::default(), Arc::clone(&backend)).await;
    assert_eq!(exit_code, Some(0), "c fn stderr: {stderr}");
    assert_eq!(stdout.trim(), "42");

    let (stdout, stderr, _, exit_code, _) =
        run_and_collect("c", "sqrt(144.0)", RunOptions::default(), Arc::clone(&backend)).await;
    assert_eq!(exit_code, Some(0), "c expr stderr: {stderr}");
    assert_eq!(stdout.trim(), "12");

    // 3. C++: default-arg function returning vector, class-only method, bare expression
    let cpp_fn = r#"
vector<int> build(int n = 3) {
    vector<int> v;
    for (int i = 1; i <= n; ++i) v.push_back(i * 10);
    return v;
}
"#;
    let (stdout, stderr, _, exit_code, _) =
        run_and_collect("cpp", cpp_fn, RunOptions::default(), Arc::clone(&backend)).await;
    assert_eq!(exit_code, Some(0), "cpp fn stderr: {stderr}");
    assert_eq!(stdout.trim(), "[10, 20, 30]");

    let cpp_cls = r#"
class Greeter {
public:
    string demo() {
        return "hello_cpp_class";
    }
};
"#;
    let (stdout, stderr, _, exit_code, _) =
        run_and_collect("cpp", cpp_cls, RunOptions::default(), Arc::clone(&backend)).await;
    assert_eq!(exit_code, Some(0), "cpp cls stderr: {stderr}");
    assert_eq!(stdout.trim(), "hello_cpp_class");

    let (stdout, stderr, _, exit_code, _) = run_and_collect(
        "cpp",
        r#"string("doc") + "run""#,
        RunOptions::default(),
        Arc::clone(&backend),
    )
    .await;
    assert_eq!(exit_code, Some(0), "cpp expr stderr: {stderr}");
    assert_eq!(stdout.trim(), "docrun");

    // 4. Python: function-only, async function-only, trailing expression
    let py_fn = "def answer():\n    return 6 * 7\n";
    let (stdout, stderr, _, exit_code, _) =
        run_and_collect("python", py_fn, RunOptions::default(), Arc::clone(&backend)).await;
    assert_eq!(exit_code, Some(0), "py fn stderr: {stderr}");
    assert_eq!(stdout.trim(), "42");

    let py_async = "async def fetch():\n    return 'async_ok'\n";
    let (stdout, stderr, _, exit_code, _) =
        run_and_collect("python", py_async, RunOptions::default(), Arc::clone(&backend)).await;
    assert_eq!(exit_code, Some(0), "py async stderr: {stderr}");
    assert_eq!(stdout.trim(), "async_ok");

    let py_trail = "a = 20\nb = 22\na + b\n";
    let (stdout, stderr, _, exit_code, _) =
        run_and_collect("python", py_trail, RunOptions::default(), Arc::clone(&backend)).await;
    assert_eq!(exit_code, Some(0), "py trail stderr: {stderr}");
    assert_eq!(stdout.trim(), "42");

    // 5. JavaScript & TypeScript: function-only, top-level await, TypeScript expression
    let ts_fn = r#"
function doubleSum(a: number = 10, b: number = 11): number {
    return (a + b) * 2;
}
"#;
    let (stdout, stderr, _, exit_code, _) =
        run_and_collect("ts", ts_fn, RunOptions::default(), Arc::clone(&backend)).await;
    assert_eq!(exit_code, Some(0), "ts fn stderr: {stderr}");
    assert_eq!(stdout.trim(), "42");

    let js_await = r#"
const val = await Promise.resolve("awaited_ok");
console.log(val);
"#;
    let (stdout, stderr, _, exit_code, _) =
        run_and_collect("js", js_await, RunOptions::default(), Arc::clone(&backend)).await;
    assert_eq!(exit_code, Some(0), "js await stderr: {stderr}");
    assert_eq!(stdout.trim(), "awaited_ok");

    let (stdout, stderr, _, exit_code, _) = run_and_collect(
        "ts",
        "[1, 2, 3].map((n: number) => n * n).join(',')",
        RunOptions::default(),
        backend,
    )
    .await;
    assert_eq!(exit_code, Some(0), "ts expr stderr: {stderr}");
    assert_eq!(stdout.trim(), "1,4,9");
}
