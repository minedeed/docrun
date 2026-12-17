use std::time::{Duration, Instant};

use docrun_sandbox::{ExecOutcome, RunEvent};
use rusqlite::types::ValueRef;
use rusqlite::Connection;
use serde::{Deserialize, Serialize};
use tokio::sync::mpsc;
use tokio_util::sync::CancellationToken;

use crate::RunnerError;

pub const SQL_TABLE_PREFIX: &str = "__DOCRUN_SQL_TABLE__:";
const MAX_SQL_ROWS: usize = 500;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SqlTablePayload {
    pub columns: Vec<String>,
    pub rows: Vec<Vec<String>>,
    pub truncated: bool,
    pub total_rows: usize,
}

/// Split a SQL script into individual statements while respecting single/double quotes and comments.
pub fn split_sql_statements(sql: &str) -> Vec<String> {
    let mut stmts = Vec::new();
    let mut cur = String::new();
    let chars: Vec<char> = sql.chars().collect();
    let mut i = 0;
    let mut in_single = false;
    let mut in_double = false;
    let mut in_line_comment = false;
    let mut in_block_comment = false;

    while i < chars.len() {
        let c = chars[i];
        let next = chars.get(i + 1).copied();

        if in_line_comment {
            cur.push(c);
            if c == '\n' {
                in_line_comment = false;
            }
            i += 1;
            continue;
        }
        if in_block_comment {
            cur.push(c);
            if c == '*' && next == Some('/') {
                cur.push('/');
                in_block_comment = false;
                i += 2;
                continue;
            }
            i += 1;
            continue;
        }
        if in_single {
            cur.push(c);
            if c == '\'' {
                if next == Some('\'') {
                    cur.push('\'');
                    i += 2;
                    continue;
                }
                in_single = false;
            }
            i += 1;
            continue;
        }
        if in_double {
            cur.push(c);
            if c == '"' {
                if next == Some('"') {
                    cur.push('"');
                    i += 2;
                    continue;
                }
                in_double = false;
            }
            i += 1;
            continue;
        }

        if c == '-' && next == Some('-') {
            in_line_comment = true;
            cur.push(c);
            cur.push('-');
            i += 2;
            continue;
        }
        if c == '/' && next == Some('*') {
            in_block_comment = true;
            cur.push(c);
            cur.push('*');
            i += 2;
            continue;
        }
        if c == '\'' {
            in_single = true;
            cur.push(c);
            i += 1;
            continue;
        }
        if c == '"' {
            in_double = true;
            cur.push(c);
            i += 1;
            continue;
        }
        if c == ';' {
            let trimmed = cur.trim();
            if !trimmed.is_empty() && !is_only_comments(trimmed) {
                stmts.push(trimmed.to_string());
            }
            cur.clear();
            i += 1;
            continue;
        }
        cur.push(c);
        i += 1;
    }

    let trimmed = cur.trim();
    if !trimmed.is_empty() && !is_only_comments(trimmed) {
        stmts.push(trimmed.to_string());
    }
    stmts
}

fn is_only_comments(s: &str) -> bool {
    for line in s.lines() {
        let t = line.trim();
        if !t.is_empty() && !t.starts_with("--") {
            return false;
        }
    }
    true
}

fn format_value(val: ValueRef<'_>) -> String {
    match val {
        ValueRef::Null => "NULL".to_string(),
        ValueRef::Integer(n) => n.to_string(),
        ValueRef::Real(f) => {
            if f.fract() == 0.0 && f.abs() < 1e15 {
                format!("{f:.1}")
            } else {
                f.to_string()
            }
        }
        ValueRef::Text(bytes) => String::from_utf8_lossy(bytes).into_owned(),
        ValueRef::Blob(bytes) => format!("<BLOB {} bytes>", bytes.len()),
    }
}

/// Execute a SQL snippet inside a completely isolated in-memory SQLite database.
/// Requires zero external tools and works identically on Linux, macOS, Windows, and mobile.
pub async fn execute_sql_snippet(
    code: &str,
    timeout_secs: u64,
    event_tx: mpsc::Sender<RunEvent>,
    cancel: CancellationToken,
) -> Result<ExecOutcome, RunnerError> {
    let started = Instant::now();
    let _ = event_tx
        .send(RunEvent::Stage {
            name: "running".into(),
        })
        .await;

    let sql_owned = code.to_string();
    let tx_bg = event_tx.clone();
    let cancel_bg = cancel.clone();
    let timeout = Duration::from_secs(timeout_secs.clamp(1, 30));

    let res = tokio::task::spawn_blocking(move || -> (Option<i32>, bool, bool, Vec<RunEvent>) {
        let mut events = Vec::new();
        let conn = match Connection::open_in_memory() {
            Ok(c) => c,
            Err(e) => {
                events.push(RunEvent::Stderr {
                    chunk: format!("SQLite 初始化失败: {e}\n"),
                });
                return (Some(1), false, false, events);
            }
        };

        let interrupt = conn.get_interrupt_handle();
        let deadline = Instant::now() + timeout;
        let statements = split_sql_statements(&sql_owned);
        if statements.is_empty() {
            events.push(RunEvent::Stdout {
                chunk: "(无可执行 SQL 语句)\n".into(),
            });
            return (Some(0), false, false, events);
        }

        let mut table_count = 0usize;
        let mut total_changes = 0usize;

        for (idx, stmt_sql) in statements.iter().enumerate() {
            if cancel_bg.is_cancelled() {
                interrupt.interrupt();
                return (None, false, true, events);
            }
            if Instant::now() > deadline {
                interrupt.interrupt();
                return (None, true, false, events);
            }

            let mut stmt = match conn.prepare(stmt_sql) {
                Ok(s) => s,
                Err(e) => {
                    events.push(RunEvent::Stderr {
                        chunk: format!("SQL 错误 (第 {} 条语句): {e}\n", idx + 1),
                    });
                    return (Some(1), false, false, events);
                }
            };

            let col_count = stmt.column_count();
            if col_count > 0 {
                let columns: Vec<String> = (0..col_count)
                    .map(|c| stmt.column_name(c).unwrap_or("?").to_string())
                    .collect();

                let mut rows_out: Vec<Vec<String>> = Vec::new();
                let mut total_rows = 0usize;
                let mut truncated = false;

                let mut query_rows = match stmt.query([]) {
                    Ok(r) => r,
                    Err(e) => {
                        events.push(RunEvent::Stderr {
                            chunk: format!("SQL 查询失败 (第 {} 条语句): {e}\n", idx + 1),
                        });
                        return (Some(1), false, false, events);
                    }
                };

                loop {
                    if cancel_bg.is_cancelled() {
                        return (None, false, true, events);
                    }
                    if Instant::now() > deadline {
                        return (None, true, false, events);
                    }
                    match query_rows.next() {
                        Ok(Some(row)) => {
                            total_rows += 1;
                            if rows_out.len() < MAX_SQL_ROWS {
                                let mut vals = Vec::with_capacity(col_count);
                                for c in 0..col_count {
                                    let v = row.get_ref(c).unwrap_or(ValueRef::Null);
                                    vals.push(format_value(v));
                                }
                                rows_out.push(vals);
                            } else {
                                truncated = true;
                            }
                        }
                        Ok(None) => break,
                        Err(e) => {
                            events.push(RunEvent::Stderr {
                                chunk: format!("SQL 读取行失败: {e}\n"),
                            });
                            return (Some(1), false, false, events);
                        }
                    }
                }

                table_count += 1;
                let payload = SqlTablePayload {
                    columns,
                    rows: rows_out,
                    truncated,
                    total_rows,
                };
                if let Ok(json) = serde_json::to_string(&payload) {
                    events.push(RunEvent::Stdout {
                        chunk: format!("{SQL_TABLE_PREFIX}{json}\n"),
                    });
                }
            } else {
                match stmt.execute([]) {
                    Ok(changed) => {
                        total_changes += changed;
                    }
                    Err(e) => {
                        events.push(RunEvent::Stderr {
                            chunk: format!("SQL 执行失败 (第 {} 条语句): {e}\n", idx + 1),
                        });
                        return (Some(1), false, false, events);
                    }
                }
            }
        }

        if table_count == 0 {
            events.push(RunEvent::Stdout {
                chunk: format!(
                    "执行完成：共执行 {} 条 SQL 语句，影响 {} 行。\n",
                    statements.len(),
                    total_changes
                ),
            });
        }

        (Some(0), false, false, events)
    })
    .await
    .map_err(|e| RunnerError::Execution(e.to_string()))?;

    let (exit_code, timed_out, cancelled, events) = res;
    for ev in events {
        let _ = tx_bg.send(ev).await;
    }

    let final_outcome = ExecOutcome {
        exit_code,
        elapsed_ms: started.elapsed().as_millis() as u64,
        timed_out,
        cancelled,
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

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn test_builtin_sqlite_memory_execution() {
        let sql = r#"
-- Create demo table
CREATE TABLE students (id INTEGER PRIMARY KEY, name TEXT, score INT);
INSERT INTO students VALUES (1, 'Alice', 95), (2, 'Bob', 88);
SELECT name, score FROM students WHERE score >= 90;
"#;
        let (tx, mut rx) = mpsc::channel(16);
        let outcome = execute_sql_snippet(sql, 5, tx, CancellationToken::new())
            .await
            .unwrap();
        assert_eq!(outcome.exit_code, Some(0));

        let mut stdout = String::new();
        while let Some(ev) = rx.recv().await {
            if let RunEvent::Stdout { chunk } = ev {
                stdout.push_str(&chunk);
            }
        }
        assert!(stdout.contains(SQL_TABLE_PREFIX));
        let json_str = stdout
            .lines()
            .find_map(|l| l.strip_prefix(SQL_TABLE_PREFIX))
            .unwrap();
        let table: SqlTablePayload = serde_json::from_str(json_str).unwrap();
        assert_eq!(table.columns, vec!["name", "score"]);
        assert_eq!(table.rows, vec![vec!["Alice", "95"]]);
    }
}
