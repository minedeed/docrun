use std::path::PathBuf;

use docrun_vault::{
    base64_to_binary_file, binary_file_to_base64, inspect_base64_payload, inspect_large_file,
    merge_large_files, read_large_file_chunk, search_large_file, split_large_file,
    transform_large_file, Base64InspectResult, Base64ToBinaryResult, BinaryToBase64Result,
    LargeFileChunk, LargeFileInfo, LargeFileSearchResult, LargeFileSplitResult,
    LargeFileTransformOp, LargeFileTransformResult,
};

// --- EmEditor-Style Streaming Large File & Local File Commands ---

#[tauri::command]
pub async fn large_file_inspect(path: String) -> Result<LargeFileInfo, String> {
    let p = PathBuf::from(path);
    tokio::task::spawn_blocking(move || inspect_large_file(&p).map_err(|e| e.to_string()))
        .await
        .map_err(|e| format!("large_file_inspect failed: {e}"))?
}

#[tauri::command]
pub async fn large_file_read_chunk(
    path: String,
    start_line: usize,
    max_lines: usize,
    byte_offset: Option<u64>,
    encoding: Option<String>,
) -> Result<LargeFileChunk, String> {
    let p = PathBuf::from(path);
    tokio::task::spawn_blocking(move || {
        read_large_file_chunk(&p, start_line, max_lines, byte_offset, encoding.as_deref())
            .map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| format!("large_file_read_chunk failed: {e}"))?
}

#[tauri::command]
pub async fn large_file_search(
    path: String,
    query: String,
    is_regex: bool,
    case_sensitive: bool,
    invert_match: bool,
    max_hits: usize,
    encoding: Option<String>,
) -> Result<LargeFileSearchResult, String> {
    let p = PathBuf::from(path);
    tokio::task::spawn_blocking(move || {
        search_large_file(
            &p,
            &query,
            is_regex,
            case_sensitive,
            invert_match,
            max_hits,
            encoding.as_deref(),
        )
        .map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| format!("large_file_search failed: {e}"))?
}

#[tauri::command]
pub async fn large_file_transform(
    input_path: String,
    output_path: String,
    op: LargeFileTransformOp,
    encoding: Option<String>,
) -> Result<LargeFileTransformResult, String> {
    let inp = PathBuf::from(input_path);
    let out = PathBuf::from(output_path);
    tokio::task::spawn_blocking(move || {
        transform_large_file(&inp, &out, op, encoding.as_deref()).map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| format!("large_file_transform failed: {e}"))?
}

#[tauri::command]
pub async fn large_file_split(
    input_path: String,
    output_dir: String,
    lines_per_file: Option<usize>,
    bytes_per_file: Option<u64>,
) -> Result<LargeFileSplitResult, String> {
    let inp = PathBuf::from(input_path);
    let out_dir = PathBuf::from(output_dir);
    tokio::task::spawn_blocking(move || {
        split_large_file(&inp, &out_dir, lines_per_file, bytes_per_file).map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| format!("large_file_split failed: {e}"))?
}

#[tauri::command]
pub async fn large_file_merge(
    input_paths: Vec<String>,
    output_path: String,
    insert_newline_between: bool,
) -> Result<LargeFileTransformResult, String> {
    let inputs: Vec<PathBuf> = input_paths.into_iter().map(PathBuf::from).collect();
    let out = PathBuf::from(output_path);
    tokio::task::spawn_blocking(move || {
        merge_large_files(&inputs, &out, insert_newline_between).map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| format!("large_file_merge failed: {e}"))?
}

#[tauri::command]
pub async fn binary_to_base64_cmd(
    input_path: String,
    output_path: Option<String>,
    line_wrap: usize,
    include_data_uri: bool,
) -> Result<BinaryToBase64Result, String> {
    let inp = PathBuf::from(input_path);
    let out = output_path.map(PathBuf::from);
    tokio::task::spawn_blocking(move || {
        binary_file_to_base64(&inp, out.as_deref(), line_wrap, include_data_uri)
            .map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| format!("binary_to_base64_cmd failed: {e}"))?
}

#[tauri::command]
pub async fn base64_to_binary_cmd(
    base64_text: Option<String>,
    input_file: Option<String>,
    output_path: String,
) -> Result<Base64ToBinaryResult, String> {
    let inp = input_file.map(PathBuf::from);
    let out = PathBuf::from(output_path);
    tokio::task::spawn_blocking(move || {
        base64_to_binary_file(base64_text.as_deref(), inp.as_deref(), &out)
            .map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| format!("base64_to_binary_cmd failed: {e}"))?
}

#[tauri::command]
pub async fn inspect_base64_cmd(base64_text: String) -> Result<Base64InspectResult, String> {
    tokio::task::spawn_blocking(move || {
        inspect_base64_payload(&base64_text).map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| format!("inspect_base64_cmd failed: {e}"))?
}


#[tauri::command]
pub async fn read_local_text_file(path: String, max_bytes: Option<usize>) -> Result<String, String> {
    let p = PathBuf::from(path);
    let limit = max_bytes.unwrap_or(10 * 1024 * 1024);
    tokio::task::spawn_blocking(move || {
        let meta = std::fs::metadata(&p).map_err(|e| e.to_string())?;
        if meta.len() as usize > limit {
            return Err(format!(
                "文件大小 ({:.2} MB) 超过直接加载限制 ({:.1} MB)，请改用「超大文件流式控制器」打开",
                meta.len() as f64 / (1024.0 * 1024.0),
                limit as f64 / (1024.0 * 1024.0)
            ));
        }
        let bytes = std::fs::read(&p).map_err(|e| e.to_string())?;
        let (enc_name, has_bom) = docrun_vault::large_file::detect_encoding_and_bom(&bytes);
        let enc = docrun_vault::large_file::resolve_encoding(enc_name);
        let slice = if has_bom && enc_name == "UTF-8" && bytes.starts_with(&[0xEF, 0xBB, 0xBF]) {
            &bytes[3..]
        } else {
            &bytes[..]
        };
        let (decoded, _, _) = enc.decode(slice);
        Ok(decoded.into_owned())
    })
    .await
    .map_err(|e| format!("read_local_text_file failed: {e}"))?
}

#[tauri::command]
pub async fn write_local_text_file(path: String, content: String) -> Result<(), String> {
    let p = PathBuf::from(path);
    tokio::task::spawn_blocking(move || {
        if let Some(parent) = p.parent() {
            if !parent.as_os_str().is_empty() {
                std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
            }
        }
        std::fs::write(&p, content.as_bytes()).map_err(|e| format!("保存本地文件失败: {e}"))
    })
    .await
    .map_err(|e| format!("write_local_text_file failed: {e}"))?
}

