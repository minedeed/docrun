use std::collections::HashMap;
use std::net::{IpAddr, Ipv4Addr, UdpSocket};
use std::path::{Component, Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use docrun_reader::{
    add_book_annotation, add_book_bookmark, add_highlight, delete_book_annotation,
    delete_book_bookmark, delete_book_from_shelf, delete_highlight, delete_saved_article,
    export_opml_feeds, fetch_webpage, get_book_chapter, import_book_base64_to_shelf,
    import_ebook_base64_to_reader, import_opml_feeds, list_book_annotations, list_books_on_shelf,
    list_rss_state, list_saved_articles, load_saved_article, mark_rss_read, read_book_pdf_bytes,
    refresh_all_rss_feeds, refresh_rss_feed, save_article_snapshot, search_book_text,
    set_rss_starred, subscribe_rss_feed, unsubscribe_rss_feed, update_book_annotation_note,
    update_book_progress_with_time, update_highlight_note, update_rss_feed,
};
use docrun_runner::{execute_snippet_with_stdin, RunOptions, RunnerRegistry};
use docrun_sandbox::{default_backend, RunEvent};
use docrun_vault::{
    clean_orphan_assets, create_folder, create_note, delete_folder, empty_trash,
    find_orphan_assets, get_note_backlinks, get_vault_graph, index_single_note, list_note_history,
    list_trash_items, list_vault_tags, move_to_trash, open_vault, purge_trash_item, read_note,
    read_note_revision, remove_note_from_index, rename_folder, rename_note, resolve_vault_path,
    resolve_wikilink, restore_trash_item, rewrite_wikilinks_on_rename, save_image_asset_base64,
    search_vault, write_note,
};
use serde::{Deserialize, Serialize};
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::mpsc;
use tokio_util::sync::CancellationToken;
use uuid::Uuid;

use crate::AppStatus;

pub const DEFAULT_COMPANION_PORT: u16 = 17395;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CompanionStatus {
    pub running: bool,
    pub port: u16,
    pub lan_url: Option<String>,
    pub local_url: Option<String>,
    pub token: Option<String>,
    /// One-click mobile/browser PWA link with auto-pairing token query (`http://<LAN>:<PORT>/?token=<TOKEN>`).
    pub web_url: Option<String>,
    /// Whether `frontend/dist` static PWA files were located for mobile browser access.
    pub web_available: bool,
}

impl Default for CompanionStatus {
    fn default() -> Self {
        Self {
            running: false,
            port: DEFAULT_COMPANION_PORT,
            lan_url: None,
            local_url: None,
            token: None,
            web_url: None,
            web_available: false,
        }
    }
}

pub struct CompanionHandle {
    pub status: CompanionStatus,
    pub shutdown: CancellationToken,
}

#[derive(Debug, Deserialize)]
struct RemoteRunRequest {
    run_id: String,
    language: String,
    code: String,
    #[serde(default)]
    options: RunOptions,
}

#[derive(Debug, Deserialize)]
struct RemoteStopRequest {
    run_id: String,
}

#[derive(Debug, Deserialize)]
struct RemoteStdinRequest {
    run_id: String,
    #[serde(default)]
    input: String,
    #[serde(default)]
    close: bool,
}

#[derive(Debug, Deserialize)]
struct RelPathReq {
    rel_path: String,
}

#[derive(Debug, Deserialize)]
struct WriteNoteReq {
    rel_path: String,
    content: String,
}

#[derive(Debug, Deserialize)]
struct CreateNoteReq {
    rel_path: String,
    content: Option<String>,
}

#[derive(Debug, Deserialize)]
struct RenameNoteReq {
    old_rel_path: String,
    new_rel_path: String,
}

#[derive(Debug, Deserialize)]
struct SearchVaultReq {
    query: String,
    limit: Option<usize>,
}

#[derive(Debug, Deserialize)]
struct ResolveWikiReq {
    target: String,
}

#[derive(Debug, Deserialize)]
struct ReaderFetchReq {
    url: String,
}

#[derive(Debug, Deserialize)]
struct ReaderImportEbookReq {
    file_name: String,
    bytes_base64: String,
    #[serde(default)]
    save_markdown_note: bool,
}

#[derive(Debug, Deserialize)]
struct RssSubscribeReq {
    url: String,
    #[serde(default)]
    category: Option<String>,
}

#[derive(Debug, Deserialize)]
struct RssFeedIdReq {
    #[serde(default)]
    feed_id: Option<String>,
}

#[derive(Debug, Deserialize)]
struct RssMarkReadReq {
    #[serde(default)]
    item_id: Option<String>,
    #[serde(default)]
    feed_id: Option<String>,
    read: bool,
}

#[derive(Debug, Deserialize)]
struct RssImportOpmlReq {
    opml_xml: String,
}

#[derive(Debug, Deserialize)]
struct EbookShelfImportReq {
    file_name: String,
    bytes_base64: String,
}

#[derive(Debug, Deserialize)]
struct EbookChapterReq {
    book_id: String,
    chapter_index: usize,
}

#[derive(Debug, Deserialize)]
struct EbookProgressReq {
    book_id: String,
    chapter_index: usize,
    progress: f64,
    #[serde(default)]
    add_reading_secs: Option<u64>,
}

#[derive(Debug, Deserialize)]
struct RssUpdateFeedReq {
    feed_id: String,
    #[serde(default)]
    title: Option<String>,
    #[serde(default)]
    category: Option<String>,
    #[serde(default)]
    update_category: bool,
}

#[derive(Debug, Deserialize)]
struct CleanOrphansReq {
    rel_paths: Vec<String>,
}

#[derive(Debug, Deserialize)]
struct EbookDeleteReq {
    book_id: String,
}

#[derive(Debug, Deserialize)]
struct SaveImageReq {
    bytes_base64: String,
    ext: String,
}

#[derive(Debug, Deserialize)]
struct TrashIdReq {
    trash_id: String,
}

#[derive(Debug, Deserialize)]
struct WebClipReq {
    url: String,
    title: String,
    #[serde(default)]
    html: String,
    #[serde(default)]
    markdown: String,
    #[serde(default)]
    byline: Option<String>,
    #[serde(default)]
    site_name: Option<String>,
    #[serde(default)]
    mode: String, // "reader" | "note"
    #[serde(default)]
    tags: Vec<String>,
}

#[derive(Debug, Deserialize)]
struct ReadRevisionReq {
    rel_path: String,
    rev_id: String,
}

#[derive(Debug, Deserialize)]
struct ReaderSaveArticleReq {
    url: String,
    title: String,
    #[serde(default)]
    byline: Option<String>,
    #[serde(default)]
    site_name: Option<String>,
    clean_html: String,
}

#[derive(Debug, Deserialize)]
struct ReaderArticleIdReq {
    article_id: String,
}

#[derive(Debug, Deserialize)]
struct ReaderAddHighlightReq {
    article_id: String,
    quote: String,
    #[serde(default)]
    prefix: String,
    #[serde(default)]
    suffix: String,
    #[serde(default)]
    color: String,
    #[serde(default)]
    note: Option<String>,
}

#[derive(Debug, Deserialize)]
struct ReaderDeleteHighlightReq {
    article_id: String,
    highlight_id: String,
}

#[derive(Debug, Deserialize)]
struct ReaderUpdateHighlightNoteReq {
    article_id: String,
    highlight_id: String,
    #[serde(default)]
    note: Option<String>,
}

#[derive(Debug, Deserialize)]
struct RssStarReq {
    item_id: String,
    starred: bool,
}

#[derive(Debug, Deserialize)]
struct EbookAddBookmarkReq {
    book_id: String,
    chapter_index: usize,
    chapter_title: String,
    progress: f64,
    #[serde(default)]
    excerpt: String,
}

#[derive(Debug, Deserialize)]
struct EbookDeleteBookmarkReq {
    book_id: String,
    bookmark_id: String,
}

#[derive(Debug, Deserialize)]
struct EbookAddAnnotationReq {
    book_id: String,
    chapter_index: usize,
    chapter_title: String,
    quote: String,
    #[serde(default)]
    note: String,
    #[serde(default)]
    color: String,
}

#[derive(Debug, Deserialize)]
struct EbookUpdateAnnotationNoteReq {
    book_id: String,
    annotation_id: String,
    note: String,
}

#[derive(Debug, Deserialize)]
struct EbookDeleteAnnotationReq {
    book_id: String,
    annotation_id: String,
}

#[derive(Debug, Deserialize)]
struct EbookSearchReq {
    book_id: String,
    query: String,
    #[serde(default)]
    max_hits: Option<usize>,
}

const AUTH_RATE_LIMIT_MAX_FAILURES: u32 = 10;
const AUTH_RATE_LIMIT_WINDOW: Duration = Duration::from_secs(60);

#[derive(Clone)]
struct ServerContext {
    token: String,
    runners_dir: PathBuf,
    web_dist_dir: Option<PathBuf>,
    vault_root: Arc<Mutex<Option<PathBuf>>>,
    active_runs: Arc<Mutex<HashMap<String, CancellationToken>>>,
    active_stdin: Arc<Mutex<HashMap<String, mpsc::Sender<String>>>>,
    auth_failures: Arc<Mutex<HashMap<IpAddr, (u32, Instant)>>>,
}

fn is_ip_rate_limited(ctx: &ServerContext, ip: IpAddr) -> bool {
    if let Ok(mut map) = ctx.auth_failures.lock() {
        if let Some((count, first_ts)) = map.get(&ip).copied() {
            if first_ts.elapsed() >= AUTH_RATE_LIMIT_WINDOW {
                map.remove(&ip);
                return false;
            }
            return count >= AUTH_RATE_LIMIT_MAX_FAILURES;
        }
    }
    false
}

fn record_auth_failure(ctx: &ServerContext, ip: IpAddr) {
    if let Ok(mut map) = ctx.auth_failures.lock() {
        let now = Instant::now();
        // Prevent unbounded map growth
        if map.len() > 256 {
            map.retain(|_, (_, ts)| ts.elapsed() < AUTH_RATE_LIMIT_WINDOW);
        }
        let entry = map.entry(ip).or_insert((0, now));
        if entry.1.elapsed() >= AUTH_RATE_LIMIT_WINDOW {
            *entry = (1, now);
        } else {
            entry.0 = entry.0.saturating_add(1);
        }
    }
}

fn clear_auth_failure(ctx: &ServerContext, ip: IpAddr) {
    if let Ok(mut map) = ctx.auth_failures.lock() {
        map.remove(&ip);
    }
}

/// Check whether an IPv4 address is a usable LAN address.
/// Explicitly blocks `198.x.x.x` (e.g. Clash/Mihomo/Surge TUN Fake-IP `198.18.0.0/15`),
/// loopback, link-local, unspecified, broadcast, and multicast addresses.
pub fn is_usable_lan_ipv4(ip: Ipv4Addr) -> bool {
    let oct = ip.octets();
    if oct[0] == 198 {
        return false;
    }
    if ip.is_loopback()
        || ip.is_link_local()
        || ip.is_unspecified()
        || ip.is_broadcast()
        || ip.is_multicast()
    {
        return false;
    }
    true
}

fn is_virtual_iface_name(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    lower.contains("clash")
        || lower.contains("mihomo")
        || lower.contains("sing")
        || lower.contains("meta")
        || lower.contains("tun")
        || lower.contains("tap")
        || lower.starts_with("wg")
        || lower.starts_with("docker")
        || lower.starts_with("br-")
        || lower.starts_with("veth")
        || lower.starts_with("virbr")
        || lower.starts_with("vmnet")
        || lower.starts_with("vboxnet")
        || lower.starts_with("tailscale")
        || lower.starts_with("zt")
}

fn score_lan_candidate(ip: Ipv4Addr, iface: Option<&str>) -> i32 {
    let oct = ip.octets();
    let mut score = if oct[0] == 192 && oct[1] == 168 {
        300
    } else if oct[0] == 10 {
        260
    } else if oct[0] == 172 && (16..=31).contains(&oct[1]) {
        220
    } else if oct[0] == 100 && (64..=127).contains(&oct[1]) {
        // CGNAT / Tailscale
        60
    } else {
        120
    };

    if let Some(name) = iface {
        let lower = name.to_ascii_lowercase();
        if is_virtual_iface_name(&lower) {
            score -= 250;
        } else if lower.starts_with("wl")
            || lower.starts_with("wlan")
            || lower.starts_with("en")
            || lower.starts_with("eth")
        {
            score += 50;
        }
    }
    score
}

#[cfg(any(target_os = "linux", test))]
fn parse_linux_ip_addr_output(stdout: &str) -> Vec<(String, Ipv4Addr)> {
    let mut out = Vec::new();
    for line in stdout.lines() {
        // Format: "2: wlp88s0    inet 192.168.0.101/24 brd ..."
        let tokens: Vec<&str> = line.split_whitespace().collect();
        if tokens.len() < 4 {
            continue;
        }
        let iface = tokens[1].trim_end_matches(':');
        if let Some(inet_pos) = tokens.iter().position(|t| *t == "inet") {
            if let Some(cidr) = tokens.get(inet_pos + 1) {
                let ip_str = cidr.split('/').next().unwrap_or(cidr);
                if let Ok(ip) = ip_str.parse::<Ipv4Addr>() {
                    if is_usable_lan_ipv4(ip) {
                        out.push((iface.to_string(), ip));
                    }
                }
            }
        }
    }
    out
}

/// Detect the machine's primary LAN IPv4 address without sending any packets,
/// strictly excluding `198.x.x.x` (proxy TUN/Fake-IP) and preferring real Wi-Fi/Ethernet LAN IPs.
pub fn detect_lan_ipv4() -> Option<String> {
    let mut candidates: Vec<(i32, Ipv4Addr)> = Vec::new();

    // Strategy 1: Enumerate OS global IPv4 interfaces (bypasses proxy default route!)
    #[cfg(target_os = "linux")]
    if let Ok(output) = std::process::Command::new("ip")
        .args(["-4", "-o", "addr", "show", "scope", "global", "up"])
        .output()
    {
        if output.status.success() {
            let text = String::from_utf8_lossy(&output.stdout);
            for (iface, ip) in parse_linux_ip_addr_output(&text) {
                if !is_virtual_iface_name(&iface) {
                    candidates.push((score_lan_candidate(ip, Some(&iface)), ip));
                }
            }
        }
    }

    #[cfg(target_os = "macos")]
    if let Ok(output) = std::process::Command::new("ifconfig").output() {
        if output.status.success() {
            let text = String::from_utf8_lossy(&output.stdout);
            let mut cur_iface = String::new();
            for line in text.lines() {
                if !line.starts_with('\t') && !line.starts_with(' ') {
                    cur_iface = line.split(':').next().unwrap_or("").to_string();
                } else if let Some(rest) = line.trim_start().strip_prefix("inet ") {
                    if let Some(ip_str) = rest.split_whitespace().next() {
                        if let Ok(ip) = ip_str.parse::<Ipv4Addr>() {
                            if is_usable_lan_ipv4(ip) && !is_virtual_iface_name(&cur_iface) {
                                candidates.push((score_lan_candidate(ip, Some(&cur_iface)), ip));
                            }
                        }
                    }
                }
            }
        }
    }

    // Strategy 2: UDP route probes against private LAN subnets & public DNS (never returns 198.*)
    for probe in [
        "192.168.1.1:80",
        "192.168.0.1:80",
        "10.0.0.1:80",
        "172.16.0.1:80",
        "8.8.8.8:80",
    ] {
        if let Ok(socket) = UdpSocket::bind("0.0.0.0:0") {
            if socket.connect(probe).is_ok() {
                if let Ok(addr) = socket.local_addr() {
                    if let IpAddr::V4(v4) = addr.ip() {
                        if is_usable_lan_ipv4(v4) {
                            candidates.push((score_lan_candidate(v4, None), v4));
                        }
                    }
                }
            }
        }
    }

    candidates
        .into_iter()
        .max_by_key(|(score, _)| *score)
        .map(|(_, ip)| ip.to_string())
}

/// Start the LAN Desktop Companion HTTP/NDJSON streaming + Mobile Web/PWA + Vault API server.
pub async fn start_companion_server(
    port: u16,
    runners_dir: PathBuf,
    web_dist_dir: Option<PathBuf>,
    vault_root: Arc<Mutex<Option<PathBuf>>>,
    active_runs: Arc<Mutex<HashMap<String, CancellationToken>>>,
    active_stdin: Arc<Mutex<HashMap<String, mpsc::Sender<String>>>>,
) -> Result<CompanionHandle, String> {
    let listener = TcpListener::bind(("0.0.0.0", port))
        .await
        .map_err(|e| format!("无法监听端口 {port}: {e}"))?;
    let actual_port = listener.local_addr().map(|a| a.port()).unwrap_or(port);

    let token = Uuid::new_v4().simple().to_string()[..16].to_string();
    let lan_ip = detect_lan_ipv4();
    let lan_url = lan_ip.map(|ip| format!("http://{ip}:{actual_port}"));
    let local_url = Some(format!("http://127.0.0.1:{actual_port}"));
    let web_available = web_dist_dir
        .as_ref()
        .map(|d| d.join("index.html").is_file())
        .unwrap_or(false);
    let web_url = lan_url
        .as_deref()
        .or(local_url.as_deref())
        .map(|base| format!("{base}/?token={token}"));

    let shutdown = CancellationToken::new();
    let server_shutdown = shutdown.clone();
    let ctx = ServerContext {
        token: token.clone(),
        runners_dir,
        web_dist_dir,
        vault_root,
        active_runs,
        active_stdin,
        auth_failures: Arc::new(Mutex::new(HashMap::new())),
    };

    tokio::spawn(async move {
        loop {
            tokio::select! {
                _ = server_shutdown.cancelled() => {
                    break;
                }
                accept_res = listener.accept() => {
                    if let Ok((stream, peer)) = accept_res {
                        let req_ctx = ctx.clone();
                        tokio::spawn(async move {
                            let _ = handle_connection(stream, peer.ip(), req_ctx).await;
                        });
                    }
                }
            }
        }
    });

    Ok(CompanionHandle {
        status: CompanionStatus {
            running: true,
            port: actual_port,
            lan_url,
            local_url,
            token: Some(token),
            web_url,
            web_available,
        },
        shutdown,
    })
}

async fn handle_connection(
    stream: TcpStream,
    peer_ip: IpAddr,
    ctx: ServerContext,
) -> Result<(), std::io::Error> {
    let mut reader = BufReader::new(stream);
    let mut request_line = String::new();
    if reader.read_line(&mut request_line).await? == 0 {
        return Ok(());
    }
    let parts: Vec<&str> = request_line.split_whitespace().collect();
    if parts.len() < 2 {
        return Ok(());
    }
    let method = parts[0].to_uppercase();
    let path = parts[1].split('?').next().unwrap_or(parts[1]).to_string();

    let mut headers: HashMap<String, String> = HashMap::new();
    loop {
        let mut line = String::new();
        let n = reader.read_line(&mut line).await?;
        if n == 0 || line == "\r\n" || line == "\n" {
            break;
        }
        if let Some((k, v)) = line.split_once(':') {
            headers.insert(k.trim().to_lowercase(), v.trim().to_string());
        }
    }

    let content_len: usize = headers
        .get("content-length")
        .and_then(|v| v.parse().ok())
        .unwrap_or(0)
        .min(48 * 1024 * 1024);

    let mut body_bytes = vec![0u8; content_len];
    if content_len > 0 {
        reader.read_exact(&mut body_bytes).await?;
    }

    let mut stream = reader.into_inner();

    // CORS preflight
    if method == "OPTIONS" {
        write_json_response(&mut stream, 204, "No Content", "").await?;
        return Ok(());
    }

    // Serve Mobile Web / PWA static assets on non-`/api/` and non-`/mcp` GET routes (no token header required)
    if method == "GET" && !path.starts_with("/api/") && path != "/mcp" {
        serve_static_web(&mut stream, &ctx, &path).await?;
        return Ok(());
    }

    // Rate-limit brute-force token attempts per client IP
    if is_ip_rate_limited(&ctx, peer_ip) {
        write_error_json(
            &mut stream,
            429,
            "Too Many Requests: 认证失败次数过多，请 60 秒后重试",
        )
        .await?;
        return Ok(());
    }

    // Require pairing token on all `/api/*` and `/mcp` routes (accepts `X-DocRun-Token` or `Authorization: Bearer <token>`)
    let bearer_token = headers
        .get("authorization")
        .and_then(|v| v.strip_prefix("Bearer ").or_else(|| v.strip_prefix("bearer ")))
        .map(str::trim)
        .unwrap_or("");
    let provided_token = headers
        .get("x-docrun-token")
        .map(|s| s.as_str())
        .filter(|s| !s.is_empty())
        .unwrap_or(bearer_token);
    if provided_token != ctx.token {
        record_auth_failure(&ctx, peer_ip);
        let body = serde_json::json!({ "error": "Unauthorized: invalid or missing X-DocRun-Token / Bearer token" })
            .to_string();
        write_json_response(&mut stream, 401, "Unauthorized", &body).await?;
        return Ok(());
    }
    clear_auth_failure(&ctx, peer_ip);

    match (method.as_str(), path.as_str()) {
        ("POST", "/mcp") => {
            let root = current_vault_root(&ctx);
            let runners_dir = ctx.runners_dir.clone();
            match crate::mcp::handle_mcp_request(&body_bytes, root, runners_dir).await {
                Some(resp_json) => {
                    write_json_response(&mut stream, 200, "OK", &resp_json).await?;
                }
                None => {
                    write_json_response(&mut stream, 202, "Accepted", "").await?;
                }
            }
        }
        ("GET", "/api/ping") => {
            let status = AppStatus {
                app: "DocRun Companion",
                version: env!("CARGO_PKG_VERSION"),
                homepage: "https://docrun.ink",
                sandbox: docrun_sandbox::probe_capability(),
            };
            let body = serde_json::to_string(&status).unwrap_or_else(|_| "{}".into());
            write_json_response(&mut stream, 200, "OK", &body).await?;
        }
        ("GET", "/api/runners") => match load_registry(&ctx) {
            Ok(reg) => {
                let body =
                    serde_json::to_string(&reg.list_with_status()).unwrap_or_else(|_| "[]".into());
                write_json_response(&mut stream, 200, "OK", &body).await?;
            }
            Err(err) => {
                write_error_json(&mut stream, 500, &err).await?;
            }
        },
        ("POST", "/api/stop") => {
            let req: RemoteStopRequest = match serde_json::from_slice(&body_bytes) {
                Ok(r) => r,
                Err(e) => {
                    write_error_json(&mut stream, 400, &e.to_string()).await?;
                    return Ok(());
                }
            };
            let stopped = if let Ok(runs) = ctx.active_runs.lock() {
                if let Some(tok) = runs.get(&req.run_id) {
                    tok.cancel();
                    true
                } else {
                    false
                }
            } else {
                false
            };
            let body = serde_json::json!({ "stopped": stopped }).to_string();
            write_json_response(&mut stream, 200, "OK", &body).await?;
        }
        ("POST", "/api/run") => {
            let req: RemoteRunRequest = match serde_json::from_slice(&body_bytes) {
                Ok(r) => r,
                Err(e) => {
                    write_error_json(&mut stream, 400, &e.to_string()).await?;
                    return Ok(());
                }
            };
            handle_remote_run(&mut stream, &ctx, req).await?;
        }
        ("POST", "/api/run/stdin") => {
            let req: RemoteStdinRequest = match serde_json::from_slice(&body_bytes) {
                Ok(r) => r,
                Err(e) => {
                    write_error_json(&mut stream, 400, &e.to_string()).await?;
                    return Ok(());
                }
            };
            if req.close {
                let closed = ctx
                    .active_stdin
                    .lock()
                    .ok()
                    .and_then(|mut map| map.remove(&req.run_id))
                    .is_some();
                let body = serde_json::json!({ "closed": closed }).to_string();
                write_json_response(&mut stream, 200, "OK", &body).await?;
            } else {
                let tx_opt = ctx
                    .active_stdin
                    .lock()
                    .ok()
                    .and_then(|map| map.get(&req.run_id).cloned());
                let sent = if let Some(tx) = tx_opt {
                    tx.send(req.input).await.is_ok()
                } else {
                    false
                };
                let body = serde_json::json!({ "sent": sent }).to_string();
                write_json_response(&mut stream, 200, "OK", &body).await?;
            }
        }
        // --- Mobile Web / PWA Vault & Reader REST API ---
        ("GET", "/api/vault/open") => {
            let Some(root) = current_vault_root(&ctx) else {
                write_error_json(&mut stream, 404, "桌面端尚未打开笔记库").await?;
                return Ok(());
            };
            match tokio::task::spawn_blocking(move || open_vault(&root)).await {
                Ok(Ok(snap)) => {
                    let body = serde_json::to_string(&snap).unwrap_or_else(|_| "{}".into());
                    write_json_response(&mut stream, 200, "OK", &body).await?;
                }
                Ok(Err(e)) => write_error_json(&mut stream, 500, &e.to_string()).await?,
                Err(e) => write_error_json(&mut stream, 500, &e.to_string()).await?,
            }
        }
        ("POST", "/api/vault/read") => {
            let req: RelPathReq = match serde_json::from_slice(&body_bytes) {
                Ok(r) => r,
                Err(e) => {
                    write_error_json(&mut stream, 400, &e.to_string()).await?;
                    return Ok(());
                }
            };
            let Some(root) = current_vault_root(&ctx) else {
                write_error_json(&mut stream, 404, "桌面端尚未打开笔记库").await?;
                return Ok(());
            };
            match tokio::task::spawn_blocking(move || read_note(&root, &req.rel_path)).await {
                Ok(Ok(content)) => {
                    let body = serde_json::json!({ "content": content }).to_string();
                    write_json_response(&mut stream, 200, "OK", &body).await?;
                }
                Ok(Err(e)) => write_error_json(&mut stream, 404, &e.to_string()).await?,
                Err(e) => write_error_json(&mut stream, 500, &e.to_string()).await?,
            }
        }
        ("POST", "/api/vault/write") => {
            let req: WriteNoteReq = match serde_json::from_slice(&body_bytes) {
                Ok(r) => r,
                Err(e) => {
                    write_error_json(&mut stream, 400, &e.to_string()).await?;
                    return Ok(());
                }
            };
            let Some(root) = current_vault_root(&ctx) else {
                write_error_json(&mut stream, 404, "桌面端尚未打开笔记库").await?;
                return Ok(());
            };
            match tokio::task::spawn_blocking(move || {
                write_note(&root, &req.rel_path, &req.content)?;
                let _ = index_single_note(&root, &req.rel_path, &req.content);
                Ok::<(), docrun_vault::VaultError>(())
            })
            .await
            {
                Ok(Ok(())) => write_json_response(&mut stream, 200, "OK", r#"{"ok":true}"#).await?,
                Ok(Err(e)) => write_error_json(&mut stream, 500, &e.to_string()).await?,
                Err(e) => write_error_json(&mut stream, 500, &e.to_string()).await?,
            }
        }
        ("POST", "/api/vault/create") => {
            let req: CreateNoteReq = match serde_json::from_slice(&body_bytes) {
                Ok(r) => r,
                Err(e) => {
                    write_error_json(&mut stream, 400, &e.to_string()).await?;
                    return Ok(());
                }
            };
            let Some(root) = current_vault_root(&ctx) else {
                write_error_json(&mut stream, 404, "桌面端尚未打开笔记库").await?;
                return Ok(());
            };
            match tokio::task::spawn_blocking(move || {
                let entry = create_note(
                    &root,
                    &req.rel_path,
                    req.content.as_deref().unwrap_or(""),
                )?;
                if let Ok(content) = read_note(&root, &entry.rel_path) {
                    let _ = index_single_note(&root, &entry.rel_path, &content);
                }
                Ok::<_, docrun_vault::VaultError>(entry)
            })
            .await
            {
                Ok(Ok(entry)) => {
                    let body = serde_json::to_string(&entry).unwrap_or_else(|_| "{}".into());
                    write_json_response(&mut stream, 200, "OK", &body).await?;
                }
                Ok(Err(e)) => write_error_json(&mut stream, 400, &e.to_string()).await?,
                Err(e) => write_error_json(&mut stream, 500, &e.to_string()).await?,
            }
        }
        ("POST", "/api/vault/rename") => {
            let req: RenameNoteReq = match serde_json::from_slice(&body_bytes) {
                Ok(r) => r,
                Err(e) => {
                    write_error_json(&mut stream, 400, &e.to_string()).await?;
                    return Ok(());
                }
            };
            let Some(root) = current_vault_root(&ctx) else {
                write_error_json(&mut stream, 404, "桌面端尚未打开笔记库").await?;
                return Ok(());
            };
            match tokio::task::spawn_blocking(move || {
                let next = rename_note(&root, &req.old_rel_path, &req.new_rel_path)?;
                let _ = remove_note_from_index(&root, &req.old_rel_path);
                if let Ok(content) = read_note(&root, &next) {
                    let _ = index_single_note(&root, &next, &content);
                }
                let _ = rewrite_wikilinks_on_rename(&root, &req.old_rel_path, &next);
                Ok::<_, docrun_vault::VaultError>(next)
            })
            .await
            {
                Ok(Ok(rel_path)) => {
                    let body = serde_json::json!({ "rel_path": rel_path }).to_string();
                    write_json_response(&mut stream, 200, "OK", &body).await?;
                }
                Ok(Err(e)) => write_error_json(&mut stream, 400, &e.to_string()).await?,
                Err(e) => write_error_json(&mut stream, 500, &e.to_string()).await?,
            }
        }
        ("POST", "/api/vault/delete") => {
            let req: RelPathReq = match serde_json::from_slice(&body_bytes) {
                Ok(r) => r,
                Err(e) => {
                    write_error_json(&mut stream, 400, &e.to_string()).await?;
                    return Ok(());
                }
            };
            let Some(root) = current_vault_root(&ctx) else {
                write_error_json(&mut stream, 404, "桌面端尚未打开笔记库").await?;
                return Ok(());
            };
            match tokio::task::spawn_blocking(move || {
                move_to_trash(&root, &req.rel_path)?;
                let _ = remove_note_from_index(&root, &req.rel_path);
                Ok::<(), docrun_vault::VaultError>(())
            })
            .await
            {
                Ok(Ok(())) => write_json_response(&mut stream, 200, "OK", r#"{"ok":true}"#).await?,
                Ok(Err(e)) => write_error_json(&mut stream, 400, &e.to_string()).await?,
                Err(e) => write_error_json(&mut stream, 500, &e.to_string()).await?,
            }
        }
        ("POST", "/api/vault/folder") => {
            let req: RelPathReq = match serde_json::from_slice(&body_bytes) {
                Ok(r) => r,
                Err(e) => {
                    write_error_json(&mut stream, 400, &e.to_string()).await?;
                    return Ok(());
                }
            };
            let Some(root) = current_vault_root(&ctx) else {
                write_error_json(&mut stream, 404, "桌面端尚未打开笔记库").await?;
                return Ok(());
            };
            match tokio::task::spawn_blocking(move || create_folder(&root, &req.rel_path)).await {
                Ok(Ok(rel_path)) => {
                    let body = serde_json::json!({ "rel_path": rel_path }).to_string();
                    write_json_response(&mut stream, 200, "OK", &body).await?;
                }
                Ok(Err(e)) => write_error_json(&mut stream, 400, &e.to_string()).await?,
                Err(e) => write_error_json(&mut stream, 500, &e.to_string()).await?,
            }
        }
        ("POST", "/api/vault/search") => {
            let req: SearchVaultReq = match serde_json::from_slice(&body_bytes) {
                Ok(r) => r,
                Err(e) => {
                    write_error_json(&mut stream, 400, &e.to_string()).await?;
                    return Ok(());
                }
            };
            let Some(root) = current_vault_root(&ctx) else {
                write_json_response(&mut stream, 200, "OK", "[]").await?;
                return Ok(());
            };
            match tokio::task::spawn_blocking(move || {
                search_vault(&root, &req.query, req.limit.unwrap_or(30))
            })
            .await
            {
                Ok(Ok(hits)) => {
                    let body = serde_json::to_string(&hits).unwrap_or_else(|_| "[]".into());
                    write_json_response(&mut stream, 200, "OK", &body).await?;
                }
                Ok(Err(e)) => write_error_json(&mut stream, 500, &e.to_string()).await?,
                Err(e) => write_error_json(&mut stream, 500, &e.to_string()).await?,
            }
        }
        ("GET", "/api/vault/tags") => {
            let Some(root) = current_vault_root(&ctx) else {
                write_json_response(&mut stream, 200, "OK", "[]").await?;
                return Ok(());
            };
            match tokio::task::spawn_blocking(move || list_vault_tags(&root)).await {
                Ok(Ok(tags)) => {
                    let body = serde_json::to_string(&tags).unwrap_or_else(|_| "[]".into());
                    write_json_response(&mut stream, 200, "OK", &body).await?;
                }
                Ok(Err(e)) => write_error_json(&mut stream, 500, &e.to_string()).await?,
                Err(e) => write_error_json(&mut stream, 500, &e.to_string()).await?,
            }
        }
        ("POST", "/api/vault/backlinks") => {
            let req: RelPathReq = match serde_json::from_slice(&body_bytes) {
                Ok(r) => r,
                Err(e) => {
                    write_error_json(&mut stream, 400, &e.to_string()).await?;
                    return Ok(());
                }
            };
            let Some(root) = current_vault_root(&ctx) else {
                write_json_response(&mut stream, 200, "OK", "[]").await?;
                return Ok(());
            };
            match tokio::task::spawn_blocking(move || get_note_backlinks(&root, &req.rel_path))
                .await
            {
                Ok(Ok(links)) => {
                    let body = serde_json::to_string(&links).unwrap_or_else(|_| "[]".into());
                    write_json_response(&mut stream, 200, "OK", &body).await?;
                }
                Ok(Err(e)) => write_error_json(&mut stream, 500, &e.to_string()).await?,
                Err(e) => write_error_json(&mut stream, 500, &e.to_string()).await?,
            }
        }
        ("POST", "/api/vault/resolve") => {
            let req: ResolveWikiReq = match serde_json::from_slice(&body_bytes) {
                Ok(r) => r,
                Err(e) => {
                    write_error_json(&mut stream, 400, &e.to_string()).await?;
                    return Ok(());
                }
            };
            let Some(root) = current_vault_root(&ctx) else {
                write_json_response(&mut stream, 200, "OK", r#"{"rel_path":null}"#).await?;
                return Ok(());
            };
            match tokio::task::spawn_blocking(move || resolve_wikilink(&root, &req.target)).await {
                Ok(Ok(found)) => {
                    let body = serde_json::json!({ "rel_path": found }).to_string();
                    write_json_response(&mut stream, 200, "OK", &body).await?;
                }
                Ok(Err(e)) => write_error_json(&mut stream, 500, &e.to_string()).await?,
                Err(e) => write_error_json(&mut stream, 500, &e.to_string()).await?,
            }
        }
        ("GET", "/api/vault/graph") => {
            let Some(root) = current_vault_root(&ctx) else {
                write_json_response(&mut stream, 200, "OK", r#"{"nodes":[],"edges":[]}"#).await?;
                return Ok(());
            };
            match tokio::task::spawn_blocking(move || get_vault_graph(&root)).await {
                Ok(Ok(graph)) => {
                    let body = serde_json::to_string(&graph).unwrap_or_else(|_| "{}".into());
                    write_json_response(&mut stream, 200, "OK", &body).await?;
                }
                Ok(Err(e)) => write_error_json(&mut stream, 500, &e.to_string()).await?,
                Err(e) => write_error_json(&mut stream, 500, &e.to_string()).await?,
            }
        }
        ("POST", "/api/reader/fetch") => {
            let req: ReaderFetchReq = match serde_json::from_slice(&body_bytes) {
                Ok(r) => r,
                Err(e) => {
                    write_error_json(&mut stream, 400, &e.to_string()).await?;
                    return Ok(());
                }
            };
            match fetch_webpage(&req.url).await {
                Ok(page) => {
                    let body = serde_json::to_string(&page).unwrap_or_else(|_| "{}".into());
                    write_json_response(&mut stream, 200, "OK", &body).await?;
                }
                Err(e) => write_error_json(&mut stream, 502, &e.to_string()).await?,
            }
        }
        ("POST", "/api/reader/import-ebook") => {
            let req: ReaderImportEbookReq = match serde_json::from_slice(&body_bytes) {
                Ok(r) => r,
                Err(e) => {
                    write_error_json(&mut stream, 400, &e.to_string()).await?;
                    return Ok(());
                }
            };
            let Some(root) = current_vault_root(&ctx) else {
                write_error_json(&mut stream, 404, "桌面端尚未打开笔记库").await?;
                return Ok(());
            };
            match tokio::task::spawn_blocking(move || {
                let imported =
                    import_ebook_base64_to_reader(&root, &req.bytes_base64, &req.file_name)
                        .map_err(|e| e.to_string())?;
                crate::finalize_ebook_import(&root, imported, req.save_markdown_note)
            })
            .await
            {
                Ok(Ok(res)) => {
                    let body = serde_json::to_string(&res).unwrap_or_else(|_| "{}".into());
                    write_json_response(&mut stream, 200, "OK", &body).await?;
                }
                Ok(Err(e)) => write_error_json(&mut stream, 400, &e).await?,
                Err(e) => write_error_json(&mut stream, 500, &e.to_string()).await?,
            }
        }
        ("GET", "/api/rss/state") => {
            let Some(root) = current_vault_root(&ctx) else {
                write_json_response(&mut stream, 200, "OK", r#"{"feeds":[],"items":[]}"#).await?;
                return Ok(());
            };
            match tokio::task::spawn_blocking(move || list_rss_state(&root)).await {
                Ok(Ok(st)) => {
                    let body = serde_json::to_string(&st).unwrap_or_else(|_| "{}".into());
                    write_json_response(&mut stream, 200, "OK", &body).await?;
                }
                Ok(Err(e)) => write_error_json(&mut stream, 500, &e.to_string()).await?,
                Err(e) => write_error_json(&mut stream, 500, &e.to_string()).await?,
            }
        }
        ("POST", "/api/rss/subscribe") => {
            let req: RssSubscribeReq = match serde_json::from_slice(&body_bytes) {
                Ok(r) => r,
                Err(e) => {
                    write_error_json(&mut stream, 400, &e.to_string()).await?;
                    return Ok(());
                }
            };
            let Some(root) = current_vault_root(&ctx) else {
                write_error_json(&mut stream, 404, "桌面端尚未打开笔记库").await?;
                return Ok(());
            };
            match subscribe_rss_feed(&root, &req.url, req.category).await {
                Ok(st) => {
                    let body = serde_json::to_string(&st).unwrap_or_else(|_| "{}".into());
                    write_json_response(&mut stream, 200, "OK", &body).await?;
                }
                Err(e) => write_error_json(&mut stream, 400, &e.to_string()).await?,
            }
        }
        ("POST", "/api/rss/refresh") => {
            let req: RssFeedIdReq = serde_json::from_slice(&body_bytes).unwrap_or(RssFeedIdReq {
                feed_id: None,
            });
            let Some(root) = current_vault_root(&ctx) else {
                write_error_json(&mut stream, 404, "桌面端尚未打开笔记库").await?;
                return Ok(());
            };
            let res = if let Some(fid) = req.feed_id {
                refresh_rss_feed(&root, &fid).await
            } else {
                refresh_all_rss_feeds(&root).await
            };
            match res {
                Ok(st) => {
                    let body = serde_json::to_string(&st).unwrap_or_else(|_| "{}".into());
                    write_json_response(&mut stream, 200, "OK", &body).await?;
                }
                Err(e) => write_error_json(&mut stream, 500, &e.to_string()).await?,
            }
        }
        ("POST", "/api/rss/unsubscribe") => {
            let req: RssFeedIdReq = match serde_json::from_slice(&body_bytes) {
                Ok(r) => r,
                Err(e) => {
                    write_error_json(&mut stream, 400, &e.to_string()).await?;
                    return Ok(());
                }
            };
            let Some(root) = current_vault_root(&ctx) else {
                write_error_json(&mut stream, 404, "桌面端尚未打开笔记库").await?;
                return Ok(());
            };
            let fid = req.feed_id.unwrap_or_default();
            match tokio::task::spawn_blocking(move || unsubscribe_rss_feed(&root, &fid)).await {
                Ok(Ok(st)) => {
                    let body = serde_json::to_string(&st).unwrap_or_else(|_| "{}".into());
                    write_json_response(&mut stream, 200, "OK", &body).await?;
                }
                Ok(Err(e)) => write_error_json(&mut stream, 500, &e.to_string()).await?,
                Err(e) => write_error_json(&mut stream, 500, &e.to_string()).await?,
            }
        }
        ("POST", "/api/rss/mark-read") => {
            let req: RssMarkReadReq = match serde_json::from_slice(&body_bytes) {
                Ok(r) => r,
                Err(e) => {
                    write_error_json(&mut stream, 400, &e.to_string()).await?;
                    return Ok(());
                }
            };
            let Some(root) = current_vault_root(&ctx) else {
                write_error_json(&mut stream, 404, "桌面端尚未打开笔记库").await?;
                return Ok(());
            };
            match tokio::task::spawn_blocking(move || {
                mark_rss_read(&root, req.item_id.as_deref(), req.feed_id.as_deref(), req.read)
            })
            .await
            {
                Ok(Ok(st)) => {
                    let body = serde_json::to_string(&st).unwrap_or_else(|_| "{}".into());
                    write_json_response(&mut stream, 200, "OK", &body).await?;
                }
                Ok(Err(e)) => write_error_json(&mut stream, 500, &e.to_string()).await?,
                Err(e) => write_error_json(&mut stream, 500, &e.to_string()).await?,
            }
        }
        ("POST", "/api/rss/import-opml") => {
            let req: RssImportOpmlReq = match serde_json::from_slice(&body_bytes) {
                Ok(r) => r,
                Err(e) => {
                    write_error_json(&mut stream, 400, &e.to_string()).await?;
                    return Ok(());
                }
            };
            let Some(root) = current_vault_root(&ctx) else {
                write_error_json(&mut stream, 404, "桌面端尚未打开笔记库").await?;
                return Ok(());
            };
            match import_opml_feeds(&root, &req.opml_xml).await {
                Ok(st) => {
                    let body = serde_json::to_string(&st).unwrap_or_else(|_| "{}".into());
                    write_json_response(&mut stream, 200, "OK", &body).await?;
                }
                Err(e) => write_error_json(&mut stream, 400, &e.to_string()).await?,
            }
        }
        ("GET", "/api/rss/export-opml") => {
            let Some(root) = current_vault_root(&ctx) else {
                write_error_json(&mut stream, 404, "桌面端尚未打开笔记库").await?;
                return Ok(());
            };
            match tokio::task::spawn_blocking(move || export_opml_feeds(&root)).await {
                Ok(Ok(opml)) => {
                    write_bytes_response(
                        &mut stream,
                        200,
                        "OK",
                        "application/xml; charset=utf-8",
                        opml.as_bytes(),
                    )
                    .await?;
                }
                Ok(Err(e)) => write_error_json(&mut stream, 500, &e.to_string()).await?,
                Err(e) => write_error_json(&mut stream, 500, &e.to_string()).await?,
            }
        }
        ("GET", "/api/ebook/list") => {
            let Some(root) = current_vault_root(&ctx) else {
                write_json_response(&mut stream, 200, "OK", "[]").await?;
                return Ok(());
            };
            match tokio::task::spawn_blocking(move || list_books_on_shelf(&root)).await {
                Ok(Ok(books)) => {
                    let body = serde_json::to_string(&books).unwrap_or_else(|_| "[]".into());
                    write_json_response(&mut stream, 200, "OK", &body).await?;
                }
                Ok(Err(e)) => write_error_json(&mut stream, 500, &e.to_string()).await?,
                Err(e) => write_error_json(&mut stream, 500, &e.to_string()).await?,
            }
        }
        ("POST", "/api/ebook/import") => {
            let req: EbookShelfImportReq = match serde_json::from_slice(&body_bytes) {
                Ok(r) => r,
                Err(e) => {
                    write_error_json(&mut stream, 400, &e.to_string()).await?;
                    return Ok(());
                }
            };
            let Some(root) = current_vault_root(&ctx) else {
                write_error_json(&mut stream, 404, "桌面端尚未打开笔记库").await?;
                return Ok(());
            };
            match tokio::task::spawn_blocking(move || {
                import_book_base64_to_shelf(&root, &req.bytes_base64, &req.file_name)
            })
            .await
            {
                Ok(Ok(meta)) => {
                    let body = serde_json::to_string(&meta).unwrap_or_else(|_| "{}".into());
                    write_json_response(&mut stream, 200, "OK", &body).await?;
                }
                Ok(Err(e)) => write_error_json(&mut stream, 400, &e.to_string()).await?,
                Err(e) => write_error_json(&mut stream, 500, &e.to_string()).await?,
            }
        }
        ("POST", "/api/ebook/chapter") => {
            let req: EbookChapterReq = match serde_json::from_slice(&body_bytes) {
                Ok(r) => r,
                Err(e) => {
                    write_error_json(&mut stream, 400, &e.to_string()).await?;
                    return Ok(());
                }
            };
            let Some(root) = current_vault_root(&ctx) else {
                write_error_json(&mut stream, 404, "桌面端尚未打开笔记库").await?;
                return Ok(());
            };
            match tokio::task::spawn_blocking(move || {
                get_book_chapter(&root, &req.book_id, req.chapter_index)
            })
            .await
            {
                Ok(Ok(chap)) => {
                    let body = serde_json::to_string(&chap).unwrap_or_else(|_| "{}".into());
                    write_json_response(&mut stream, 200, "OK", &body).await?;
                }
                Ok(Err(e)) => write_error_json(&mut stream, 400, &e.to_string()).await?,
                Err(e) => write_error_json(&mut stream, 500, &e.to_string()).await?,
            }
        }
        ("POST", "/api/ebook/progress") => {
            let req: EbookProgressReq = match serde_json::from_slice(&body_bytes) {
                Ok(r) => r,
                Err(e) => {
                    write_error_json(&mut stream, 400, &e.to_string()).await?;
                    return Ok(());
                }
            };
            let Some(root) = current_vault_root(&ctx) else {
                write_error_json(&mut stream, 404, "桌面端尚未打开笔记库").await?;
                return Ok(());
            };
            match tokio::task::spawn_blocking(move || {
                update_book_progress_with_time(
                    &root,
                    &req.book_id,
                    req.chapter_index,
                    req.progress,
                    req.add_reading_secs.unwrap_or(0),
                )
            })
            .await
            {
                Ok(Ok(meta)) => {
                    let body = serde_json::to_string(&meta).unwrap_or_else(|_| "{}".into());
                    write_json_response(&mut stream, 200, "OK", &body).await?;
                }
                Ok(Err(e)) => write_error_json(&mut stream, 400, &e.to_string()).await?,
                Err(e) => write_error_json(&mut stream, 500, &e.to_string()).await?,
            }
        }
        ("POST", "/api/ebook/pdf") => {
            let req: EbookDeleteReq = match serde_json::from_slice(&body_bytes) {
                Ok(r) => r,
                Err(e) => {
                    write_error_json(&mut stream, 400, &e.to_string()).await?;
                    return Ok(());
                }
            };
            let Some(root) = current_vault_root(&ctx) else {
                write_error_json(&mut stream, 404, "桌面端尚未打开笔记库").await?;
                return Ok(());
            };
            match tokio::task::spawn_blocking(move || read_book_pdf_bytes(&root, &req.book_id))
                .await
            {
                Ok(Ok(bytes)) => {
                    write_bytes_response(&mut stream, 200, "OK", "application/pdf", &bytes)
                        .await?;
                }
                Ok(Err(e)) => write_error_json(&mut stream, 404, &e.to_string()).await?,
                Err(e) => write_error_json(&mut stream, 500, &e.to_string()).await?,
            }
        }
        ("POST", "/api/rss/update-feed") => {
            let req: RssUpdateFeedReq = match serde_json::from_slice(&body_bytes) {
                Ok(r) => r,
                Err(e) => {
                    write_error_json(&mut stream, 400, &e.to_string()).await?;
                    return Ok(());
                }
            };
            let Some(root) = current_vault_root(&ctx) else {
                write_error_json(&mut stream, 404, "桌面端尚未打开笔记库").await?;
                return Ok(());
            };
            match tokio::task::spawn_blocking(move || {
                let cat_arg = if req.update_category {
                    Some(req.category.as_deref())
                } else {
                    None
                };
                update_rss_feed(&root, &req.feed_id, req.title.as_deref(), cat_arg)
            })
            .await
            {
                Ok(Ok(st)) => {
                    let body = serde_json::to_string(&st).unwrap_or_else(|_| "{}".into());
                    write_json_response(&mut stream, 200, "OK", &body).await?;
                }
                Ok(Err(e)) => write_error_json(&mut stream, 400, &e.to_string()).await?,
                Err(e) => write_error_json(&mut stream, 500, &e.to_string()).await?,
            }
        }
        ("GET", "/api/vault/orphan-assets") => {
            let Some(root) = current_vault_root(&ctx) else {
                write_json_response(&mut stream, 200, "OK", "[]").await?;
                return Ok(());
            };
            match tokio::task::spawn_blocking(move || find_orphan_assets(&root)).await {
                Ok(Ok(items)) => {
                    let body = serde_json::to_string(&items).unwrap_or_else(|_| "[]".into());
                    write_json_response(&mut stream, 200, "OK", &body).await?;
                }
                Ok(Err(e)) => write_error_json(&mut stream, 500, &e).await?,
                Err(e) => write_error_json(&mut stream, 500, &e.to_string()).await?,
            }
        }
        ("POST", "/api/vault/orphan-assets/clean") => {
            let req: CleanOrphansReq = match serde_json::from_slice(&body_bytes) {
                Ok(r) => r,
                Err(e) => {
                    write_error_json(&mut stream, 400, &e.to_string()).await?;
                    return Ok(());
                }
            };
            let Some(root) = current_vault_root(&ctx) else {
                write_error_json(&mut stream, 404, "桌面端尚未打开笔记库").await?;
                return Ok(());
            };
            match tokio::task::spawn_blocking(move || clean_orphan_assets(&root, &req.rel_paths))
                .await
            {
                Ok(Ok(res)) => {
                    let body = serde_json::to_string(&res).unwrap_or_else(|_| "{}".into());
                    write_json_response(&mut stream, 200, "OK", &body).await?;
                }
                Ok(Err(e)) => write_error_json(&mut stream, 400, &e).await?,
                Err(e) => write_error_json(&mut stream, 500, &e.to_string()).await?,
            }
        }
        ("POST", "/api/ebook/delete") => {
            let req: EbookDeleteReq = match serde_json::from_slice(&body_bytes) {
                Ok(r) => r,
                Err(e) => {
                    write_error_json(&mut stream, 400, &e.to_string()).await?;
                    return Ok(());
                }
            };
            let Some(root) = current_vault_root(&ctx) else {
                write_error_json(&mut stream, 404, "桌面端尚未打开笔记库").await?;
                return Ok(());
            };
            match tokio::task::spawn_blocking(move || delete_book_from_shelf(&root, &req.book_id))
                .await
            {
                Ok(Ok(())) => {
                    write_json_response(&mut stream, 200, "OK", r#"{"ok":true}"#).await?;
                }
                Ok(Err(e)) => write_error_json(&mut stream, 400, &e.to_string()).await?,
                Err(e) => write_error_json(&mut stream, 500, &e.to_string()).await?,
            }
        }
        ("POST", "/api/vault/folder-rename") => {
            let req: RenameNoteReq = match serde_json::from_slice(&body_bytes) {
                Ok(r) => r,
                Err(e) => {
                    write_error_json(&mut stream, 400, &e.to_string()).await?;
                    return Ok(());
                }
            };
            let Some(root) = current_vault_root(&ctx) else {
                write_error_json(&mut stream, 404, "桌面端尚未打开笔记库").await?;
                return Ok(());
            };
            match tokio::task::spawn_blocking(move || {
                rename_folder(&root, &req.old_rel_path, &req.new_rel_path)
            })
            .await
            {
                Ok(Ok(rel_path)) => {
                    let body = serde_json::json!({ "rel_path": rel_path }).to_string();
                    write_json_response(&mut stream, 200, "OK", &body).await?;
                }
                Ok(Err(e)) => write_error_json(&mut stream, 400, &e.to_string()).await?,
                Err(e) => write_error_json(&mut stream, 500, &e.to_string()).await?,
            }
        }
        ("POST", "/api/vault/folder-delete") => {
            let req: RelPathReq = match serde_json::from_slice(&body_bytes) {
                Ok(r) => r,
                Err(e) => {
                    write_error_json(&mut stream, 400, &e.to_string()).await?;
                    return Ok(());
                }
            };
            let Some(root) = current_vault_root(&ctx) else {
                write_error_json(&mut stream, 404, "桌面端尚未打开笔记库").await?;
                return Ok(());
            };
            match tokio::task::spawn_blocking(move || delete_folder(&root, &req.rel_path)).await {
                Ok(Ok(count)) => {
                    let body = serde_json::json!({ "trashed": count }).to_string();
                    write_json_response(&mut stream, 200, "OK", &body).await?;
                }
                Ok(Err(e)) => write_error_json(&mut stream, 400, &e.to_string()).await?,
                Err(e) => write_error_json(&mut stream, 500, &e.to_string()).await?,
            }
        }
        ("POST", "/api/vault/save-image") => {
            let req: SaveImageReq = match serde_json::from_slice(&body_bytes) {
                Ok(r) => r,
                Err(e) => {
                    write_error_json(&mut stream, 400, &e.to_string()).await?;
                    return Ok(());
                }
            };
            let Some(root) = current_vault_root(&ctx) else {
                write_error_json(&mut stream, 404, "桌面端尚未打开笔记库").await?;
                return Ok(());
            };
            match tokio::task::spawn_blocking(move || {
                save_image_asset_base64(&root, &req.bytes_base64, &req.ext)
            })
            .await
            {
                Ok(Ok(rel_path)) => {
                    let body = serde_json::json!({ "rel_path": rel_path }).to_string();
                    write_json_response(&mut stream, 200, "OK", &body).await?;
                }
                Ok(Err(e)) => write_error_json(&mut stream, 400, &e.to_string()).await?,
                Err(e) => write_error_json(&mut stream, 500, &e.to_string()).await?,
            }
        }
        ("POST", "/api/vault/read-asset") => {
            let req: RelPathReq = match serde_json::from_slice(&body_bytes) {
                Ok(r) => r,
                Err(e) => {
                    write_error_json(&mut stream, 400, &e.to_string()).await?;
                    return Ok(());
                }
            };
            let Some(root) = current_vault_root(&ctx) else {
                write_error_json(&mut stream, 404, "桌面端尚未打开笔记库").await?;
                return Ok(());
            };
            match tokio::task::spawn_blocking(move || {
                let full = resolve_vault_path(&root, &req.rel_path).map_err(|e| e.to_string())?;
                std::fs::read(&full).map_err(|e| e.to_string())
            })
            .await
            {
                Ok(Ok(bytes)) => {
                    write_bytes_response(
                        &mut stream,
                        200,
                        "OK",
                        "application/octet-stream",
                        &bytes,
                    )
                    .await?;
                }
                Ok(Err(e)) => write_error_json(&mut stream, 404, &e).await?,
                Err(e) => write_error_json(&mut stream, 500, &e.to_string()).await?,
            }
        }
        ("POST", "/api/clip") => {
            let req: WebClipReq = match serde_json::from_slice(&body_bytes) {
                Ok(r) => r,
                Err(e) => {
                    write_error_json(&mut stream, 400, &format!("无效剪藏数据: {e}")).await?;
                    return Ok(());
                }
            };
            let Some(root) = current_vault_root(&ctx) else {
                write_error_json(&mut stream, 404, "桌面端尚未打开笔记库").await?;
                return Ok(());
            };
            let mode = if req.mode.eq_ignore_ascii_case("note") {
                "note"
            } else {
                "reader"
            };
            if mode == "note" {
                match tokio::task::spawn_blocking(move || -> Result<String, String> {
                    let clean_title: String = req
                        .title
                        .trim()
                        .chars()
                        .map(|c| match c {
                            '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|' | '\n' | '\r' => {
                                '-'
                            }
                            _ => c,
                        })
                        .collect();
                    let safe_name = clean_title.trim().trim_matches('.');
                    let base_name = if safe_name.is_empty() {
                        "网页剪藏".to_string()
                    } else {
                        safe_name.chars().take(72).collect()
                    };
                    let mut rel_path = format!("Clippings/{base_name}.md");
                    if root.join(&rel_path).exists() {
                        let ts = std::time::SystemTime::now()
                            .duration_since(std::time::UNIX_EPOCH)
                            .map(|d| d.as_secs() % 10000)
                            .unwrap_or(1);
                        rel_path = format!("Clippings/{base_name}-{ts}.md");
                    }
                    let mut tags = req
                        .tags
                        .into_iter()
                        .map(|t| t.trim().trim_start_matches('#').to_string())
                        .filter(|t| !t.is_empty())
                        .collect::<Vec<_>>();
                    if !tags.iter().any(|t| t == "web-clip") {
                        tags.push("web-clip".to_string());
                    }
                    let body = if !req.markdown.trim().is_empty() {
                        req.markdown
                    } else {
                        req.html
                    };
                    let full_md = format!(
                        "---\ntitle: \"{}\"\nsource: \"{}\"\ntags: [{}]\n---\n\n# {}\n\n> 来源：<{}>\n\n{}\n",
                        req.title.replace('"', "\\\""),
                        req.url.replace('"', "\\\""),
                        tags.join(", "),
                        req.title.trim(),
                        req.url.trim(),
                        body.trim()
                    );
                    write_note(&root, &rel_path, &full_md).map_err(|e| e.to_string())?;
                    let _ = index_single_note(&root, &rel_path, &full_md);
                    Ok(rel_path)
                })
                .await
                {
                    Ok(Ok(rel_path)) => {
                        let body = serde_json::json!({
                            "ok": true,
                            "mode": "note",
                            "rel_path": rel_path
                        })
                        .to_string();
                        write_json_response(&mut stream, 200, "OK", &body).await?;
                    }
                    Ok(Err(e)) => write_error_json(&mut stream, 400, &e).await?,
                    Err(e) => write_error_json(&mut stream, 500, &e.to_string()).await?,
                }
            } else {
                match tokio::task::spawn_blocking(move || {
                    let html = if !req.html.trim().is_empty() {
                        req.html
                    } else {
                        format!("<article><pre>{}</pre></article>", req.markdown)
                    };
                    docrun_reader::save_article_snapshot(
                        &root,
                        req.url,
                        req.title,
                        req.byline,
                        req.site_name,
                        html,
                    )
                })
                .await
                {
                    Ok(Ok(loaded)) => {
                        let body = serde_json::json!({
                            "ok": true,
                            "mode": "reader",
                            "id": loaded.meta.id,
                            "title": loaded.meta.title
                        })
                        .to_string();
                        write_json_response(&mut stream, 200, "OK", &body).await?;
                    }
                    Ok(Err(e)) => write_error_json(&mut stream, 400, &e.to_string()).await?,
                    Err(e) => write_error_json(&mut stream, 500, &e.to_string()).await?,
                }
            }
        }
        ("GET", "/api/vault/trash") => {
            let Some(root) = current_vault_root(&ctx) else {
                write_json_response(&mut stream, 200, "OK", "[]").await?;
                return Ok(());
            };
            match tokio::task::spawn_blocking(move || list_trash_items(&root)).await {
                Ok(Ok(items)) => {
                    let body = serde_json::to_string(&items).unwrap_or_else(|_| "[]".into());
                    write_json_response(&mut stream, 200, "OK", &body).await?;
                }
                Ok(Err(e)) => write_error_json(&mut stream, 500, &e.to_string()).await?,
                Err(e) => write_error_json(&mut stream, 500, &e.to_string()).await?,
            }
        }
        ("POST", "/api/vault/trash/restore") => {
            let req: TrashIdReq = match serde_json::from_slice(&body_bytes) {
                Ok(r) => r,
                Err(e) => {
                    write_error_json(&mut stream, 400, &e.to_string()).await?;
                    return Ok(());
                }
            };
            let Some(root) = current_vault_root(&ctx) else {
                write_error_json(&mut stream, 404, "桌面端尚未打开笔记库").await?;
                return Ok(());
            };
            match tokio::task::spawn_blocking(move || {
                let restored = restore_trash_item(&root, &req.trash_id)?;
                if let Ok(content) = read_note(&root, &restored) {
                    let _ = index_single_note(&root, &restored, &content);
                }
                Ok::<_, docrun_vault::VaultError>(restored)
            })
            .await
            {
                Ok(Ok(rel_path)) => {
                    let body = serde_json::json!({ "rel_path": rel_path }).to_string();
                    write_json_response(&mut stream, 200, "OK", &body).await?;
                }
                Ok(Err(e)) => write_error_json(&mut stream, 400, &e.to_string()).await?,
                Err(e) => write_error_json(&mut stream, 500, &e.to_string()).await?,
            }
        }
        ("POST", "/api/vault/trash/purge") => {
            let req: TrashIdReq = match serde_json::from_slice(&body_bytes) {
                Ok(r) => r,
                Err(e) => {
                    write_error_json(&mut stream, 400, &e.to_string()).await?;
                    return Ok(());
                }
            };
            let Some(root) = current_vault_root(&ctx) else {
                write_error_json(&mut stream, 404, "桌面端尚未打开笔记库").await?;
                return Ok(());
            };
            match tokio::task::spawn_blocking(move || purge_trash_item(&root, &req.trash_id)).await {
                Ok(Ok(())) => {
                    write_json_response(&mut stream, 200, "OK", r#"{"ok":true}"#).await?;
                }
                Ok(Err(e)) => write_error_json(&mut stream, 400, &e.to_string()).await?,
                Err(e) => write_error_json(&mut stream, 500, &e.to_string()).await?,
            }
        }
        ("POST", "/api/vault/trash/empty") => {
            let Some(root) = current_vault_root(&ctx) else {
                write_error_json(&mut stream, 404, "桌面端尚未打开笔记库").await?;
                return Ok(());
            };
            match tokio::task::spawn_blocking(move || empty_trash(&root)).await {
                Ok(Ok(count)) => {
                    let body = serde_json::json!({ "count": count }).to_string();
                    write_json_response(&mut stream, 200, "OK", &body).await?;
                }
                Ok(Err(e)) => write_error_json(&mut stream, 500, &e.to_string()).await?,
                Err(e) => write_error_json(&mut stream, 500, &e.to_string()).await?,
            }
        }
        ("POST", "/api/vault/history") => {
            let req: RelPathReq = match serde_json::from_slice(&body_bytes) {
                Ok(r) => r,
                Err(e) => {
                    write_error_json(&mut stream, 400, &e.to_string()).await?;
                    return Ok(());
                }
            };
            let Some(root) = current_vault_root(&ctx) else {
                write_json_response(&mut stream, 200, "OK", "[]").await?;
                return Ok(());
            };
            match tokio::task::spawn_blocking(move || list_note_history(&root, &req.rel_path)).await
            {
                Ok(Ok(list)) => {
                    let body = serde_json::to_string(&list).unwrap_or_else(|_| "[]".into());
                    write_json_response(&mut stream, 200, "OK", &body).await?;
                }
                Ok(Err(e)) => write_error_json(&mut stream, 500, &e.to_string()).await?,
                Err(e) => write_error_json(&mut stream, 500, &e.to_string()).await?,
            }
        }
        ("POST", "/api/vault/revision") => {
            let req: ReadRevisionReq = match serde_json::from_slice(&body_bytes) {
                Ok(r) => r,
                Err(e) => {
                    write_error_json(&mut stream, 400, &e.to_string()).await?;
                    return Ok(());
                }
            };
            let Some(root) = current_vault_root(&ctx) else {
                write_error_json(&mut stream, 404, "桌面端尚未打开笔记库").await?;
                return Ok(());
            };
            match tokio::task::spawn_blocking(move || {
                read_note_revision(&root, &req.rel_path, &req.rev_id)
            })
            .await
            {
                Ok(Ok(content)) => {
                    let body = serde_json::json!({ "content": content }).to_string();
                    write_json_response(&mut stream, 200, "OK", &body).await?;
                }
                Ok(Err(e)) => write_error_json(&mut stream, 404, &e.to_string()).await?,
                Err(e) => write_error_json(&mut stream, 500, &e.to_string()).await?,
            }
        }
        ("GET", "/api/reader/articles") => {
            let Some(root) = current_vault_root(&ctx) else {
                write_json_response(&mut stream, 200, "OK", "[]").await?;
                return Ok(());
            };
            match tokio::task::spawn_blocking(move || list_saved_articles(&root)).await {
                Ok(Ok(list)) => {
                    let body = serde_json::to_string(&list).unwrap_or_else(|_| "[]".into());
                    write_json_response(&mut stream, 200, "OK", &body).await?;
                }
                Ok(Err(e)) => write_error_json(&mut stream, 500, &e.to_string()).await?,
                Err(e) => write_error_json(&mut stream, 500, &e.to_string()).await?,
            }
        }
        ("POST", "/api/reader/save") => {
            let req: ReaderSaveArticleReq = match serde_json::from_slice(&body_bytes) {
                Ok(r) => r,
                Err(e) => {
                    write_error_json(&mut stream, 400, &e.to_string()).await?;
                    return Ok(());
                }
            };
            let Some(root) = current_vault_root(&ctx) else {
                write_error_json(&mut stream, 404, "桌面端尚未打开笔记库").await?;
                return Ok(());
            };
            match tokio::task::spawn_blocking(move || {
                save_article_snapshot(
                    &root,
                    req.url,
                    req.title,
                    req.byline,
                    req.site_name,
                    req.clean_html,
                )
            })
            .await
            {
                Ok(Ok(saved)) => {
                    let body = serde_json::to_string(&saved).unwrap_or_else(|_| "{}".into());
                    write_json_response(&mut stream, 200, "OK", &body).await?;
                }
                Ok(Err(e)) => write_error_json(&mut stream, 400, &e.to_string()).await?,
                Err(e) => write_error_json(&mut stream, 500, &e.to_string()).await?,
            }
        }
        ("POST", "/api/reader/load") => {
            let req: ReaderArticleIdReq = match serde_json::from_slice(&body_bytes) {
                Ok(r) => r,
                Err(e) => {
                    write_error_json(&mut stream, 400, &e.to_string()).await?;
                    return Ok(());
                }
            };
            let Some(root) = current_vault_root(&ctx) else {
                write_error_json(&mut stream, 404, "桌面端尚未打开笔记库").await?;
                return Ok(());
            };
            match tokio::task::spawn_blocking(move || load_saved_article(&root, &req.article_id))
                .await
            {
                Ok(Ok(loaded)) => {
                    let body = serde_json::to_string(&loaded).unwrap_or_else(|_| "{}".into());
                    write_json_response(&mut stream, 200, "OK", &body).await?;
                }
                Ok(Err(e)) => write_error_json(&mut stream, 404, &e.to_string()).await?,
                Err(e) => write_error_json(&mut stream, 500, &e.to_string()).await?,
            }
        }
        ("POST", "/api/reader/delete") => {
            let req: ReaderArticleIdReq = match serde_json::from_slice(&body_bytes) {
                Ok(r) => r,
                Err(e) => {
                    write_error_json(&mut stream, 400, &e.to_string()).await?;
                    return Ok(());
                }
            };
            let Some(root) = current_vault_root(&ctx) else {
                write_error_json(&mut stream, 404, "桌面端尚未打开笔记库").await?;
                return Ok(());
            };
            match tokio::task::spawn_blocking(move || delete_saved_article(&root, &req.article_id))
                .await
            {
                Ok(Ok(())) => {
                    write_json_response(&mut stream, 200, "OK", r#"{"ok":true}"#).await?;
                }
                Ok(Err(e)) => write_error_json(&mut stream, 400, &e.to_string()).await?,
                Err(e) => write_error_json(&mut stream, 500, &e.to_string()).await?,
            }
        }
        ("POST", "/api/reader/highlight/add") => {
            let req: ReaderAddHighlightReq = match serde_json::from_slice(&body_bytes) {
                Ok(r) => r,
                Err(e) => {
                    write_error_json(&mut stream, 400, &e.to_string()).await?;
                    return Ok(());
                }
            };
            let Some(root) = current_vault_root(&ctx) else {
                write_error_json(&mut stream, 404, "桌面端尚未打开笔记库").await?;
                return Ok(());
            };
            match tokio::task::spawn_blocking(move || {
                add_highlight(
                    &root,
                    &req.article_id,
                    req.quote,
                    req.prefix,
                    req.suffix,
                    req.color,
                    req.note,
                )
            })
            .await
            {
                Ok(Ok(hl)) => {
                    let body = serde_json::to_string(&hl).unwrap_or_else(|_| "{}".into());
                    write_json_response(&mut stream, 200, "OK", &body).await?;
                }
                Ok(Err(e)) => write_error_json(&mut stream, 400, &e.to_string()).await?,
                Err(e) => write_error_json(&mut stream, 500, &e.to_string()).await?,
            }
        }
        ("POST", "/api/reader/highlight/delete") => {
            let req: ReaderDeleteHighlightReq = match serde_json::from_slice(&body_bytes) {
                Ok(r) => r,
                Err(e) => {
                    write_error_json(&mut stream, 400, &e.to_string()).await?;
                    return Ok(());
                }
            };
            let Some(root) = current_vault_root(&ctx) else {
                write_error_json(&mut stream, 404, "桌面端尚未打开笔记库").await?;
                return Ok(());
            };
            match tokio::task::spawn_blocking(move || {
                delete_highlight(&root, &req.article_id, &req.highlight_id)
            })
            .await
            {
                Ok(Ok(())) => {
                    write_json_response(&mut stream, 200, "OK", r#"{"ok":true}"#).await?;
                }
                Ok(Err(e)) => write_error_json(&mut stream, 400, &e.to_string()).await?,
                Err(e) => write_error_json(&mut stream, 500, &e.to_string()).await?,
            }
        }
        ("POST", "/api/reader/highlight/note") => {
            let req: ReaderUpdateHighlightNoteReq = match serde_json::from_slice(&body_bytes) {
                Ok(r) => r,
                Err(e) => {
                    write_error_json(&mut stream, 400, &e.to_string()).await?;
                    return Ok(());
                }
            };
            let Some(root) = current_vault_root(&ctx) else {
                write_error_json(&mut stream, 404, "桌面端尚未打开笔记库").await?;
                return Ok(());
            };
            match tokio::task::spawn_blocking(move || {
                update_highlight_note(
                    &root,
                    &req.article_id,
                    &req.highlight_id,
                    req.note,
                )
            })
            .await
            {
                Ok(Ok(hl)) => {
                    let body = serde_json::to_string(&hl).unwrap_or_else(|_| "{}".into());
                    write_json_response(&mut stream, 200, "OK", &body).await?;
                }
                Ok(Err(e)) => write_error_json(&mut stream, 400, &e.to_string()).await?,
                Err(e) => write_error_json(&mut stream, 500, &e.to_string()).await?,
            }
        }
        ("POST", "/api/rss/star") => {
            let req: RssStarReq = match serde_json::from_slice(&body_bytes) {
                Ok(r) => r,
                Err(e) => {
                    write_error_json(&mut stream, 400, &e.to_string()).await?;
                    return Ok(());
                }
            };
            let Some(root) = current_vault_root(&ctx) else {
                write_error_json(&mut stream, 404, "桌面端尚未打开笔记库").await?;
                return Ok(());
            };
            match tokio::task::spawn_blocking(move || {
                set_rss_starred(&root, &req.item_id, req.starred)
            })
            .await
            {
                Ok(Ok(st)) => {
                    let body = serde_json::to_string(&st).unwrap_or_else(|_| "{}".into());
                    write_json_response(&mut stream, 200, "OK", &body).await?;
                }
                Ok(Err(e)) => write_error_json(&mut stream, 400, &e.to_string()).await?,
                Err(e) => write_error_json(&mut stream, 500, &e.to_string()).await?,
            }
        }
        ("POST", "/api/ebook/annotations") => {
            let req: EbookDeleteReq = match serde_json::from_slice(&body_bytes) {
                Ok(r) => r,
                Err(e) => {
                    write_error_json(&mut stream, 400, &e.to_string()).await?;
                    return Ok(());
                }
            };
            let Some(root) = current_vault_root(&ctx) else {
                write_json_response(&mut stream, 200, "OK", r#"{"bookmarks":[],"annotations":[]}"#)
                    .await?;
                return Ok(());
            };
            match tokio::task::spawn_blocking(move || list_book_annotations(&root, &req.book_id))
                .await
            {
                Ok(Ok(st)) => {
                    let body = serde_json::to_string(&st).unwrap_or_else(|_| "{}".into());
                    write_json_response(&mut stream, 200, "OK", &body).await?;
                }
                Ok(Err(e)) => write_error_json(&mut stream, 400, &e.to_string()).await?,
                Err(e) => write_error_json(&mut stream, 500, &e.to_string()).await?,
            }
        }
        ("POST", "/api/ebook/bookmark/add") => {
            let req: EbookAddBookmarkReq = match serde_json::from_slice(&body_bytes) {
                Ok(r) => r,
                Err(e) => {
                    write_error_json(&mut stream, 400, &e.to_string()).await?;
                    return Ok(());
                }
            };
            let Some(root) = current_vault_root(&ctx) else {
                write_error_json(&mut stream, 404, "桌面端尚未打开笔记库").await?;
                return Ok(());
            };
            match tokio::task::spawn_blocking(move || {
                add_book_bookmark(
                    &root,
                    &req.book_id,
                    req.chapter_index,
                    &req.chapter_title,
                    req.progress,
                    &req.excerpt,
                )
            })
            .await
            {
                Ok(Ok(st)) => {
                    let body = serde_json::to_string(&st).unwrap_or_else(|_| "{}".into());
                    write_json_response(&mut stream, 200, "OK", &body).await?;
                }
                Ok(Err(e)) => write_error_json(&mut stream, 400, &e.to_string()).await?,
                Err(e) => write_error_json(&mut stream, 500, &e.to_string()).await?,
            }
        }
        ("POST", "/api/ebook/bookmark/delete") => {
            let req: EbookDeleteBookmarkReq = match serde_json::from_slice(&body_bytes) {
                Ok(r) => r,
                Err(e) => {
                    write_error_json(&mut stream, 400, &e.to_string()).await?;
                    return Ok(());
                }
            };
            let Some(root) = current_vault_root(&ctx) else {
                write_error_json(&mut stream, 404, "桌面端尚未打开笔记库").await?;
                return Ok(());
            };
            match tokio::task::spawn_blocking(move || {
                delete_book_bookmark(&root, &req.book_id, &req.bookmark_id)
            })
            .await
            {
                Ok(Ok(st)) => {
                    let body = serde_json::to_string(&st).unwrap_or_else(|_| "{}".into());
                    write_json_response(&mut stream, 200, "OK", &body).await?;
                }
                Ok(Err(e)) => write_error_json(&mut stream, 400, &e.to_string()).await?,
                Err(e) => write_error_json(&mut stream, 500, &e.to_string()).await?,
            }
        }
        ("POST", "/api/ebook/annotation/add") => {
            let req: EbookAddAnnotationReq = match serde_json::from_slice(&body_bytes) {
                Ok(r) => r,
                Err(e) => {
                    write_error_json(&mut stream, 400, &e.to_string()).await?;
                    return Ok(());
                }
            };
            let Some(root) = current_vault_root(&ctx) else {
                write_error_json(&mut stream, 404, "桌面端尚未打开笔记库").await?;
                return Ok(());
            };
            match tokio::task::spawn_blocking(move || {
                add_book_annotation(
                    &root,
                    &req.book_id,
                    req.chapter_index,
                    &req.chapter_title,
                    &req.quote,
                    &req.note,
                    &req.color,
                )
            })
            .await
            {
                Ok(Ok(st)) => {
                    let body = serde_json::to_string(&st).unwrap_or_else(|_| "{}".into());
                    write_json_response(&mut stream, 200, "OK", &body).await?;
                }
                Ok(Err(e)) => write_error_json(&mut stream, 400, &e.to_string()).await?,
                Err(e) => write_error_json(&mut stream, 500, &e.to_string()).await?,
            }
        }
        ("POST", "/api/ebook/annotation/note") => {
            let req: EbookUpdateAnnotationNoteReq = match serde_json::from_slice(&body_bytes) {
                Ok(r) => r,
                Err(e) => {
                    write_error_json(&mut stream, 400, &e.to_string()).await?;
                    return Ok(());
                }
            };
            let Some(root) = current_vault_root(&ctx) else {
                write_error_json(&mut stream, 404, "桌面端尚未打开笔记库").await?;
                return Ok(());
            };
            match tokio::task::spawn_blocking(move || {
                update_book_annotation_note(&root, &req.book_id, &req.annotation_id, &req.note)
            })
            .await
            {
                Ok(Ok(st)) => {
                    let body = serde_json::to_string(&st).unwrap_or_else(|_| "{}".into());
                    write_json_response(&mut stream, 200, "OK", &body).await?;
                }
                Ok(Err(e)) => write_error_json(&mut stream, 400, &e.to_string()).await?,
                Err(e) => write_error_json(&mut stream, 500, &e.to_string()).await?,
            }
        }
        ("POST", "/api/ebook/annotation/delete") => {
            let req: EbookDeleteAnnotationReq = match serde_json::from_slice(&body_bytes) {
                Ok(r) => r,
                Err(e) => {
                    write_error_json(&mut stream, 400, &e.to_string()).await?;
                    return Ok(());
                }
            };
            let Some(root) = current_vault_root(&ctx) else {
                write_error_json(&mut stream, 404, "桌面端尚未打开笔记库").await?;
                return Ok(());
            };
            match tokio::task::spawn_blocking(move || {
                delete_book_annotation(&root, &req.book_id, &req.annotation_id)
            })
            .await
            {
                Ok(Ok(st)) => {
                    let body = serde_json::to_string(&st).unwrap_or_else(|_| "{}".into());
                    write_json_response(&mut stream, 200, "OK", &body).await?;
                }
                Ok(Err(e)) => write_error_json(&mut stream, 400, &e.to_string()).await?,
                Err(e) => write_error_json(&mut stream, 500, &e.to_string()).await?,
            }
        }
        ("POST", "/api/ebook/search") => {
            let req: EbookSearchReq = match serde_json::from_slice(&body_bytes) {
                Ok(r) => r,
                Err(e) => {
                    write_error_json(&mut stream, 400, &e.to_string()).await?;
                    return Ok(());
                }
            };
            let Some(root) = current_vault_root(&ctx) else {
                write_json_response(&mut stream, 200, "OK", "[]").await?;
                return Ok(());
            };
            match tokio::task::spawn_blocking(move || {
                search_book_text(&root, &req.book_id, &req.query, req.max_hits.unwrap_or(80))
            })
            .await
            {
                Ok(Ok(hits)) => {
                    let body = serde_json::to_string(&hits).unwrap_or_else(|_| "[]".into());
                    write_json_response(&mut stream, 200, "OK", &body).await?;
                }
                Ok(Err(e)) => write_error_json(&mut stream, 400, &e.to_string()).await?,
                Err(e) => write_error_json(&mut stream, 500, &e.to_string()).await?,
            }
        }
        _ => {
            write_error_json(&mut stream, 404, "Not Found").await?;
        }
    }

    Ok(())
}

fn current_vault_root(ctx: &ServerContext) -> Option<PathBuf> {
    ctx.vault_root.lock().ok().and_then(|g| g.clone())
}

async fn serve_static_web(
    stream: &mut TcpStream,
    ctx: &ServerContext,
    req_path: &str,
) -> Result<(), std::io::Error> {
    let Some(dist_root) = &ctx.web_dist_dir else {
        let html = "<!doctype html><meta charset=utf-8><body style='font-family:sans-serif;padding:24px;background:#0f172a;color:#e2e8f0'><h2>DocRun 伴侣服务运行中</h2><p>未检测到 <code>frontend/dist</code> 构建产物。请在项目根目录先执行一次 <code>pnpm build</code>，再刷新即可直接通过手机浏览器使用完整网页与 PWA 端。</p></body>";
        write_bytes_response(stream, 200, "OK", "text/html; charset=utf-8", html.as_bytes()).await?;
        return Ok(());
    };

    let rel_str = req_path.trim_start_matches('/');
    let mut candidate = dist_root.clone();
    if rel_str.is_empty() {
        candidate.push("index.html");
    } else {
        // Strict path-traversal guard
        for comp in Path::new(rel_str).components() {
            match comp {
                Component::Normal(seg) => candidate.push(seg),
                Component::CurDir => {}
                Component::ParentDir | Component::RootDir | Component::Prefix(_) => {
                    write_bytes_response(stream, 403, "Forbidden", "text/plain", b"Forbidden")
                        .await?;
                    return Ok(());
                }
            }
        }
    }

    let target = if candidate.is_file() {
        candidate
    } else {
        dist_root.join("index.html")
    };

    match tokio::fs::read(&target).await {
        Ok(bytes) => {
            let mime = mime_for_path(&target);
            write_bytes_response(stream, 200, "OK", mime, &bytes).await?;
        }
        Err(_) => {
            write_bytes_response(stream, 404, "Not Found", "text/plain", b"Not Found").await?;
        }
    }
    Ok(())
}

fn mime_for_path(path: &Path) -> &'static str {
    match path
        .extension()
        .and_then(|s| s.to_str())
        .map(|s| s.to_ascii_lowercase())
        .as_deref()
    {
        Some("html") | Some("htm") => "text/html; charset=utf-8",
        Some("js") | Some("mjs") => "application/javascript; charset=utf-8",
        Some("css") => "text/css; charset=utf-8",
        Some("json") => "application/json; charset=utf-8",
        Some("webmanifest") => "application/manifest+json; charset=utf-8",
        Some("svg") => "image/svg+xml",
        Some("png") => "image/png",
        Some("jpg") | Some("jpeg") => "image/jpeg",
        Some("webp") => "image/webp",
        Some("ico") => "image/x-icon",
        Some("woff") => "font/woff",
        Some("woff2") => "font/woff2",
        Some("ttf") => "font/ttf",
        Some("wasm") => "application/wasm",
        _ => "application/octet-stream",
    }
}

async fn handle_remote_run(
    stream: &mut TcpStream,
    ctx: &ServerContext,
    mut req: RemoteRunRequest,
) -> Result<(), std::io::Error> {
    let registry = match load_registry(ctx) {
        Ok(r) => r,
        Err(err) => {
            write_error_json(stream, 500, &err).await?;
            return Ok(());
        }
    };
    let spec = match registry.resolve(&req.language) {
        Ok(s) => s.clone(),
        Err(err) => {
            write_error_json(stream, 400, &err.to_string()).await?;
            return Ok(());
        }
    };
    let backend = match default_backend() {
        Ok(b) => b,
        Err(err) => {
            write_error_json(stream, 500, &err.to_string()).await?;
            return Ok(());
        }
    };

    // Safety invariant: remote LAN companion snippets always run offline by default
    req.options.allow_network = Some(false);

    // Begin chunked NDJSON stream
    let header = concat!(
        "HTTP/1.1 200 OK\r\n",
        "Content-Type: application/x-ndjson; charset=utf-8\r\n",
        "Transfer-Encoding: chunked\r\n",
        "Cache-Control: no-cache\r\n",
        "Access-Control-Allow-Origin: *\r\n",
        "Access-Control-Allow-Methods: GET, POST, OPTIONS\r\n",
        "Access-Control-Allow-Headers: Content-Type, Authorization, X-DocRun-Token\r\n",
        "Connection: close\r\n\r\n"
    );
    stream.write_all(header.as_bytes()).await?;
    stream.flush().await?;

    let cancel = CancellationToken::new();
    if let Ok(mut runs) = ctx.active_runs.lock() {
        runs.insert(req.run_id.clone(), cancel.clone());
    }

    let live_stdin_rx = if req.options.interactive_stdin {
        let (stdin_tx, stdin_rx) = mpsc::channel::<String>(32);
        if let Ok(mut map) = ctx.active_stdin.lock() {
            map.insert(req.run_id.clone(), stdin_tx);
        }
        Some(stdin_rx)
    } else {
        None
    };

    let (tx, mut rx) = mpsc::channel::<RunEvent>(64);
    let exec_task = tokio::spawn(async move {
        execute_snippet_with_stdin(&spec, &req.code, req.options, backend, live_stdin_rx, tx, cancel)
            .await
    });

    while let Some(ev) = rx.recv().await {
        if let Ok(mut line) = serde_json::to_string(&ev) {
            line.push('\n');
            let chunk = format!("{:x}\r\n{}\r\n", line.len(), line);
            if stream.write_all(chunk.as_bytes()).await.is_err() {
                break;
            }
            let _ = stream.flush().await;
        }
    }

    let _ = exec_task.await;
    if let Ok(mut runs) = ctx.active_runs.lock() {
        runs.remove(&req.run_id);
    }
    if let Ok(mut map) = ctx.active_stdin.lock() {
        map.remove(&req.run_id);
    }

    // End chunked stream
    let _ = stream.write_all(b"0\r\n\r\n").await;
    let _ = stream.flush().await;
    Ok(())
}

fn load_registry(ctx: &ServerContext) -> Result<RunnerRegistry, String> {
    let mut reg = RunnerRegistry::load_from_dir(&ctx.runners_dir).map_err(|e| e.to_string())?;
    if let Ok(guard) = ctx.vault_root.lock() {
        if let Some(root) = guard.as_ref() {
            let _ = reg.load_overlay_dir(&root.join(".docrun").join("runners"));
        }
    }
    Ok(reg)
}

async fn write_error_json(
    stream: &mut TcpStream,
    code: u16,
    msg: &str,
) -> Result<(), std::io::Error> {
    let reason = match code {
        400 => "Bad Request",
        401 => "Unauthorized",
        403 => "Forbidden",
        404 => "Not Found",
        429 => "Too Many Requests",
        502 => "Bad Gateway",
        _ => "Internal Server Error",
    };
    let body = serde_json::json!({ "error": msg }).to_string();
    write_json_response(stream, code, reason, &body).await
}

async fn write_json_response(
    stream: &mut TcpStream,
    code: u16,
    reason: &str,
    body: &str,
) -> Result<(), std::io::Error> {
    write_bytes_response(
        stream,
        code,
        reason,
        "application/json; charset=utf-8",
        body.as_bytes(),
    )
    .await
}

async fn write_bytes_response(
    stream: &mut TcpStream,
    code: u16,
    reason: &str,
    content_type: &str,
    body: &[u8],
) -> Result<(), std::io::Error> {
    let header = format!(
        "HTTP/1.1 {code} {reason}\r\n\
         Content-Type: {content_type}\r\n\
         Content-Length: {}\r\n\
         Access-Control-Allow-Origin: *\r\n\
         Access-Control-Allow-Methods: GET, POST, OPTIONS\r\n\
         Access-Control-Allow-Headers: Content-Type, Authorization, X-DocRun-Token\r\n\
         Connection: close\r\n\r\n",
        body.len()
    );
    stream.write_all(header.as_bytes()).await?;
    stream.write_all(body).await?;
    stream.flush().await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn test_companion_server_auth_and_streaming_python() {
        let runners_dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .parent()
            .unwrap()
            .join("runners");
        let handle = start_companion_server(
            0,
            runners_dir,
            None,
            Arc::new(Mutex::new(None)),
            Arc::new(Mutex::new(HashMap::new())),
            Arc::new(Mutex::new(HashMap::new())),
        )
        .await
        .unwrap();

        let base = handle.status.local_url.clone().unwrap();
        let token = handle.status.token.clone().unwrap();

        let client = reqwest::Client::new();

        // Missing token must be rejected with 401
        let unauth = client.get(format!("{base}/api/ping")).send().await.unwrap();
        assert_eq!(unauth.status().as_u16(), 401);

        // Valid token succeeds on /api/ping
        let ping = client
            .get(format!("{base}/api/ping"))
            .header("X-DocRun-Token", &token)
            .send()
            .await
            .unwrap();
        assert_eq!(ping.status().as_u16(), 200);
        let ping_body = ping.text().await.unwrap();
        assert!(ping_body.contains("DocRun Companion"));

        // Streaming Python execution over HTTP NDJSON
        let run_resp = client
            .post(format!("{base}/api/run"))
            .header("X-DocRun-Token", &token)
            .json(&serde_json::json!({
                "run_id": "test-1",
                "language": "python",
                "code": "print('hello-from-companion')",
                "options": {}
            }))
            .send()
            .await
            .unwrap();
        assert_eq!(run_resp.status().as_u16(), 200);
        let stream_text = run_resp.text().await.unwrap();
        assert!(stream_text.contains("hello-from-companion"));
        assert!(stream_text.contains("\"type\":\"finished\""));

        handle.shutdown.cancel();
    }

    #[tokio::test]
    async fn test_companion_vault_api_and_static_web() {
        let test_id = uuid::Uuid::new_v4();
        let tmp_vault = std::env::temp_dir().join(format!("docrun-comp-vault-{test_id}"));
        let tmp_dist = std::env::temp_dir().join(format!("docrun-comp-dist-{test_id}"));
        std::fs::create_dir_all(&tmp_vault).unwrap();
        std::fs::create_dir_all(&tmp_dist).unwrap();
        std::fs::write(tmp_dist.join("index.html"), "<html>DocRun PWA</html>").unwrap();
        docrun_vault::ensure_starter_vault(&tmp_vault).unwrap();

        let runners_dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .parent()
            .unwrap()
            .join("runners");
        let handle = start_companion_server(
            0,
            runners_dir,
            Some(tmp_dist.clone()),
            Arc::new(Mutex::new(Some(tmp_vault.clone()))),
            Arc::new(Mutex::new(HashMap::new())),
            Arc::new(Mutex::new(HashMap::new())),
        )
        .await
        .unwrap();

        assert!(handle.status.web_available);
        assert!(handle.status.web_url.as_deref().unwrap().contains("?token="));

        let base = handle.status.local_url.clone().unwrap();
        let token = handle.status.token.clone().unwrap();
        let client = reqwest::Client::new();

        // Static PWA index.html served without token header
        let index = client.get(format!("{base}/")).send().await.unwrap();
        assert_eq!(index.status().as_u16(), 200);
        assert!(index.text().await.unwrap().contains("DocRun PWA"));

        // Vault create -> read -> write roundtrip via Companion HTTP API
        let created = client
            .post(format!("{base}/api/vault/create"))
            .header("X-DocRun-Token", &token)
            .json(&serde_json::json!({
                "rel_path": "mobile-note.md",
                "content": "# From Phone\n"
            }))
            .send()
            .await
            .unwrap();
        assert_eq!(created.status().as_u16(), 200);

        let read = client
            .post(format!("{base}/api/vault/read"))
            .header("X-DocRun-Token", &token)
            .json(&serde_json::json!({ "rel_path": "mobile-note.md" }))
            .send()
            .await
            .unwrap();
        assert_eq!(read.status().as_u16(), 200);
        assert!(read.text().await.unwrap().contains("From Phone"));

        handle.shutdown.cancel();
        let _ = std::fs::remove_dir_all(&tmp_vault);
        let _ = std::fs::remove_dir_all(&tmp_dist);
    }

    #[tokio::test]
    async fn test_companion_rate_limiter_lockout() {
        let runners_dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .parent()
            .unwrap()
            .join("runners");
        let handle = start_companion_server(
            0,
            runners_dir,
            None,
            Arc::new(Mutex::new(None)),
            Arc::new(Mutex::new(HashMap::new())),
            Arc::new(Mutex::new(HashMap::new())),
        )
        .await
        .unwrap();

        let base = handle.status.local_url.clone().unwrap();
        let client = reqwest::Client::new();

        for _ in 0..AUTH_RATE_LIMIT_MAX_FAILURES {
            let resp = client
                .get(format!("{base}/api/ping"))
                .header("X-DocRun-Token", "wrong-token")
                .send()
                .await
                .unwrap();
            assert_eq!(resp.status().as_u16(), 401);
        }

        // Next request from same IP must be locked out with HTTP 429
        let blocked = client
            .get(format!("{base}/api/ping"))
            .header("X-DocRun-Token", "wrong-token")
            .send()
            .await
            .unwrap();
        assert_eq!(blocked.status().as_u16(), 429);

        handle.shutdown.cancel();
    }

    #[test]
    fn test_lan_ipv4_blocks_198_and_prefers_real_lan() {
        assert!(!is_usable_lan_ipv4(Ipv4Addr::new(198, 18, 0, 1)));
        assert!(!is_usable_lan_ipv4(Ipv4Addr::new(198, 19, 255, 254)));
        assert!(!is_usable_lan_ipv4(Ipv4Addr::new(198, 51, 100, 7)));
        assert!(!is_usable_lan_ipv4(Ipv4Addr::new(127, 0, 0, 1)));
        assert!(!is_usable_lan_ipv4(Ipv4Addr::new(169, 254, 1, 2)));
        assert!(is_usable_lan_ipv4(Ipv4Addr::new(192, 168, 0, 101)));
        assert!(is_usable_lan_ipv4(Ipv4Addr::new(10, 0, 0, 12)));

        let sample = "\
2: wlp88s0    inet 192.168.0.101/24 brd 192.168.0.255 scope global dynamic wlp88s0
4: FlClash    inet 198.18.0.1/30 scope global FlClash
5: docker0    inet 172.17.0.1/16 brd 172.17.255.255 scope global docker0
";
        let parsed = parse_linux_ip_addr_output(sample);
        assert!(parsed.iter().all(|(_, ip)| ip.octets()[0] != 198));
        assert!(parsed
            .iter()
            .any(|(iface, ip)| iface == "wlp88s0" && *ip == Ipv4Addr::new(192, 168, 0, 101)));

        if let Some(detected) = detect_lan_ipv4() {
            assert!(
                !detected.starts_with("198."),
                "detect_lan_ipv4 must never return 198.x.x.x, got {detected}"
            );
        }
    }
}
