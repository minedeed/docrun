use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::path::{Path, PathBuf};

use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};

use crate::{scan_vault, NoteEntry, VaultError, VAULT_META_DIR};

const INDEX_DB_FILE: &str = "index.sqlite";

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SearchHit {
    pub rel_path: String,
    pub title: String,
    pub snippet: String,
    pub match_in_title: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TagSummary {
    pub tag: String,
    pub count: usize,
    pub notes: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BacklinkItem {
    pub source_rel_path: String,
    pub source_title: String,
    pub snippet: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GraphNode {
    pub id: String,
    pub label: String,
    pub kind: String,
    pub rel_path: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GraphEdge {
    pub source: String,
    pub target: String,
    pub kind: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct VaultGraph {
    pub nodes: Vec<GraphNode>,
    pub edges: Vec<GraphEdge>,
}

fn index_db_path(vault_root: &Path) -> PathBuf {
    vault_root.join(VAULT_META_DIR).join(INDEX_DB_FILE)
}

fn open_index_db(vault_root: &Path) -> Result<Connection, VaultError> {
    if !vault_root.is_dir() {
        return Err(VaultError::InvalidRoot(vault_root.display().to_string()));
    }
    let meta_dir = vault_root.join(VAULT_META_DIR);
    fs::create_dir_all(&meta_dir)?;
    let conn = Connection::open(index_db_path(vault_root))
        .map_err(|e| VaultError::Index(e.to_string()))?;

    conn.execute_batch(
        r#"
        PRAGMA journal_mode = WAL;
        PRAGMA synchronous = NORMAL;

        CREATE TABLE IF NOT EXISTS notes (
            rel_path TEXT PRIMARY KEY,
            title TEXT NOT NULL,
            content TEXT NOT NULL
        );

        CREATE VIRTUAL TABLE IF NOT EXISTS notes_fts USING fts5(
            rel_path UNINDEXED,
            title,
            content,
            tokenize = 'unicode61'
        );

        CREATE TABLE IF NOT EXISTS note_tags (
            rel_path TEXT NOT NULL,
            tag TEXT NOT NULL,
            PRIMARY KEY (rel_path, tag)
        );

        CREATE TABLE IF NOT EXISTS note_links (
            source_rel_path TEXT NOT NULL,
            target_raw TEXT NOT NULL,
            target_norm TEXT NOT NULL,
            snippet TEXT NOT NULL
        );

        CREATE INDEX IF NOT EXISTS idx_note_tags_tag ON note_tags(tag);
        CREATE INDEX IF NOT EXISTS idx_note_links_target ON note_links(target_norm);
        CREATE INDEX IF NOT EXISTS idx_note_links_source ON note_links(source_rel_path);
        "#,
    )
    .map_err(|e| VaultError::Index(e.to_string()))?;

    Ok(conn)
}

fn collect_note_files(entries: &[NoteEntry], out: &mut Vec<(String, String)>) {
    for e in entries {
        if e.is_dir {
            collect_note_files(&e.children, out);
        } else {
            out.push((e.rel_path.clone(), e.title.clone()));
        }
    }
}

fn title_from_rel_path(rel_path: &str) -> String {
    Path::new(rel_path)
        .file_stem()
        .map(|s| s.to_string_lossy().into_owned())
        .unwrap_or_else(|| rel_path.to_string())
}

pub fn normalize_link_target(raw: &str) -> String {
    let trimmed = raw
        .split('|')
        .next()
        .unwrap_or(raw)
        .split('#')
        .next()
        .unwrap_or(raw)
        .trim();
    let without_ext = if trimmed.len() >= 3 && trimmed[trimmed.len() - 3..].eq_ignore_ascii_case(".md")
    {
        &trimmed[..trimmed.len() - 3]
    } else {
        trimmed
    };
    without_ext.trim().replace('\\', "/").to_lowercase()
}

/// Extract `#tags` from YAML frontmatter and non-code Markdown body.
pub fn extract_tags(markdown: &str) -> Vec<String> {
    let mut tags = BTreeSet::new();
    let lines: Vec<&str> = markdown.lines().collect();
    let mut start_idx = 0usize;

    // Parse optional YAML frontmatter (`--- ... ---`)
    if lines.first().map(|l| l.trim()) == Some("---") {
        let mut in_tags_list = false;
        for (i, line) in lines.iter().enumerate().skip(1) {
            let trimmed = line.trim();
            if trimmed == "---" {
                start_idx = i + 1;
                break;
            }
            if let Some(rest) = trimmed.strip_prefix("tags:") {
                let rest = rest.trim();
                if rest.starts_with('[') && rest.ends_with(']') {
                    for part in rest[1..rest.len() - 1].split(',') {
                        let cleaned = part.trim().trim_matches(|c| c == '"' || c == '\'' || c == '#');
                        if is_valid_tag(cleaned) {
                            tags.insert(cleaned.to_lowercase());
                        }
                    }
                    in_tags_list = false;
                } else if !rest.is_empty() {
                    for part in rest.split(|c: char| c == ',' || c.is_whitespace()) {
                        let cleaned = part.trim().trim_matches(|c| c == '"' || c == '\'' || c == '#');
                        if is_valid_tag(cleaned) {
                            tags.insert(cleaned.to_lowercase());
                        }
                    }
                    in_tags_list = false;
                } else {
                    in_tags_list = true;
                }
            } else if in_tags_list {
                if let Some(item) = trimmed.strip_prefix('-') {
                    let cleaned = item.trim().trim_matches(|c| c == '"' || c == '\'' || c == '#');
                    if is_valid_tag(cleaned) {
                        tags.insert(cleaned.to_lowercase());
                    }
                } else if !trimmed.is_empty() {
                    in_tags_list = false;
                }
            }
        }
    }

    let mut in_fence = false;
    let mut fence_char = '\0';
    let mut fence_len = 0usize;

    for line in &lines[start_idx..] {
        if let Some((ch, len)) = detect_fence(line) {
            if !in_fence {
                in_fence = true;
                fence_char = ch;
                fence_len = len;
            } else if ch == fence_char && len >= fence_len {
                in_fence = false;
            }
            continue;
        }
        if in_fence {
            continue;
        }

        let clean_line = strip_inline_code(line);
        let chars: Vec<char> = clean_line.chars().collect();
        let mut i = 0;
        while i < chars.len() {
            if chars[i] == '#' {
                let prev_ok = i == 0
                    || chars[i - 1].is_whitespace()
                    || matches!(
                        chars[i - 1],
                        '(' | '[' | ',' | '，' | '、' | ':' | '：' | '（' | '【'
                    );
                if prev_ok && i + 1 < chars.len() && is_tag_char(chars[i + 1]) {
                    let start = i + 1;
                    let mut end = start;
                    while end < chars.len() && is_tag_char(chars[end]) {
                        end += 1;
                    }
                    let candidate: String = chars[start..end].iter().collect();
                    if is_valid_tag(&candidate) {
                        tags.insert(candidate.to_lowercase());
                    }
                    i = end;
                    continue;
                }
            }
            i += 1;
        }
    }

    tags.into_iter().collect()
}

fn is_tag_char(c: char) -> bool {
    c.is_alphanumeric() || matches!(c, '_' | '-' | '/')
}

fn is_valid_tag(s: &str) -> bool {
    if s.is_empty() || s.len() > 64 {
        return false;
    }
    if s.starts_with('/') || s.ends_with('/') {
        return false;
    }
    // Reject pure numbers (e.g. #1, #2026) and typical hex colors (#fff, #1e293b)
    if s.chars().all(|c| c.is_ascii_digit()) {
        return false;
    }
    if (s.len() == 3 || s.len() == 6)
        && s.chars().all(|c| c.is_ascii_hexdigit())
        && s.chars().any(|c| c.is_ascii_digit())
    {
        return false;
    }
    s.chars().any(|c| c.is_alphabetic())
}

/// Extract `[[WikiLink]]` references (raw target, context snippet) outside code blocks.
pub fn extract_wikilinks(markdown: &str) -> Vec<(String, String)> {
    let mut results = Vec::new();
    let mut in_fence = false;
    let mut fence_char = '\0';
    let mut fence_len = 0usize;

    for line in markdown.lines() {
        if let Some((ch, len)) = detect_fence(line) {
            if !in_fence {
                in_fence = true;
                fence_char = ch;
                fence_len = len;
            } else if ch == fence_char && len >= fence_len {
                in_fence = false;
            }
            continue;
        }
        if in_fence {
            continue;
        }

        let clean_line = strip_inline_code(line);
        let bytes = clean_line.as_bytes();
        let mut i = 0;
        while i + 3 < bytes.len() {
            if bytes[i] == b'[' && bytes[i + 1] == b'[' {
                let is_embed = i > 0 && bytes[i - 1] == b'!';
                if let Some(rel_end) = clean_line[i + 2..].find("]]") {
                    let inner = &clean_line[i + 2..i + 2 + rel_end];
                    if !is_embed && !inner.trim().is_empty() && !inner.contains('[') {
                        let snippet = truncate_chars(line.trim(), 140);
                        results.push((inner.trim().to_string(), snippet));
                    }
                    i = i + 2 + rel_end + 2;
                    continue;
                }
            }
            i += 1;
        }
    }

    results
}

fn detect_fence(line: &str) -> Option<(char, usize)> {
    let trimmed = line.trim_start();
    let first = trimmed.chars().next()?;
    if first != '`' && first != '~' {
        return None;
    }
    let count = trimmed.chars().take_while(|&c| c == first).count();
    if count >= 3 {
        Some((first, count))
    } else {
        None
    }
}

fn strip_inline_code(line: &str) -> String {
    let mut out = String::with_capacity(line.len());
    let mut in_code = false;
    for ch in line.chars() {
        if ch == '`' {
            in_code = !in_code;
            out.push(' ');
        } else if !in_code {
            out.push(ch);
        }
    }
    out
}

fn truncate_chars(s: &str, max_chars: usize) -> String {
    let mut iter = s.chars();
    let truncated: String = iter.by_ref().take(max_chars).collect();
    if iter.next().is_some() {
        format!("{truncated}…")
    } else {
        truncated
    }
}

fn upsert_note_tx(
    tx: &rusqlite::Transaction<'_>,
    rel_path: &str,
    title: &str,
    content: &str,
) -> Result<(), VaultError> {
    tx.execute(
        "INSERT OR REPLACE INTO notes(rel_path, title, content) VALUES (?1, ?2, ?3)",
        params![rel_path, title, content],
    )
    .map_err(|e| VaultError::Index(e.to_string()))?;

    tx.execute("DELETE FROM notes_fts WHERE rel_path = ?1", params![rel_path])
        .map_err(|e| VaultError::Index(e.to_string()))?;
    tx.execute(
        "INSERT INTO notes_fts(rel_path, title, content) VALUES (?1, ?2, ?3)",
        params![rel_path, title, content],
    )
    .map_err(|e| VaultError::Index(e.to_string()))?;

    tx.execute("DELETE FROM note_tags WHERE rel_path = ?1", params![rel_path])
        .map_err(|e| VaultError::Index(e.to_string()))?;
    for tag in extract_tags(content) {
        tx.execute(
            "INSERT OR IGNORE INTO note_tags(rel_path, tag) VALUES (?1, ?2)",
            params![rel_path, tag],
        )
        .map_err(|e| VaultError::Index(e.to_string()))?;
    }

    tx.execute(
        "DELETE FROM note_links WHERE source_rel_path = ?1",
        params![rel_path],
    )
    .map_err(|e| VaultError::Index(e.to_string()))?;
    for (raw, snippet) in extract_wikilinks(content) {
        let norm = normalize_link_target(&raw);
        if !norm.is_empty() {
            tx.execute(
                "INSERT INTO note_links(source_rel_path, target_raw, target_norm, snippet) VALUES (?1, ?2, ?3, ?4)",
                params![rel_path, raw, norm, snippet],
            )
            .map_err(|e| VaultError::Index(e.to_string()))?;
        }
    }

    Ok(())
}

/// Rebuild the entire SQLite FTS5, tags, and wikilinks index for `vault_root`.
pub fn rebuild_vault_index(vault_root: &Path) -> Result<usize, VaultError> {
    let entries = scan_vault(vault_root)?;
    let mut files = Vec::new();
    collect_note_files(&entries, &mut files);

    let mut conn = open_index_db(vault_root)?;
    let tx = conn
        .transaction()
        .map_err(|e| VaultError::Index(e.to_string()))?;

    tx.execute_batch(
        "DELETE FROM notes; DELETE FROM notes_fts; DELETE FROM note_tags; DELETE FROM note_links;",
    )
    .map_err(|e| VaultError::Index(e.to_string()))?;

    let mut indexed = 0usize;
    for (rel_path, title) in files {
        let full = crate::resolve_vault_path(vault_root, &rel_path)?;
        if let Ok(content) = fs::read_to_string(&full) {
            upsert_note_tx(&tx, &rel_path, &title, &content)?;
            indexed += 1;
        }
    }

    tx.commit().map_err(|e| VaultError::Index(e.to_string()))?;
    Ok(indexed)
}

/// Incrementally update a single note in `.docrun/index.sqlite`.
pub fn index_single_note(
    vault_root: &Path,
    rel_path: &str,
    content: &str,
) -> Result<(), VaultError> {
    let mut conn = open_index_db(vault_root)?;
    let tx = conn
        .transaction()
        .map_err(|e| VaultError::Index(e.to_string()))?;
    let title = title_from_rel_path(rel_path);
    upsert_note_tx(&tx, rel_path, &title, content)?;
    tx.commit().map_err(|e| VaultError::Index(e.to_string()))?;
    Ok(())
}

/// Remove a deleted note from `.docrun/index.sqlite`.
pub fn remove_note_from_index(vault_root: &Path, rel_path: &str) -> Result<(), VaultError> {
    let mut conn = open_index_db(vault_root)?;
    let tx = conn
        .transaction()
        .map_err(|e| VaultError::Index(e.to_string()))?;
    tx.execute("DELETE FROM notes WHERE rel_path = ?1", params![rel_path])
        .map_err(|e| VaultError::Index(e.to_string()))?;
    tx.execute("DELETE FROM notes_fts WHERE rel_path = ?1", params![rel_path])
        .map_err(|e| VaultError::Index(e.to_string()))?;
    tx.execute("DELETE FROM note_tags WHERE rel_path = ?1", params![rel_path])
        .map_err(|e| VaultError::Index(e.to_string()))?;
    tx.execute(
        "DELETE FROM note_links WHERE source_rel_path = ?1",
        params![rel_path],
    )
    .map_err(|e| VaultError::Index(e.to_string()))?;
    tx.commit().map_err(|e| VaultError::Index(e.to_string()))?;
    Ok(())
}

fn ensure_indexed(vault_root: &Path) -> Result<Connection, VaultError> {
    let conn = open_index_db(vault_root)?;
    let count: i64 = conn
        .query_row("SELECT COUNT(*) FROM notes", [], |row| row.get(0))
        .unwrap_or(0);
    if count == 0 {
        drop(conn);
        let _ = rebuild_vault_index(vault_root)?;
        return open_index_db(vault_root);
    }
    Ok(conn)
}

/// Full-text search across notes using SQLite FTS5 + CJK-friendly substring fallback.
pub fn search_vault(
    vault_root: &Path,
    query: &str,
    limit: usize,
) -> Result<Vec<SearchHit>, VaultError> {
    let q = query.trim();
    if q.is_empty() {
        return Ok(Vec::new());
    }
    let limit = limit.clamp(1, 50);
    let conn = ensure_indexed(vault_root)?;

    let mut seen = BTreeSet::new();
    let mut hits = Vec::new();
    let q_lower = q.to_lowercase();

    // 1. FTS5 prefix query for fast multi-term token matching
    let fts_terms: Vec<String> = q
        .split_whitespace()
        .filter(|t| !t.is_empty())
        .map(|t| format!("\"{}\"*", t.replace('"', "")))
        .collect();

    if !fts_terms.is_empty() {
        let fts_query = fts_terms.join(" AND ");
        if let Ok(mut stmt) = conn.prepare(
            "SELECT n.rel_path, n.title, n.content
             FROM notes_fts f
             JOIN notes n ON n.rel_path = f.rel_path
             WHERE notes_fts MATCH ?1
             ORDER BY bm25(notes_fts, 4.0, 1.0)
             LIMIT ?2",
        ) {
            if let Ok(rows) = stmt.query_map(params![fts_query, limit as i64], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, String>(2)?,
                ))
            }) {
                for row in rows.flatten() {
                    if seen.insert(row.0.clone()) {
                        let match_in_title = row.1.to_lowercase().contains(&q_lower);
                        let snippet = build_snippet(&row.2, &q_lower);
                        hits.push(SearchHit {
                            rel_path: row.0,
                            title: row.1,
                            snippet,
                            match_in_title,
                        });
                    }
                }
            }
        }
    }

    // 2. Substring fallback (essential for arbitrary Chinese/CJK substrings & punctuation)
    if hits.len() < limit {
        let like_pattern = format!("%{}%", q.replace('%', "\\%").replace('_', "\\_"));
        let mut stmt = conn
            .prepare(
                "SELECT rel_path, title, content
                 FROM notes
                 WHERE lower(title) LIKE lower(?1) ESCAPE '\\'
                    OR lower(content) LIKE lower(?1) ESCAPE '\\'
                    OR lower(rel_path) LIKE lower(?1) ESCAPE '\\'
                 LIMIT ?2",
            )
            .map_err(|e| VaultError::Index(e.to_string()))?;

        let rows = stmt
            .query_map(params![like_pattern, (limit * 2) as i64], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, String>(2)?,
                ))
            })
            .map_err(|e| VaultError::Index(e.to_string()))?;

        for row in rows.flatten() {
            if hits.len() >= limit {
                break;
            }
            if seen.insert(row.0.clone()) {
                let match_in_title = row.1.to_lowercase().contains(&q_lower);
                let snippet = build_snippet(&row.2, &q_lower);
                hits.push(SearchHit {
                    rel_path: row.0,
                    title: row.1,
                    snippet,
                    match_in_title,
                });
            }
        }
    }

    // Prioritize title matches cleanly
    hits.sort_by(|a, b| b.match_in_title.cmp(&a.match_in_title));
    Ok(hits)
}

fn build_snippet(content: &str, q_lower: &str) -> String {
    for line in content.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        if trimmed.to_lowercase().contains(q_lower) {
            return truncate_chars(trimmed, 140);
        }
    }
    let first_non_empty = content
        .lines()
        .map(str::trim)
        .find(|l| !l.is_empty() && !l.starts_with("---"))
        .unwrap_or("");
    truncate_chars(first_non_empty, 120)
}

/// List all `#tags` across the Vault along with counts and matching note paths.
pub fn list_vault_tags(vault_root: &Path) -> Result<Vec<TagSummary>, VaultError> {
    let conn = ensure_indexed(vault_root)?;
    let mut stmt = conn
        .prepare("SELECT tag, rel_path FROM note_tags ORDER BY tag ASC, rel_path ASC")
        .map_err(|e| VaultError::Index(e.to_string()))?;

    let mut grouped: BTreeMap<String, Vec<String>> = BTreeMap::new();
    let rows = stmt
        .query_map([], |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?)))
        .map_err(|e| VaultError::Index(e.to_string()))?;

    for row in rows.flatten() {
        grouped.entry(row.0).or_default().push(row.1);
    }

    let mut summaries: Vec<TagSummary> = grouped
        .into_iter()
        .map(|(tag, notes)| TagSummary {
            count: notes.len(),
            tag,
            notes,
        })
        .collect();
    summaries.sort_by(|a, b| b.count.cmp(&a.count).then_with(|| a.tag.cmp(&b.tag)));
    Ok(summaries)
}

/// Find all notes linking to `target_rel_path` via `[[WikiLink]]`.
pub fn get_note_backlinks(
    vault_root: &Path,
    target_rel_path: &str,
) -> Result<Vec<BacklinkItem>, VaultError> {
    let conn = ensure_indexed(vault_root)?;
    let rel_norm = normalize_link_target(target_rel_path);
    let stem_norm = normalize_link_target(&title_from_rel_path(target_rel_path));

    let mut stmt = conn
        .prepare(
            "SELECT l.source_rel_path, n.title, l.snippet
             FROM note_links l
             JOIN notes n ON n.rel_path = l.source_rel_path
             WHERE l.source_rel_path != ?1
               AND (l.target_norm = ?2 OR l.target_norm = ?3)
             ORDER BY l.source_rel_path ASC",
        )
        .map_err(|e| VaultError::Index(e.to_string()))?;

    let rows = stmt
        .query_map(params![target_rel_path, rel_norm, stem_norm], |row| {
            Ok(BacklinkItem {
                source_rel_path: row.get(0)?,
                source_title: row.get(1)?,
                snippet: row.get(2)?,
            })
        })
        .map_err(|e| VaultError::Index(e.to_string()))?;

    Ok(rows.flatten().collect())
}

/// Resolve a `[[target]]` WikiLink to a POSIX relative note path if it exists in the vault.
pub fn resolve_wikilink(vault_root: &Path, target: &str) -> Result<Option<String>, VaultError> {
    let target_norm = normalize_link_target(target);
    if target_norm.is_empty() {
        return Ok(None);
    }
    let conn = ensure_indexed(vault_root)?;
    let mut stmt = conn
        .prepare("SELECT rel_path, title FROM notes ORDER BY rel_path ASC")
        .map_err(|e| VaultError::Index(e.to_string()))?;

    let rows = stmt
        .query_map([], |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?)))
        .map_err(|e| VaultError::Index(e.to_string()))?;

    let mut stem_match = None;
    for row in rows.flatten() {
        let (rel_path, title) = row;
        if normalize_link_target(&rel_path) == target_norm {
            return Ok(Some(rel_path));
        }
        if stem_match.is_none() && title.to_lowercase() == target_norm {
            stem_match = Some(rel_path);
        }
    }
    Ok(stem_match)
}

/// Build the full Knowledge Graph (notes, `#tags`, `[[WikiLink]]` edges, and tag edges) for visualization.
pub fn get_vault_graph(vault_root: &Path) -> Result<VaultGraph, VaultError> {
    let conn = ensure_indexed(vault_root)?;
    let mut nodes: Vec<GraphNode> = Vec::new();
    let mut edges: Vec<GraphEdge> = Vec::new();

    // Lookup maps for resolving wikilink target_norm -> note node id
    let mut rel_lookup: BTreeMap<String, String> = BTreeMap::new();
    let mut stem_lookup: BTreeMap<String, String> = BTreeMap::new();

    {
        let mut stmt = conn
            .prepare("SELECT rel_path, title FROM notes ORDER BY rel_path ASC")
            .map_err(|e| VaultError::Index(e.to_string()))?;
        let rows = stmt
            .query_map([], |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?)))
            .map_err(|e| VaultError::Index(e.to_string()))?;
        for row in rows.flatten() {
            let (rel_path, title) = row;
            let node_id = format!("note:{rel_path}");
            rel_lookup.insert(normalize_link_target(&rel_path), node_id.clone());
            stem_lookup
                .entry(title.to_lowercase())
                .or_insert_with(|| node_id.clone());
            nodes.push(GraphNode {
                id: node_id,
                label: title,
                kind: "note".into(),
                rel_path: Some(rel_path),
            });
        }
    }

    let mut edge_dedup: BTreeSet<(String, String, String)> = BTreeSet::new();

    // Add WikiLink edges
    {
        let mut stmt = conn
            .prepare("SELECT source_rel_path, target_norm FROM note_links")
            .map_err(|e| VaultError::Index(e.to_string()))?;
        let rows = stmt
            .query_map([], |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?)))
            .map_err(|e| VaultError::Index(e.to_string()))?;
        for row in rows.flatten() {
            let (src_rel, target_norm) = row;
            let src_id = format!("note:{src_rel}");
            if let Some(target_id) = rel_lookup
                .get(&target_norm)
                .or_else(|| stem_lookup.get(&target_norm))
            {
                if &src_id != target_id
                    && edge_dedup.insert((src_id.clone(), target_id.clone(), "wikilink".into()))
                {
                    edges.push(GraphEdge {
                        source: src_id,
                        target: target_id.clone(),
                        kind: "wikilink".into(),
                    });
                }
            }
        }
    }

    // Add Tag nodes and Tag edges
    let mut tag_nodes_seen: BTreeSet<String> = BTreeSet::new();
    {
        let mut stmt = conn
            .prepare("SELECT rel_path, tag FROM note_tags ORDER BY tag ASC")
            .map_err(|e| VaultError::Index(e.to_string()))?;
        let rows = stmt
            .query_map([], |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?)))
            .map_err(|e| VaultError::Index(e.to_string()))?;
        for row in rows.flatten() {
            let (rel_path, tag) = row;
            let tag_id = format!("tag:{tag}");
            if tag_nodes_seen.insert(tag_id.clone()) {
                nodes.push(GraphNode {
                    id: tag_id.clone(),
                    label: format!("#{tag}"),
                    kind: "tag".into(),
                    rel_path: None,
                });
            }
            let src_id = format!("note:{rel_path}");
            if edge_dedup.insert((src_id.clone(), tag_id.clone(), "tag".into())) {
                edges.push(GraphEdge {
                    source: src_id,
                    target: tag_id,
                    kind: "tag".into(),
                });
            }
        }
    }

    Ok(VaultGraph { nodes, edges })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{create_note, ensure_starter_vault};
    use tempfile::TempDir;

    #[test]
    fn test_extract_tags_ignores_headings_code_and_hex() {
        let md = r##"---
tags: [Rust, 编程学习]
---

# Heading Not A Tag

正文包含 #Python 和 #算法/动态规划，但忽略颜色 #1e293b 与 `#not-a-tag` 和 #123。

```python
# comment_not_tag
x = "#code_tag"
```
"##;
        let tags = extract_tags(md);
        assert!(tags.contains(&"rust".to_string()));
        assert!(tags.contains(&"编程学习".to_string()));
        assert!(tags.contains(&"python".to_string()));
        assert!(tags.contains(&"算法/动态规划".to_string()));
        assert!(!tags.contains(&"not-a-tag".to_string()));
        assert!(!tags.contains(&"comment_not_tag".to_string()));
        assert!(!tags.contains(&"1e293b".to_string()));
        assert!(!tags.contains(&"123".to_string()));
    }

    #[test]
    fn test_sqlite_fts_search_tags_and_backlinks() {
        let dir = TempDir::new().unwrap();
        ensure_starter_vault(dir.path()).unwrap();
        create_note(
            dir.path(),
            "notes/算法笔记",
            "# 算法笔记\n\n参考 [[Rust-入门练习]] 与 [[Welcome|欢迎页]]。\n\n标签：#算法 #Rust\n\n二分查找时间复杂度 O(log n)。\n",
        )
        .unwrap();

        let count = rebuild_vault_index(dir.path()).unwrap();
        assert!(count >= 3);

        // Chinese substring search
        let hits = search_vault(dir.path(), "二分查找", 10).unwrap();
        assert_eq!(hits.len(), 1);
        assert_eq!(hits[0].rel_path, "notes/算法笔记.md");

        // English FTS search
        let py_hits = search_vault(dir.path(), "Hello DocRun", 10).unwrap();
        assert!(py_hits.iter().any(|h| h.rel_path == "Welcome.md"));

        // Tags aggregation
        let tags = list_vault_tags(dir.path()).unwrap();
        assert!(tags.iter().any(|t| t.tag == "算法" && t.count == 1));

        // Backlinks for Rust-入门练习.md
        let backlinks = get_note_backlinks(dir.path(), "Rust-入门练习.md").unwrap();
        assert!(backlinks
            .iter()
            .any(|b| b.source_rel_path == "notes/算法笔记.md"));

        // WikiLink resolution
        assert_eq!(
            resolve_wikilink(dir.path(), "Rust-入门练习").unwrap().as_deref(),
            Some("Rust-入门练习.md")
        );
        assert_eq!(
            resolve_wikilink(dir.path(), "算法笔记").unwrap().as_deref(),
            Some("notes/算法笔记.md")
        );

        // Knowledge Graph includes note nodes, tag nodes, and wikilink/tag edges
        let graph = get_vault_graph(dir.path()).unwrap();
        assert!(graph.nodes.iter().any(|n| n.id == "note:notes/算法笔记.md"));
        assert!(graph.nodes.iter().any(|n| n.id == "tag:算法"));
        assert!(graph.edges.iter().any(|e| {
            e.source == "note:notes/算法笔记.md"
                && e.target == "note:Rust-入门练习.md"
                && e.kind == "wikilink"
        }));
    }
}
