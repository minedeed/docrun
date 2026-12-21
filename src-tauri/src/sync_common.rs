use std::fs;
use std::path::Path;
use std::time::{Duration, UNIX_EPOCH};

use docrun_vault::record_note_revision;
use serde::{Deserialize, Serialize};

/// Conflict resolution strategy when both local and remote copies differ.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum SyncConflictStrategy {
    /// Default: compare file modification timestamps (`local_mtime` vs remote mtime).
    /// The newer file wins automatically; the superseded Markdown note is safely
    /// archived into local `.docrun/history/` so zero conflict clutter is created
    /// and nothing is permanently lost.
    #[default]
    NewestWins,
    /// Conservative mode: preserve a `.baidu-conflict-<ts>` / `.conflict-<ts>` copy
    /// alongside the local note (machine-generated `.docrun/` JSON metadata still
    /// resolves via `NewestWins`).
    KeepConflict,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TimestampWinner {
    Local,
    Remote,
}

/// Decide which side holds the newer version based on Unix modification timestamps (seconds).
/// Ties (or missing remote timestamp `0`) keep the local version to avoid surprising overwrites.
pub fn decide_timestamp_winner(local_mtime: u64, remote_mtime: u64) -> TimestampWinner {
    if remote_mtime > local_mtime {
        TimestampWinner::Remote
    } else {
        TimestampWinner::Local
    }
}

/// Detect legacy conflict copies (e.g. `note.baidu-conflict-1797850000.md`, `note.conflict-1797850000.md`)
/// so sync does not re-upload and replicate them across devices.
pub fn is_conflict_copy_path(rel: &str) -> bool {
    let filename = rel.rsplit('/').next().unwrap_or(rel);
    for marker in [".baidu-conflict-", ".s3-conflict-", ".conflict-"] {
        if let Some(pos) = filename.find(marker) {
            let after = &filename[pos + marker.len()..];
            let digits = after.split('.').next().unwrap_or("");
            if digits.len() >= 8 && digits.chars().all(|c| c.is_ascii_digit()) {
                return true;
            }
        }
    }
    false
}

/// Machine-generated metadata files under `.docrun/` (RSS cache, ebook progress/annotations, etc.)
/// should always resolve cleanly by newest timestamp rather than generating `.conflict-*.json` clutter.
pub fn is_auto_merge_metadata_path(rel: &str) -> bool {
    rel.starts_with(".docrun/") && rel.to_ascii_lowercase().ends_with(".json")
}

/// Set a downloaded file's filesystem `mtime` to match the remote timestamp (`unix_secs`),
/// preventing freshly downloaded files from looking "newer" than the original source.
/// Returns the resulting on-disk Unix mtime in seconds.
pub fn set_file_mtime_unix(path: &Path, unix_secs: u64) -> u64 {
    if unix_secs > 0 {
        if let Ok(file) = fs::OpenOptions::new().write(true).open(path) {
            let target_time = UNIX_EPOCH + Duration::from_secs(unix_secs);
            let _ = file.set_modified(target_time);
        }
    }
    fs::metadata(path)
        .ok()
        .and_then(|m| m.modified().ok())
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_secs())
        .unwrap_or(unix_secs)
}

/// Archive a superseded Markdown note version into `.docrun/history/` (visible in DocRun's
/// built-in Version History panel, never uploaded or shown as a conflict file in the Vault).
pub fn archive_overwritten_markdown(vault_root: &Path, rel: &str, bytes: &[u8]) -> bool {
    if rel.starts_with(".docrun/") || !rel.to_ascii_lowercase().ends_with(".md") {
        return false;
    }
    let Ok(text) = std::str::from_utf8(bytes) else {
        return false;
    };
    if text.is_empty() {
        return false;
    }
    matches!(record_note_revision(vault_root, rel, text, 0), Ok(Some(_)))
}

/// Parse an HTTP-date (`RFC 1123` / `IMF-fixdate`, e.g. `Mon, 21 Dec 2026 14:30:00 GMT`)
/// or ISO-8601 UTC timestamp (`2026-12-21T14:30:00Z`) into Unix epoch seconds.
pub fn parse_http_date_unix(raw: &str) -> Option<u64> {
    let s = raw.trim();
    if s.is_empty() {
        return None;
    }

    // ISO-8601 UTC: `YYYY-MM-DDTHH:MM:SSZ` or `YYYY-MM-DD HH:MM:SSZ` (with optional fractional secs)
    if s.len() >= 19
        && s.as_bytes().get(4) == Some(&b'-')
        && s.as_bytes().get(7) == Some(&b'-')
        && matches!(s.as_bytes().get(10), Some(b'T' | b't' | b' '))
    {
        let year: i64 = s.get(0..4)?.parse().ok()?;
        let month: u32 = s.get(5..7)?.parse().ok()?;
        let day: u32 = s.get(8..10)?.parse().ok()?;
        let hour: u32 = s.get(11..13)?.parse().ok()?;
        let min: u32 = s.get(14..16)?.parse().ok()?;
        let sec: u32 = s.get(17..19)?.parse().ok()?;
        return civil_utc_to_unix(year, month, day, hour, min, sec);
    }

    // RFC 1123 / IMF-fixdate: `Mon, 21 Dec 2026 14:30:00 GMT`
    // Also tolerates missing weekday (`21 Dec 2026 14:30:00 GMT`) or RFC 850 (`21-Dec-26 14:30:00 GMT`)
    let after_comma = s.split_once(',').map(|(_, r)| r.trim()).unwrap_or(s);
    let tokens: Vec<&str> = after_comma.split_whitespace().collect();
    if tokens.len() >= 4 {
        let day: u32 = tokens[0].parse().ok()?;
        let month = parse_month_abbr(tokens[1])?;
        let year: i64 = tokens[2].parse().ok()?;
        let (hour, min, sec) = parse_hms(tokens[3])?;
        return civil_utc_to_unix(year, month, day, hour, min, sec);
    }
    if tokens.len() >= 2 && tokens[0].contains('-') {
        let dparts: Vec<&str> = tokens[0].split('-').collect();
        if dparts.len() == 3 {
            let day: u32 = dparts[0].parse().ok()?;
            let month = parse_month_abbr(dparts[1])?;
            let raw_year: i64 = dparts[2].parse().ok()?;
            let year = if raw_year < 100 {
                if raw_year >= 70 { 1900 + raw_year } else { 2000 + raw_year }
            } else {
                raw_year
            };
            let (hour, min, sec) = parse_hms(tokens[1])?;
            return civil_utc_to_unix(year, month, day, hour, min, sec);
        }
    }

    None
}

fn parse_month_abbr(m: &str) -> Option<u32> {
    match m.to_ascii_lowercase().as_str() {
        "jan" => Some(1),
        "feb" => Some(2),
        "mar" => Some(3),
        "apr" => Some(4),
        "may" => Some(5),
        "jun" => Some(6),
        "jul" => Some(7),
        "aug" => Some(8),
        "sep" => Some(9),
        "oct" => Some(10),
        "nov" => Some(11),
        "dec" => Some(12),
        _ => None,
    }
}

fn parse_hms(hms: &str) -> Option<(u32, u32, u32)> {
    let mut parts = hms.split(':');
    let h: u32 = parts.next()?.parse().ok()?;
    let m: u32 = parts.next()?.parse().ok()?;
    let s: u32 = parts.next()?.parse().ok()?;
    Some((h, m, s))
}

/// Exact proleptic Gregorian calendar to Unix timestamp (Howard Hinnant algorithm).
fn civil_utc_to_unix(
    year: i64,
    month: u32,
    day: u32,
    hour: u32,
    min: u32,
    sec: u32,
) -> Option<u64> {
    if !(1970..=9999).contains(&year)
        || !(1..=12).contains(&month)
        || !(1..=31).contains(&day)
        || hour > 23
        || min > 59
        || sec > 60
    {
        return None;
    }
    let y = year - if month <= 2 { 1 } else { 0 };
    let era = if y >= 0 { y } else { y - 399 } / 400;
    let yoe = (y - era * 400) as u64;
    let m = month as u64;
    let d = day as u64;
    let doy = (153 * (if m > 2 { m - 3 } else { m + 9 }) + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    let days = era * 146_097 + doe as i64 - 719_468;
    if days < 0 {
        return None;
    }
    let secs = (days as u64)
        .checked_mul(86_400)?
        .checked_add((hour as u64) * 3600 + (min as u64) * 60 + (sec as u64))?;
    Some(secs)
}

/// Break a Unix epoch timestamp (UTC) into `(year, month, day, hour, min, sec)`.
pub fn unix_to_utc_parts(unix_secs: u64) -> (i64, u64, u64, u64, u64, u64) {
    let days = (unix_secs / 86_400) as i64;
    let secs_of_day = unix_secs % 86_400;
    let hour = secs_of_day / 3600;
    let min = (secs_of_day % 3600) / 60;
    let sec = secs_of_day % 60;

    let z = days + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = (z - era * 146_097) as u64;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe as i64 + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = y + if m <= 2 { 1 } else { 0 };
    (year, m, d, hour, min, sec)
}

/// Format a Unix epoch timestamp (UTC) as a sortable folder stamp `YYYYMMDD-HHMMSS`
/// for timestamped cloud backup snapshots.
pub fn format_utc_backup_stamp(unix_secs: u64) -> String {
    let (year, m, d, hour, min, sec) = unix_to_utc_parts(unix_secs);
    format!("{year:04}{m:02}{d:02}-{hour:02}{min:02}{sec:02}")
}

/// Format a Unix epoch timestamp (UTC) as AWS SigV4 `(amz_date, date_stamp)`
/// e.g. `("20261221T143005Z", "20261221")`.
pub fn format_utc_amz_date_and_stamp(unix_secs: u64) -> (String, String) {
    let (year, m, d, hour, min, sec) = unix_to_utc_parts(unix_secs);
    let date_stamp = format!("{year:04}{m:02}{d:02}");
    let amz_date = format!("{date_stamp}T{hour:02}{min:02}{sec:02}Z");
    (amz_date, date_stamp)
}

#[cfg(test)]
mod tests {
    use super::*;
    use docrun_vault::list_note_history;

    #[test]
    fn test_conflict_copy_and_metadata_path_detection() {
        assert!(is_conflict_copy_path("note.baidu-conflict-1797850123.md"));
        assert!(is_conflict_copy_path("note.s3-conflict-1797850123.md"));
        assert!(is_conflict_copy_path("sub/doc.conflict-1797850123.md"));
        assert!(is_conflict_copy_path(
            ".docrun/reader/rss.baidu-conflict-1797850123.json"
        ));
        assert!(!is_conflict_copy_path("notes/conflict-resolution.md"));
        assert!(!is_conflict_copy_path("notes/2026-conflict.md"));

        assert!(is_auto_merge_metadata_path(".docrun/reader/rss.json"));
        assert!(is_auto_merge_metadata_path(
            ".docrun/reader/books/abc/progress.json"
        ));
        assert!(!is_auto_merge_metadata_path("notes/data.json"));
        assert!(!is_auto_merge_metadata_path("Welcome.md"));
    }

    #[test]
    fn test_timestamp_winner_and_http_date_parsing() {
        assert_eq!(decide_timestamp_winner(1000, 1005), TimestampWinner::Remote);
        assert_eq!(decide_timestamp_winner(1005, 1000), TimestampWinner::Local);
        assert_eq!(decide_timestamp_winner(1000, 1000), TimestampWinner::Local);
        assert_eq!(decide_timestamp_winner(1000, 0), TimestampWinner::Local);

        // Unix epoch & known UTC dates
        assert_eq!(parse_http_date_unix("Thu, 01 Jan 1970 00:00:00 GMT"), Some(0));
        assert_eq!(
            parse_http_date_unix("Sun, 06 Nov 1994 08:49:37 GMT"),
            Some(784_111_777)
        );
        assert_eq!(
            parse_http_date_unix("2026-12-21T14:30:00Z"),
            parse_http_date_unix("Mon, 21 Dec 2026 14:30:00 GMT")
        );
        assert_eq!(
            parse_http_date_unix("2024-02-29T12:00:00Z"),
            Some(1_709_208_000)
        );
        assert_eq!(format_utc_backup_stamp(1_709_208_000), "20240229-120000");
        assert_eq!(format_utc_backup_stamp(0), "19700101-000000");
        assert_eq!(parse_http_date_unix("not-a-date"), None);
    }

    #[test]
    fn test_set_file_mtime_and_archive_history() {
        let dir = std::env::temp_dir().join(format!(
            "docrun-sync-common-test-{}",
            uuid::Uuid::new_v4().simple()
        ));
        fs::create_dir_all(&dir).unwrap();
        let note = dir.join("demo.md");
        fs::write(&note, "# Old Version\nHello world").unwrap();

        let target_ts = 1_700_000_123u64;
        let actual_ts = set_file_mtime_unix(&note, target_ts);
        assert_eq!(actual_ts, target_ts);

        let archived =
            archive_overwritten_markdown(&dir, "demo.md", b"# Old Version\nHello world");
        assert!(archived);
        let hist = list_note_history(&dir, "demo.md").unwrap();
        assert_eq!(hist.len(), 1);
        assert!(hist[0].preview.contains("Old Version"));

        // Non-markdown metadata should not create markdown note history
        assert!(!archive_overwritten_markdown(
            &dir,
            ".docrun/reader/rss.json",
            b"{}"
        ));
        let _ = fs::remove_dir_all(&dir);
    }
}
