use std::collections::HashSet;
use std::fs::{self, File};
use std::io::{BufRead, BufReader, BufWriter, Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};

use base64::engine::general_purpose::STANDARD as BASE64_STANDARD;
use base64::Engine;
use encoding_rs::{Encoding, BIG5, GB18030, SHIFT_JIS, UTF_16BE, UTF_16LE, UTF_8, WINDOWS_1252};
use regex::RegexBuilder;
use serde::{Deserialize, Serialize};

use crate::VaultError;

const STREAM_BUF_SIZE: usize = 256 * 1024;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LargeFileInfo {
    pub path: String,
    pub file_name: String,
    pub byte_size: u64,
    pub total_lines: usize,
    pub detected_encoding: String,
    pub has_bom: bool,
    pub detected_eol: String,
    pub detected_delimiter: Option<String>,
    pub preview_lines: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FileChunkLine {
    pub line_number: usize,
    pub byte_offset: u64,
    pub text: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LargeFileChunk {
    pub path: String,
    pub encoding: String,
    pub start_line: usize,
    pub end_line: usize,
    pub start_byte: u64,
    pub end_byte: u64,
    pub total_bytes: u64,
    pub eof: bool,
    pub lines: Vec<FileChunkLine>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LargeFileSearchHit {
    pub line_number: usize,
    pub byte_offset: u64,
    pub text: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LargeFileSearchResult {
    pub total_matched_lines: usize,
    pub truncated: bool,
    pub scanned_lines: usize,
    pub hits: Vec<LargeFileSearchHit>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LargeFileTransformResult {
    pub output_path: String,
    pub input_lines: usize,
    pub output_lines: usize,
    pub output_bytes: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LargeFileSplitResult {
    pub output_files: Vec<String>,
    pub total_parts: usize,
    pub total_lines: usize,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum LargeFileTransformOp {
    SortLines {
        descending: bool,
        numeric: bool,
        by_length: bool,
        case_sensitive: bool,
    },
    DedupLines {
        case_sensitive: bool,
    },
    RemoveEmptyLines {
        trim_whitespace: bool,
    },
    FilterLines {
        query: String,
        is_regex: bool,
        case_sensitive: bool,
        invert: bool,
    },
    ConvertEncodingEol {
        target_encoding: String,
        target_eol: String,
        add_bom: bool,
    },
}

/// Resolve an encoding name to an `encoding_rs::Encoding`.
pub fn resolve_encoding(name: &str) -> &'static Encoding {
    match name.trim().to_ascii_lowercase().as_str() {
        "utf-8" | "utf8" | "utf-8-bom" | "utf8-bom" => UTF_8,
        "utf-16le" | "utf16le" | "utf-16" => UTF_16LE,
        "utf-16be" | "utf16be" => UTF_16BE,
        "gbk" | "gb2312" | "gb18030" => GB18030,
        "shift_jis" | "shift-jis" | "sjis" => SHIFT_JIS,
        "big5" => BIG5,
        "windows-1252" | "latin1" | "iso-8859-1" => WINDOWS_1252,
        other => Encoding::for_label(other.as_bytes()).unwrap_or(UTF_8),
    }
}

/// Detect encoding & BOM from the first up-to-64KB sample of a file.
pub fn detect_encoding_and_bom(sample: &[u8]) -> (&'static str, bool) {
    if sample.starts_with(&[0xEF, 0xBB, 0xBF]) {
        return ("UTF-8", true);
    }
    if sample.starts_with(&[0xFF, 0xFE]) {
        return ("UTF-16LE", true);
    }
    if sample.starts_with(&[0xFE, 0xFF]) {
        return ("UTF-16BE", true);
    }
    if std::str::from_utf8(sample).is_ok() {
        return ("UTF-8", false);
    }
    // Check UTF-16 heuristic (many NUL bytes at alternating positions)
    if sample.len() >= 16 {
        let even_zeros = sample.iter().step_by(2).filter(|&&b| b == 0).count();
        let odd_zeros = sample.iter().skip(1).step_by(2).filter(|&&b| b == 0).count();
        let half = sample.len() / 2;
        if odd_zeros * 4 > half && even_zeros * 8 < half {
            return ("UTF-16LE", false);
        }
        if even_zeros * 4 > half && odd_zeros * 8 < half {
            return ("UTF-16BE", false);
        }
    }
    // Try GB18030 / GBK (very common in Chinese Windows logs & CSVs)
    let (_, _, had_gbk_errors) = GB18030.decode(sample);
    if !had_gbk_errors {
        return ("GB18030", false);
    }
    ("WINDOWS-1252", false)
}

fn detect_eol_from_sample(sample: &[u8]) -> &'static str {
    let mut crlf = 0usize;
    let mut lf = 0usize;
    let mut cr = 0usize;
    let mut i = 0;
    while i < sample.len() {
        if sample[i] == b'\r' {
            if i + 1 < sample.len() && sample[i + 1] == b'\n' {
                crlf += 1;
                i += 2;
                continue;
            }
            cr += 1;
        } else if sample[i] == b'\n' {
            lf += 1;
        }
        i += 1;
    }
    if crlf >= lf && crlf >= cr && crlf > 0 {
        "CRLF"
    } else if cr > lf && cr > 0 {
        "CR"
    } else {
        "LF"
    }
}

fn detect_delimiter(preview: &[String]) -> Option<String> {
    if preview.len() < 2 {
        return None;
    }
    let candidates = [',', '\t', ';', '|'];
    let mut best: Option<(char, usize)> = None;
    for delim in candidates {
        let counts: Vec<usize> = preview
            .iter()
            .take(8)
            .filter(|l| !l.trim().is_empty())
            .map(|l| l.chars().filter(|&c| c == delim).count())
            .collect();
        if counts.len() < 2 {
            continue;
        }
        let first = counts[0];
        if first >= 1 && counts.iter().all(|&c| c == first) {
            if best.map(|(_, b)| first > b).unwrap_or(true) {
                best = Some((delim, first));
            }
        }
    }
    best.map(|(c, _)| c.to_string())
}

fn decode_line_bytes(bytes: &[u8], enc: &'static Encoding, strip_bom: bool) -> String {
    let trimmed = bytes
        .strip_suffix(b"\r\n")
        .or_else(|| bytes.strip_suffix(b"\n"))
        .or_else(|| bytes.strip_suffix(b"\r"))
        .unwrap_or(bytes);
    let data = if strip_bom && trimmed.starts_with(&[0xEF, 0xBB, 0xBF]) {
        &trimmed[3..]
    } else {
        trimmed
    };
    let (decoded, _, _) = enc.decode(data);
    decoded.into_owned()
}

/// Inspect a file of arbitrary size using fast streaming reads (never loads the entire file into RAM).
pub fn inspect_large_file(path: &Path) -> Result<LargeFileInfo, VaultError> {
    let meta = fs::metadata(path)?;
    if !meta.is_file() {
        return Err(VaultError::NotFound(path.display().to_string()));
    }
    let byte_size = meta.len();

    let mut f = File::open(path)?;
    let mut sample = vec![0u8; 64 * 1024];
    let n = f.read(&mut sample)?;
    sample.truncate(n);

    let (enc_name, has_bom) = detect_encoding_and_bom(&sample);
    let enc = resolve_encoding(enc_name);
    let eol = detect_eol_from_sample(&sample);

    // Fast streaming line count + first 12 preview lines
    f.seek(SeekFrom::Start(0))?;
    let mut reader = BufReader::with_capacity(STREAM_BUF_SIZE, f);
    let mut total_lines = 0usize;
    let mut preview_lines = Vec::new();
    let mut buf = Vec::with_capacity(1024);

    if enc == UTF_16LE || enc == UTF_16BE {
        // For UTF-16 files, decode preview from sample and count UTF-16 newlines in chunks
        let (decoded, _, _) = enc.decode(&sample);
        for line in decoded.lines().take(12) {
            preview_lines.push(line.to_string());
        }
        let mut chunk = vec![0u8; STREAM_BUF_SIZE];
        let mut lf_count = 0usize;
        let mut any_bytes = false;
        loop {
            let read_n = reader.read(&mut chunk)?;
            if read_n == 0 {
                break;
            }
            any_bytes = true;
            let mut i = 0;
            while i + 1 < read_n {
                let is_lf = if enc == UTF_16LE {
                    chunk[i] == 0x0A && chunk[i + 1] == 0x00
                } else {
                    chunk[i] == 0x00 && chunk[i + 1] == 0x0A
                };
                if is_lf {
                    lf_count += 1;
                }
                i += 2;
            }
        }
        total_lines = if any_bytes { lf_count + 1 } else { 0 };
    } else {
        loop {
            buf.clear();
            let read_n = reader.read_until(b'\n', &mut buf)?;
            if read_n == 0 {
                break;
            }
            total_lines += 1;
            if preview_lines.len() < 12 {
                preview_lines.push(decode_line_bytes(&buf, enc, total_lines == 1));
            }
        }
    }

    let detected_delimiter = detect_delimiter(&preview_lines);
    let file_name = path
        .file_name()
        .map(|s| s.to_string_lossy().into_owned())
        .unwrap_or_else(|| path.display().to_string());

    Ok(LargeFileInfo {
        path: path.display().to_string(),
        file_name,
        byte_size,
        total_lines,
        detected_encoding: enc_name.to_string(),
        has_bom,
        detected_eol: eol.to_string(),
        detected_delimiter,
        preview_lines,
    })
}

/// Read a streaming window of lines from a large file, either starting at `start_line` (1-based)
/// or seeking directly to `byte_offset` (EmEditor Large File Controller byte-window mode!).
pub fn read_large_file_chunk(
    path: &Path,
    start_line: usize,
    max_lines: usize,
    byte_offset: Option<u64>,
    encoding_override: Option<&str>,
) -> Result<LargeFileChunk, VaultError> {
    let meta = fs::metadata(path)?;
    if !meta.is_file() {
        return Err(VaultError::NotFound(path.display().to_string()));
    }
    let total_bytes = meta.len();
    let max_lines = max_lines.clamp(1, 5000);

    let mut f = File::open(path)?;
    let mut sample = vec![0u8; 8192];
    let sn = f.read(&mut sample)?;
    sample.truncate(sn);
    let (detected_enc, _) = detect_encoding_and_bom(&sample);
    let enc_label = encoding_override
        .filter(|s| !s.trim().is_empty())
        .unwrap_or(detected_enc);
    let enc = resolve_encoding(enc_label);

    // Byte-offset seek mode (instant O(1) seek into multi-GB files!)
    if let Some(raw_off) = byte_offset {
        let clamped_off = raw_off.min(total_bytes);
        f.seek(SeekFrom::Start(clamped_off))?;
        let mut reader = BufReader::with_capacity(STREAM_BUF_SIZE, f);
        let mut cur_offset = clamped_off;
        let mut buf = Vec::with_capacity(1024);

        // If seeking into the middle of a line (raw_off > 0), advance past the partial fragment
        // so we start cleanly on a complete line boundary.
        if clamped_off > 0 && clamped_off < total_bytes {
            let skipped = reader.read_until(b'\n', &mut buf)? as u64;
            cur_offset += skipped;
        }

        let start_byte = cur_offset;
        let mut lines = Vec::with_capacity(max_lines.min(500));
        let mut seq = 1usize;
        let mut eof = false;

        while lines.len() < max_lines {
            buf.clear();
            let n = reader.read_until(b'\n', &mut buf)?;
            if n == 0 {
                eof = true;
                break;
            }
            let text = decode_line_bytes(&buf, enc, cur_offset == 0);
            lines.push(FileChunkLine {
                line_number: seq,
                byte_offset: cur_offset,
                text,
            });
            cur_offset += n as u64;
            seq += 1;
        }
        if cur_offset >= total_bytes {
            eof = true;
        }

        return Ok(LargeFileChunk {
            path: path.display().to_string(),
            encoding: enc_label.to_string(),
            start_line: 1,
            end_line: lines.len(),
            start_byte,
            end_byte: cur_offset,
            total_bytes,
            eof,
            lines,
        });
    }

    // Line-number streaming mode (1-based `start_line`)
    let target_start = start_line.max(1);
    f.seek(SeekFrom::Start(0))?;
    let mut reader = BufReader::with_capacity(STREAM_BUF_SIZE, f);
    let mut buf = Vec::with_capacity(1024);
    let mut cur_line = 0usize;
    let mut cur_offset = 0u64;
    let mut start_byte = 0u64;
    let mut lines = Vec::with_capacity(max_lines.min(500));
    let mut eof = false;

    loop {
        buf.clear();
        let n = reader.read_until(b'\n', &mut buf)?;
        if n == 0 {
            eof = true;
            break;
        }
        cur_line += 1;
        if cur_line >= target_start {
            if lines.is_empty() {
                start_byte = cur_offset;
            }
            let text = decode_line_bytes(&buf, enc, cur_line == 1);
            lines.push(FileChunkLine {
                line_number: cur_line,
                byte_offset: cur_offset,
                text,
            });
            cur_offset += n as u64;
            if lines.len() >= max_lines {
                break;
            }
        } else {
            cur_offset += n as u64;
        }
    }
    if cur_offset >= total_bytes {
        eof = true;
    }

    let end_line = lines.last().map(|l| l.line_number).unwrap_or(target_start);

    Ok(LargeFileChunk {
        path: path.display().to_string(),
        encoding: enc_label.to_string(),
        start_line: target_start,
        end_line,
        start_byte,
        end_byte: cur_offset,
        total_bytes,
        eof,
        lines,
    })
}

/// Streaming search / filter over arbitrarily large files without loading the file into RAM.
pub fn search_large_file(
    path: &Path,
    query: &str,
    is_regex: bool,
    case_sensitive: bool,
    invert_match: bool,
    max_hits: usize,
    encoding_override: Option<&str>,
) -> Result<LargeFileSearchResult, VaultError> {
    if query.is_empty() {
        return Ok(LargeFileSearchResult {
            total_matched_lines: 0,
            truncated: false,
            scanned_lines: 0,
            hits: Vec::new(),
        });
    }

    let regex = if is_regex {
        Some(
            RegexBuilder::new(query)
                .case_insensitive(!case_sensitive)
                .build()
                .map_err(|e| VaultError::Index(format!("正则表达式语法错误: {e}")))?,
        )
    } else {
        None
    };
    let lowered_query = if !is_regex && !case_sensitive {
        query.to_lowercase()
    } else {
        String::new()
    };

    let mut f = File::open(path)?;
    let mut sample = vec![0u8; 8192];
    let sn = f.read(&mut sample)?;
    sample.truncate(sn);
    let (detected_enc, _) = detect_encoding_and_bom(&sample);
    let enc = resolve_encoding(
        encoding_override
            .filter(|s| !s.trim().is_empty())
            .unwrap_or(detected_enc),
    );

    f.seek(SeekFrom::Start(0))?;
    let mut reader = BufReader::with_capacity(STREAM_BUF_SIZE, f);
    let mut buf = Vec::with_capacity(1024);
    let mut line_no = 0usize;
    let mut byte_offset = 0u64;
    let mut total_matched = 0usize;
    let mut hits = Vec::new();
    let max_hits = max_hits.clamp(1, 5000);

    loop {
        buf.clear();
        let n = reader.read_until(b'\n', &mut buf)?;
        if n == 0 {
            break;
        }
        line_no += 1;
        let text = decode_line_bytes(&buf, enc, line_no == 1);
        let raw_match = if let Some(re) = &regex {
            re.is_match(&text)
        } else if case_sensitive {
            text.contains(query)
        } else {
            text.to_lowercase().contains(&lowered_query)
        };
        let matched = if invert_match { !raw_match } else { raw_match };

        if matched {
            total_matched += 1;
            if hits.len() < max_hits {
                hits.push(LargeFileSearchHit {
                    line_number: line_no,
                    byte_offset,
                    text,
                });
            }
        }
        byte_offset += n as u64;
    }

    Ok(LargeFileSearchResult {
        total_matched_lines: total_matched,
        truncated: total_matched > hits.len(),
        scanned_lines: line_no,
        hits,
    })
}

/// Transform a large file into `output_path` (sort, dedup, remove empty, filter/extract, or convert encoding/EOL).
pub fn transform_large_file(
    input_path: &Path,
    output_path: &Path,
    op: LargeFileTransformOp,
    encoding_override: Option<&str>,
) -> Result<LargeFileTransformResult, VaultError> {
    let mut f = File::open(input_path)?;
    let mut sample = vec![0u8; 8192];
    let sn = f.read(&mut sample)?;
    sample.truncate(sn);
    let (detected_enc, _) = detect_encoding_and_bom(&sample);
    let enc = resolve_encoding(
        encoding_override
            .filter(|s| !s.trim().is_empty())
            .unwrap_or(detected_enc),
    );
    f.seek(SeekFrom::Start(0))?;

    if let Some(parent) = output_path.parent() {
        fs::create_dir_all(parent)?;
    }

    let mut reader = BufReader::with_capacity(STREAM_BUF_SIZE, f);
    let mut buf = Vec::with_capacity(1024);
    let mut input_lines = 0usize;
    let mut output_lines = 0usize;

    match op {
        LargeFileTransformOp::DedupLines { case_sensitive } => {
            let mut writer = BufWriter::with_capacity(STREAM_BUF_SIZE, File::create(output_path)?);
            let mut seen = HashSet::new();
            loop {
                buf.clear();
                let n = reader.read_until(b'\n', &mut buf)?;
                if n == 0 {
                    break;
                }
                input_lines += 1;
                let line = decode_line_bytes(&buf, enc, input_lines == 1);
                let key = if case_sensitive {
                    line.clone()
                } else {
                    line.to_lowercase()
                };
                if seen.insert(key) {
                    writer.write_all(line.as_bytes())?;
                    writer.write_all(b"\n")?;
                    output_lines += 1;
                }
            }
            writer.flush()?;
        }
        LargeFileTransformOp::RemoveEmptyLines { trim_whitespace } => {
            let mut writer = BufWriter::with_capacity(STREAM_BUF_SIZE, File::create(output_path)?);
            loop {
                buf.clear();
                let n = reader.read_until(b'\n', &mut buf)?;
                if n == 0 {
                    break;
                }
                input_lines += 1;
                let line = decode_line_bytes(&buf, enc, input_lines == 1);
                let empty = if trim_whitespace {
                    line.trim().is_empty()
                } else {
                    line.is_empty()
                };
                if !empty {
                    writer.write_all(line.as_bytes())?;
                    writer.write_all(b"\n")?;
                    output_lines += 1;
                }
            }
            writer.flush()?;
        }
        LargeFileTransformOp::FilterLines {
            query,
            is_regex,
            case_sensitive,
            invert,
        } => {
            let regex = if is_regex {
                Some(
                    RegexBuilder::new(&query)
                        .case_insensitive(!case_sensitive)
                        .build()
                        .map_err(|e| VaultError::Index(format!("正则表达式语法错误: {e}")))?,
                )
            } else {
                None
            };
            let lowered = if !is_regex && !case_sensitive {
                query.to_lowercase()
            } else {
                String::new()
            };
            let mut writer = BufWriter::with_capacity(STREAM_BUF_SIZE, File::create(output_path)?);
            loop {
                buf.clear();
                let n = reader.read_until(b'\n', &mut buf)?;
                if n == 0 {
                    break;
                }
                input_lines += 1;
                let line = decode_line_bytes(&buf, enc, input_lines == 1);
                let matched_raw = if let Some(re) = &regex {
                    re.is_match(&line)
                } else if case_sensitive {
                    line.contains(&query)
                } else {
                    line.to_lowercase().contains(&lowered)
                };
                if if invert { !matched_raw } else { matched_raw } {
                    writer.write_all(line.as_bytes())?;
                    writer.write_all(b"\n")?;
                    output_lines += 1;
                }
            }
            writer.flush()?;
        }
        LargeFileTransformOp::SortLines {
            descending,
            numeric,
            by_length,
            case_sensitive,
        } => {
            let mut all_lines = Vec::new();
            loop {
                buf.clear();
                let n = reader.read_until(b'\n', &mut buf)?;
                if n == 0 {
                    break;
                }
                input_lines += 1;
                all_lines.push(decode_line_bytes(&buf, enc, input_lines == 1));
            }
            all_lines.sort_by(|a, b| {
                let ord = if by_length {
                    a.chars().count().cmp(&b.chars().count()).then_with(|| a.cmp(b))
                } else if numeric {
                    let fa = parse_leading_number(a);
                    let fb = parse_leading_number(b);
                    fa.partial_cmp(&fb)
                        .unwrap_or(std::cmp::Ordering::Equal)
                        .then_with(|| a.cmp(b))
                } else if case_sensitive {
                    a.cmp(b)
                } else {
                    a.to_lowercase().cmp(&b.to_lowercase())
                };
                if descending {
                    ord.reverse()
                } else {
                    ord
                }
            });
            let mut writer = BufWriter::with_capacity(STREAM_BUF_SIZE, File::create(output_path)?);
            for line in &all_lines {
                writer.write_all(line.as_bytes())?;
                writer.write_all(b"\n")?;
                output_lines += 1;
            }
            writer.flush()?;
        }
        LargeFileTransformOp::ConvertEncodingEol {
            target_encoding,
            target_eol,
            add_bom,
        } => {
            let out_enc = resolve_encoding(&target_encoding);
            let eol_str = match target_eol.to_ascii_uppercase().as_str() {
                "CRLF" => "\r\n",
                "CR" => "\r",
                _ => "\n",
            };
            let mut writer = BufWriter::with_capacity(STREAM_BUF_SIZE, File::create(output_path)?);
            if add_bom && out_enc == UTF_8 {
                writer.write_all(&[0xEF, 0xBB, 0xBF])?;
            } else if add_bom && out_enc == UTF_16LE {
                writer.write_all(&[0xFF, 0xFE])?;
            } else if add_bom && out_enc == UTF_16BE {
                writer.write_all(&[0xFE, 0xFF])?;
            }
            loop {
                buf.clear();
                let n = reader.read_until(b'\n', &mut buf)?;
                if n == 0 {
                    break;
                }
                input_lines += 1;
                let line = decode_line_bytes(&buf, enc, input_lines == 1);
                let full_line = format!("{line}{eol_str}");
                if out_enc == UTF_16LE {
                    for u in full_line.encode_utf16() {
                        writer.write_all(&u.to_le_bytes())?;
                    }
                } else if out_enc == UTF_16BE {
                    for u in full_line.encode_utf16() {
                        writer.write_all(&u.to_be_bytes())?;
                    }
                } else {
                    let (encoded, _, _) = out_enc.encode(&full_line);
                    writer.write_all(&encoded)?;
                }
                output_lines += 1;
            }
            writer.flush()?;
        }
    }

    let output_bytes = fs::metadata(output_path)?.len();
    Ok(LargeFileTransformResult {
        output_path: output_path.display().to_string(),
        input_lines,
        output_lines,
        output_bytes,
    })
}

fn parse_leading_number(s: &str) -> f64 {
    let trimmed = s.trim_start();
    let token: String = trimmed
        .chars()
        .take_while(|c| c.is_ascii_digit() || matches!(*c, '.' | '-' | '+'))
        .collect();
    token.parse::<f64>().unwrap_or(f64::INFINITY)
}

/// Split a large file into multiple parts by either line count (`lines_per_file`) or byte size (`bytes_per_file`).
pub fn split_large_file(
    input_path: &Path,
    output_dir: &Path,
    lines_per_file: Option<usize>,
    bytes_per_file: Option<u64>,
) -> Result<LargeFileSplitResult, VaultError> {
    if lines_per_file.is_none() && bytes_per_file.is_none() {
        return Err(VaultError::Index(
            "请指定每个分片的行数或字节大小".to_string(),
        ));
    }
    fs::create_dir_all(output_dir)?;
    let stem = input_path
        .file_stem()
        .map(|s| s.to_string_lossy().into_owned())
        .unwrap_or_else(|| "part".to_string());
    let ext = input_path
        .extension()
        .map(|s| format!(".{}", s.to_string_lossy()))
        .unwrap_or_default();

    let mut reader = BufReader::with_capacity(STREAM_BUF_SIZE, File::open(input_path)?);
    let mut buf = Vec::with_capacity(1024);
    let mut part_idx = 0usize;
    let mut cur_lines = 0usize;
    let mut cur_bytes = 0u64;
    let mut total_lines = 0usize;
    let mut output_files: Vec<String> = Vec::new();
    let mut writer: Option<BufWriter<File>> = None;

    let open_next_part = |idx: usize, files: &mut Vec<String>| -> Result<BufWriter<File>, VaultError> {
        let part_path: PathBuf = output_dir.join(format!("{stem}_part{:03}{ext}", idx));
        files.push(part_path.display().to_string());
        Ok(BufWriter::with_capacity(
            STREAM_BUF_SIZE,
            File::create(part_path)?,
        ))
    };

    loop {
        buf.clear();
        let n = reader.read_until(b'\n', &mut buf)?;
        if n == 0 {
            break;
        }
        let need_new = writer.is_none()
            || lines_per_file.map(|limit| cur_lines >= limit.max(1)).unwrap_or(false)
            || bytes_per_file
                .map(|limit| cur_bytes > 0 && cur_bytes + n as u64 > limit.max(1024))
                .unwrap_or(false);

        if need_new {
            if let Some(mut w) = writer.take() {
                w.flush()?;
            }
            part_idx += 1;
            writer = Some(open_next_part(part_idx, &mut output_files)?);
            cur_lines = 0;
            cur_bytes = 0;
        }

        if let Some(w) = writer.as_mut() {
            w.write_all(&buf)?;
        }
        cur_lines += 1;
        cur_bytes += n as u64;
        total_lines += 1;
    }

    if let Some(mut w) = writer.take() {
        w.flush()?;
    }

    Ok(LargeFileSplitResult {
        total_parts: output_files.len(),
        output_files,
        total_lines,
    })
}

/// Merge multiple files sequentially into a single output file using buffered streaming I/O.
pub fn merge_large_files(
    input_paths: &[PathBuf],
    output_path: &Path,
    insert_newline_between: bool,
) -> Result<LargeFileTransformResult, VaultError> {
    if input_paths.is_empty() {
        return Err(VaultError::Index("请至少选择两个待合并的文件".to_string()));
    }
    if let Some(parent) = output_path.parent() {
        fs::create_dir_all(parent)?;
    }

    let mut writer = BufWriter::with_capacity(STREAM_BUF_SIZE, File::create(output_path)?);
    let mut total_lines = 0usize;
    let mut buf = Vec::with_capacity(1024);

    for (idx, p) in input_paths.iter().enumerate() {
        let mut reader = BufReader::with_capacity(STREAM_BUF_SIZE, File::open(p)?);
        let mut last_ended_newline = true;
        loop {
            buf.clear();
            let n = reader.read_until(b'\n', &mut buf)?;
            if n == 0 {
                break;
            }
            last_ended_newline = buf.ends_with(b"\n");
            writer.write_all(&buf)?;
            total_lines += 1;
        }
        if insert_newline_between && idx + 1 < input_paths.len() && !last_ended_newline {
            writer.write_all(b"\n")?;
        }
    }
    writer.flush()?;
    let output_bytes = fs::metadata(output_path)?.len();

    Ok(LargeFileTransformResult {
        output_path: output_path.display().to_string(),
        input_lines: total_lines,
        output_lines: total_lines,
        output_bytes,
    })
}

// ---------------------------------------------------------------------------
// Binary <-> Base64 Conversion & Magic-Byte Detection
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BinaryToBase64Result {
    pub input_path: String,
    pub output_path: Option<String>,
    pub byte_size: u64,
    pub base64_len: usize,
    pub detected_mime: String,
    pub suggested_ext: String,
    pub hex_preview: String,
    /// Inline Base64 payload (None if written directly to `output_path` or exceeds inline preview limit).
    pub base64_text: Option<String>,
    pub inline_truncated: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Base64ToBinaryResult {
    pub output_path: String,
    pub byte_size: u64,
    pub detected_mime: String,
    pub suggested_ext: String,
    pub hex_preview: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Base64InspectResult {
    pub byte_size: usize,
    pub detected_mime: String,
    pub suggested_ext: String,
    pub hex_preview: String,
    pub had_data_uri: bool,
}

pub fn format_hex_preview(bytes: &[u8], max_bytes: usize) -> String {
    let slice = &bytes[..bytes.len().min(max_bytes)];
    let mut lines = Vec::new();
    for (row, chunk) in slice.chunks(16).enumerate() {
        let hex_part: Vec<String> = chunk.iter().map(|b| format!("{b:02X}")).collect();
        let ascii_part: String = chunk
            .iter()
            .map(|&b| if (0x20..=0x7E).contains(&b) { b as char } else { '.' })
            .collect();
        lines.push(format!(
            "{:04X}: {:<47}  {}",
            row * 16,
            hex_part.join(" "),
            ascii_part
        ));
    }
    lines.join("\n")
}

/// Detect common binary file MIME & extension from leading magic bytes.
pub fn detect_magic_type(bytes: &[u8], fallback_path: Option<&Path>) -> (&'static str, &'static str) {
    if bytes.starts_with(&[0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]) {
        return ("image/png", "png");
    }
    if bytes.starts_with(&[0xFF, 0xD8, 0xFF]) {
        return ("image/jpeg", "jpg");
    }
    if bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a") {
        return ("image/gif", "gif");
    }
    if bytes.len() >= 12 && bytes.starts_with(b"RIFF") && &bytes[8..12] == b"WEBP" {
        return ("image/webp", "webp");
    }
    if bytes.len() >= 12 && bytes.starts_with(b"RIFF") && &bytes[8..12] == b"WAVE" {
        return ("audio/wav", "wav");
    }
    if bytes.starts_with(b"%PDF-") {
        return ("application/pdf", "pdf");
    }
    if bytes.starts_with(&[0x50, 0x4B, 0x03, 0x04])
        || bytes.starts_with(&[0x50, 0x4B, 0x05, 0x06])
    {
        return ("application/zip", "zip");
    }
    if bytes.starts_with(&[0x1F, 0x8B]) {
        return ("application/gzip", "gz");
    }
    if bytes.starts_with(&[0x37, 0x7A, 0xBC, 0xAF, 0x27, 0x1C]) {
        return ("application/x-7z-compressed", "7z");
    }
    if bytes.starts_with(&[0x7F, b'E', b'L', b'F']) {
        return ("application/x-elf", "elf");
    }
    if bytes.starts_with(b"MZ") {
        return ("application/vnd.microsoft.portable-executable", "exe");
    }
    if bytes.starts_with(&[0x00, b'a', b's', b'm']) {
        return ("application/wasm", "wasm");
    }
    if bytes.starts_with(b"SQLite format 3\0") {
        return ("application/vnd.sqlite3", "sqlite");
    }
    if bytes.len() >= 8 && &bytes[4..8] == b"ftyp" {
        return ("video/mp4", "mp4");
    }
    if bytes.starts_with(b"ID3") || (bytes.len() >= 2 && bytes[0] == 0xFF && (bytes[1] & 0xE0) == 0xE0) {
        return ("audio/mpeg", "mp3");
    }
    if bytes.starts_with(b"<svg") || bytes.starts_with(b"<?xml") {
        return ("image/svg+xml", "svg");
    }
    if let Some(p) = fallback_path {
        if let Some(ext) = p.extension().and_then(|s| s.to_str()) {
            match ext.to_ascii_lowercase().as_str() {
                "txt" | "log" | "md" => return ("text/plain", "txt"),
                "json" => return ("application/json", "json"),
                "csv" => return ("text/csv", "csv"),
                "html" | "htm" => return ("text/html", "html"),
                "ico" => return ("image/x-icon", "ico"),
                _ => {}
            }
        }
    }
    if std::str::from_utf8(&bytes[..bytes.len().min(512)]).is_ok() && !bytes.is_empty() {
        return ("text/plain", "txt");
    }
    ("application/octet-stream", "bin")
}

/// Normalize arbitrary user-supplied Base64 text: strips optional `data:...;base64,` prefix,
/// removes all ASCII whitespace/newlines, converts URL-safe `-`/`_` to `+`/`/`, and adds missing `=`.
fn normalize_base64_input(raw: &str) -> (String, bool) {
    let trimmed = raw.trim();
    let (body, had_data_uri) = if trimmed.starts_with("data:") {
        if let Some(idx) = trimmed.find(";base64,") {
            (&trimmed[idx + ";base64,".len()..], true)
        } else {
            (trimmed, false)
        }
    } else {
        (trimmed, false)
    };

    let mut clean = String::with_capacity(body.len());
    for ch in body.chars() {
        if ch.is_ascii_whitespace() {
            continue;
        }
        match ch {
            '-' => clean.push('+'),
            '_' => clean.push('/'),
            other => clean.push(other),
        }
    }
    let rem = clean.len() % 4;
    if rem == 2 {
        clean.push_str("==");
    } else if rem == 3 {
        clean.push('=');
    }
    (clean, had_data_uri)
}

fn wrap_base64_lines(b64: &str, width: usize) -> String {
    if width == 0 || b64.len() <= width {
        return b64.to_string();
    }
    let mut out = String::with_capacity(b64.len() + b64.len() / width + 2);
    for (idx, chunk) in b64.as_bytes().chunks(width).enumerate() {
        if idx > 0 {
            out.push('\n');
        }
        out.push_str(std::str::from_utf8(chunk).unwrap_or(""));
    }
    out
}

/// Encode a local binary file to Base64 (inline or directly written to `output_path`).
pub fn binary_file_to_base64(
    input_path: &Path,
    output_path: Option<&Path>,
    line_wrap: usize,
    include_data_uri: bool,
) -> Result<BinaryToBase64Result, VaultError> {
    const MAX_INLINE_BYTES: u64 = 16 * 1024 * 1024; // 16 MB inline cap; larger files stream to output_path
    let meta = fs::metadata(input_path)?;
    if !meta.is_file() {
        return Err(VaultError::NotFound(input_path.display().to_string()));
    }
    let byte_size = meta.len();

    if output_path.is_none() && byte_size > MAX_INLINE_BYTES {
        return Err(VaultError::Index(format!(
            "文件体积 ({:.2} MB) 超过界面直接显示上限 (16 MB)，请选择「直接导出到 Base64 文件」",
            byte_size as f64 / (1024.0 * 1024.0)
        )));
    }

    let bytes = fs::read(input_path)?;
    let (mime, ext) = detect_magic_type(&bytes, Some(input_path));
    let hex_preview = format_hex_preview(&bytes, 64);

    let encoded_raw = BASE64_STANDARD.encode(&bytes);
    let wrapped = if line_wrap > 0 {
        wrap_base64_lines(&encoded_raw, line_wrap)
    } else {
        encoded_raw
    };
    let final_b64 = if include_data_uri {
        format!("data:{mime};base64,{wrapped}")
    } else {
        wrapped
    };
    let base64_len = final_b64.len();

    if let Some(out_p) = output_path {
        if let Some(parent) = out_p.parent() {
            fs::create_dir_all(parent)?;
        }
        fs::write(out_p, final_b64.as_bytes())?;
        let preview_inline = if base64_len <= 512 * 1024 {
            Some(final_b64)
        } else {
            None
        };
        return Ok(BinaryToBase64Result {
            input_path: input_path.display().to_string(),
            output_path: Some(out_p.display().to_string()),
            byte_size,
            base64_len,
            detected_mime: mime.to_string(),
            suggested_ext: ext.to_string(),
            hex_preview,
            inline_truncated: preview_inline.is_none(),
            base64_text: preview_inline,
        });
    }

    Ok(BinaryToBase64Result {
        input_path: input_path.display().to_string(),
        output_path: None,
        byte_size,
        base64_len,
        detected_mime: mime.to_string(),
        suggested_ext: ext.to_string(),
        hex_preview,
        base64_text: Some(final_b64),
        inline_truncated: false,
    })
}

/// Inspect Base64 text without writing to disk: validates format, detects file type & Hex preview.
pub fn inspect_base64_payload(raw_base64: &str) -> Result<Base64InspectResult, VaultError> {
    let (clean, had_data_uri) = normalize_base64_input(raw_base64);
    if clean.is_empty() {
        return Err(VaultError::Index("Base64 内容为空".to_string()));
    }
    let bytes = BASE64_STANDARD
        .decode(clean.as_bytes())
        .map_err(|e| VaultError::Index(format!("Base64 解码失败：{e}")))?;
    let (mime, ext) = detect_magic_type(&bytes, None);
    let hex_preview = format_hex_preview(&bytes, 64);
    Ok(Base64InspectResult {
        byte_size: bytes.len(),
        detected_mime: mime.to_string(),
        suggested_ext: ext.to_string(),
        hex_preview,
        had_data_uri,
    })
}

/// Decode Base64 (from inline text or an input file on disk) and dump raw bytes to `output_path`.
pub fn base64_to_binary_file(
    raw_base64: Option<&str>,
    input_file: Option<&Path>,
    output_path: &Path,
) -> Result<Base64ToBinaryResult, VaultError> {
    let source_text = match (raw_base64, input_file) {
        (Some(text), _) if !text.trim().is_empty() => text.to_string(),
        (_, Some(path)) => fs::read_to_string(path)?,
        _ => return Err(VaultError::Index("请提供 Base64 文本或选择一个 Base64 文件".to_string())),
    };

    let (clean, _) = normalize_base64_input(&source_text);
    if clean.is_empty() {
        return Err(VaultError::Index("Base64 内容为空".to_string()));
    }
    let bytes = BASE64_STANDARD
        .decode(clean.as_bytes())
        .map_err(|e| VaultError::Index(format!("Base64 解码失败，请检查内容是否完整：{e}")))?;

    if let Some(parent) = output_path.parent() {
        fs::create_dir_all(parent)?;
    }
    fs::write(output_path, &bytes)?;

    let (mime, ext) = detect_magic_type(&bytes, Some(output_path));
    let hex_preview = format_hex_preview(&bytes, 64);

    Ok(Base64ToBinaryResult {
        output_path: output_path.display().to_string(),
        byte_size: bytes.len() as u64,
        detected_mime: mime.to_string(),
        suggested_ext: ext.to_string(),
        hex_preview,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::TempDir;

    #[test]
    fn test_inspect_chunk_search_and_split_merge() {
        let dir = TempDir::new().unwrap();
        let file = dir.path().join("sample.csv");
        let mut content = String::from("id,name,score\n");
        for i in 1..=200 {
            content.push_str(&format!("{i},user_{i},{}\n", i * 10));
        }
        fs::write(&file, &content).unwrap();

        let info = inspect_large_file(&file).unwrap();
        assert_eq!(info.total_lines, 201);
        assert_eq!(info.detected_encoding, "UTF-8");
        assert_eq!(info.detected_eol, "LF");
        assert_eq!(info.detected_delimiter.as_deref(), Some(","));

        // Line-based chunk read
        let chunk = read_large_file_chunk(&file, 100, 10, None, None).unwrap();
        assert_eq!(chunk.lines.len(), 10);
        assert_eq!(chunk.lines[0].line_number, 100);
        assert!(chunk.lines[0].text.starts_with("99,user_99,"));

        // Byte-offset controller seek
        let mid = info.byte_size / 2;
        let seek_chunk = read_large_file_chunk(&file, 1, 5, Some(mid), None).unwrap();
        assert_eq!(seek_chunk.lines.len(), 5);
        assert!(seek_chunk.start_byte >= mid);

        // Streaming regex search
        let found = search_large_file(&file, r"^15\d,", true, true, false, 50, None).unwrap();
        assert_eq!(found.total_matched_lines, 10); // 150..159

        // Split & merge roundtrip
        let split_dir = dir.path().join("parts");
        let split_res = split_large_file(&file, &split_dir, Some(80), None).unwrap();
        assert_eq!(split_res.total_parts, 3);
        assert_eq!(split_res.total_lines, 201);

        let merged = dir.path().join("merged.csv");
        let part_paths: Vec<PathBuf> = split_res.output_files.iter().map(PathBuf::from).collect();
        let merge_res = merge_large_files(&part_paths, &merged, false).unwrap();
        assert_eq!(merge_res.output_lines, 201);
        assert_eq!(fs::read_to_string(&merged).unwrap(), content);
    }

    #[test]
    fn test_gbk_detection_and_encoding_conversion_and_dedup_sort() {
        let dir = TempDir::new().unwrap();
        let gbk_file = dir.path().join("gbk.txt");
        let (encoded, _, _) = GB18030.encode("你好世界\r\n测试文本\r\n你好世界\r\n");
        fs::write(&gbk_file, &encoded).unwrap();

        let info = inspect_large_file(&gbk_file).unwrap();
        assert_eq!(info.detected_encoding, "GB18030");
        assert_eq!(info.detected_eol, "CRLF");
        assert_eq!(info.preview_lines[0], "你好世界");

        let deduped = dir.path().join("deduped.txt");
        let res = transform_large_file(
            &gbk_file,
            &deduped,
            LargeFileTransformOp::DedupLines {
                case_sensitive: true,
            },
            None,
        )
        .unwrap();
        assert_eq!(res.input_lines, 3);
        assert_eq!(res.output_lines, 2);
        assert_eq!(fs::read_to_string(&deduped).unwrap(), "你好世界\n测试文本\n");
    }

    #[test]
    fn test_binary_and_base64_roundtrip_with_magic_detection() {
        let dir = TempDir::new().unwrap();
        let bin_in = dir.path().join("demo.png");
        // PNG magic header + sample binary payload (non-UTF-8 bytes)
        let payload: Vec<u8> = vec![
            0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0x00, 0xFF, 0xFE, 0x42, 0x99,
        ];
        fs::write(&bin_in, &payload).unwrap();

        let enc = binary_file_to_base64(&bin_in, None, 76, true).unwrap();
        assert_eq!(enc.detected_mime, "image/png");
        assert_eq!(enc.suggested_ext, "png");
        assert_eq!(enc.byte_size, payload.len() as u64);
        let b64_text = enc.base64_text.unwrap();
        assert!(b64_text.starts_with("data:image/png;base64,"));

        let inspected = inspect_base64_payload(&b64_text).unwrap();
        assert!(inspected.had_data_uri);
        assert_eq!(inspected.suggested_ext, "png");
        assert_eq!(inspected.byte_size, payload.len());
        assert!(inspected.hex_preview.contains("89 50 4E 47"));

        let bin_out = dir.path().join("restored.png");
        let dec = base64_to_binary_file(Some(&b64_text), None, &bin_out).unwrap();
        assert_eq!(dec.byte_size, payload.len() as u64);
        assert_eq!(fs::read(&bin_out).unwrap(), payload);
    }
}
