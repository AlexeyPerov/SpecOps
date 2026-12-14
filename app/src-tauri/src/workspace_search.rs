//! Native Find in Project: a parallel, `.gitignore`-aware walk (the `ignore`
//! crate) with the `regex` engine, streaming per-file results to the WebView.
//!
//! The front end decides policy and passes it in: which names and extensions to
//! skip, include/exclude globs compiled to regex sources, and a pattern already
//! translated to this engine's syntax. Positions are reported in the editor's
//! coordinates: 1-based line, 1-based column and document offsets in UTF-16
//! code units of the BOM-stripped, LF-normalised text.
use ignore::{WalkBuilder, WalkState};
use regex::{Regex, RegexBuilder, RegexSet, RegexSetBuilder};
use serde::{Deserialize, Serialize};
use std::borrow::Cow;
use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering};
use std::sync::mpsc;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tauri::{ipc::Channel, State};

/// Lines longer than this are sent as a window around the match.
const MAX_LINE_TEXT_BYTES: usize = 1_000;
const LINE_WINDOW_BEFORE_BYTES: usize = 240;
const LINE_WINDOW_AFTER_BYTES: usize = 400;
/// How often batched results and progress are pushed to the WebView.
const PUBLISH_INTERVAL: Duration = Duration::from_millis(100);
const MAX_THREADS: usize = 8;
/// Same depth cap as the JavaScript traversal (symlink loops are not followed anyway).
const MAX_DEPTH: usize = 64;

#[derive(Default, Clone)]
pub struct WorkspaceSearchState(Arc<Mutex<HashMap<u64, Arc<AtomicBool>>>>);

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchRequest {
    root: String,
    /// Search text: a literal (escaped here) or a pattern in `regex` syntax.
    pattern: String,
    is_regex: bool,
    case_sensitive: bool,
    whole_word: bool,
    /// Regex sources over workspace-relative paths; a path matches when it or
    /// a parent folder matches one of them.
    #[serde(default)]
    include: Vec<String>,
    #[serde(default)]
    exclude: Vec<String>,
    use_ignore_files: bool,
    /// Lowercase file or folder names never searched.
    #[serde(default)]
    skip_names: Vec<String>,
    /// Lowercase folder names never descended.
    #[serde(default)]
    skip_dir_names: Vec<String>,
    /// Lowercase extensions (no dot) of non-text files.
    #[serde(default)]
    skip_extensions: Vec<String>,
    max_file_bytes: u64,
    max_matches: usize,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SearchMatch {
    line: u32,
    column: u32,
    length: u32,
    from: u64,
    to: u64,
    line_text: String,
    /// UTF-16 offset of `line_text` within the full line (non-zero when a long
    /// line was cut to a window around the match).
    line_text_start: u32,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileResult {
    path: String,
    matches: Vec<SearchMatch>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum SearchEvent {
    Files { results: Vec<FileResult> },
    Progress { scanned: u64 },
}

#[derive(Debug, Default, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchSummary {
    scanned_files: u64,
    skipped_large: u64,
    skipped_binary: u64,
    unreadable_files: u64,
    total_matches: u64,
    truncated: bool,
    cancelled: bool,
    elapsed_ms: u64,
}

#[derive(Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SearchError {
    /// `invalidPattern` (the engine cannot compile it; the caller may fall
    /// back to another engine), `invalidRoot` or `failed`.
    kind: &'static str,
    message: String,
}

impl SearchError {
    fn new(kind: &'static str, message: impl Into<String>) -> Self {
        Self { kind, message: message.into() }
    }
}

/// Which files and folders a walk visits; shared by search and listing.
struct EntryPolicy {
    root: PathBuf,
    use_ignore_files: bool,
    skip_names: HashSet<String>,
    skip_dir_names: HashSet<String>,
    /// Folders matching these are not descended (search "files to exclude").
    exclude: Option<RegexSet>,
}

impl EntryPolicy {
    fn allows(&self, entry: &ignore::DirEntry) -> bool {
        if entry.depth() == 0 {
            return true;
        }
        let name = entry.file_name().to_string_lossy().to_lowercase();
        if self.skip_names.contains(&name) {
            return false;
        }
        if !entry.file_type().is_some_and(|t| t.is_dir()) {
            return true;
        }
        if self.skip_dir_names.contains(&name) {
            return false;
        }
        match (&self.exclude, relative_path(&self.root, entry.path())) {
            (Some(exclude), Some(rel)) => !exclude.is_match(&rel),
            _ => true,
        }
    }
}

/// A parallel walk honouring `.gitignore` / `.ignore` / `.git/info/exclude`
/// (and ignore files above the root, as git does) when `use_ignore_files`.
fn build_walker(policy: Arc<EntryPolicy>) -> ignore::WalkParallel {
    let use_ignore = policy.use_ignore_files;
    let mut builder = WalkBuilder::new(&policy.root);
    builder
        .hidden(false)
        .follow_links(false)
        .max_depth(Some(MAX_DEPTH))
        .parents(use_ignore)
        .ignore(use_ignore)
        .git_ignore(use_ignore)
        .git_exclude(use_ignore)
        .git_global(false)
        .require_git(false)
        .threads(
            std::thread::available_parallelism()
                .map(|n| n.get())
                .unwrap_or(4)
                .min(MAX_THREADS),
        )
        .filter_entry(move |entry| policy.allows(entry));
    builder.build_parallel()
}

/// Compiled request: everything the worker threads share.
struct Plan {
    entries: Arc<EntryPolicy>,
    matcher: Regex,
    whole_word: bool,
    include: Option<RegexSet>,
    skip_extensions: HashSet<String>,
    max_file_bytes: u64,
    max_matches: usize,
}

fn compile_path_set(sources: &[String]) -> Result<Option<RegexSet>, SearchError> {
    if sources.is_empty() {
        return Ok(None);
    }
    RegexSetBuilder::new(sources)
        .case_insensitive(true)
        .build()
        .map(Some)
        .map_err(|e| SearchError::new("failed", format!("Invalid file pattern: {e}")))
}

fn lower_set(values: Vec<String>) -> HashSet<String> {
    values.into_iter().map(|v| v.to_lowercase()).collect()
}

fn compile_plan(request: SearchRequest) -> Result<Plan, SearchError> {
    let root = PathBuf::from(&request.root);
    if !root.is_absolute() || !root.is_dir() {
        return Err(SearchError::new("invalidRoot", "The workspace folder is not available."));
    }
    if request.pattern.is_empty() {
        return Err(SearchError::new("invalidPattern", "Search query is empty."));
    }
    let source = if request.is_regex {
        request.pattern.clone()
    } else {
        regex::escape(&request.pattern)
    };
    let matcher = RegexBuilder::new(&source)
        .multi_line(true)
        .case_insensitive(!request.case_sensitive)
        .size_limit(64 * 1024 * 1024)
        .build()
        .map_err(|e| SearchError::new("invalidPattern", e.to_string()))?;
    Ok(Plan {
        entries: Arc::new(EntryPolicy {
            root,
            use_ignore_files: request.use_ignore_files,
            skip_names: lower_set(request.skip_names),
            skip_dir_names: lower_set(request.skip_dir_names),
            exclude: compile_path_set(&request.exclude)?,
        }),
        matcher,
        whole_word: request.whole_word,
        include: compile_path_set(&request.include)?,
        skip_extensions: lower_set(request.skip_extensions),
        max_file_bytes: request.max_file_bytes,
        max_matches: request.max_matches.max(1),
    })
}

/// True when `rel` or one of its parent folders matches the set.
fn matches_path_or_parent(set: &RegexSet, rel: &str) -> bool {
    let mut candidate = rel;
    loop {
        if set.is_match(candidate) {
            return true;
        }
        match candidate.rfind('/') {
            Some(index) => candidate = &candidate[..index],
            None => return false,
        }
    }
}

fn relative_path(root: &Path, path: &Path) -> Option<String> {
    let rel = path.strip_prefix(root).ok()?;
    let text = rel.to_string_lossy();
    Some(if std::path::MAIN_SEPARATOR == '\\' {
        text.replace('\\', "/")
    } else {
        text.into_owned()
    })
}

fn extension_of(name: &str) -> Option<String> {
    let dot = name.rfind('.')?;
    (dot > 0).then(|| name[dot + 1..].to_lowercase())
}

fn utf16_len(text: &str) -> u64 {
    if text.is_ascii() {
        text.len() as u64
    } else {
        text.encode_utf16().count() as u64
    }
}

fn is_word_char(c: char) -> bool {
    c.is_alphanumeric() || c == '_'
}

/// Same rule as the editor: a side needs a boundary only when the match
/// starts (or ends) with a word character there. Empty matches never count.
fn is_whole_word(text: &str, start: usize, end: usize) -> bool {
    if start == end {
        return false;
    }
    let first = text[start..].chars().next();
    let last = text[..end].chars().next_back();
    let before = text[..start].chars().next_back();
    let after = text[end..].chars().next();
    let glued_before = first.is_some_and(is_word_char) && before.is_some_and(is_word_char);
    let glued_after = last.is_some_and(is_word_char) && after.is_some_and(is_word_char);
    !glued_before && !glued_after
}

fn floor_char_boundary(text: &str, mut index: usize) -> usize {
    while index > 0 && !text.is_char_boundary(index) {
        index -= 1;
    }
    index
}

fn ceil_char_boundary(text: &str, mut index: usize) -> usize {
    while index < text.len() && !text.is_char_boundary(index) {
        index += 1;
    }
    index
}

/// Find matches in BOM-stripped, LF-normalised text, at most `limit`.
fn search_text(text: &str, matcher: &Regex, whole_word: bool, limit: usize) -> Vec<SearchMatch> {
    let mut out = Vec::new();
    if limit == 0 {
        return out;
    }
    // Cursor state, advanced monotonically from one match start to the next.
    let mut scan_byte = 0usize;
    let mut scan_utf16 = 0u64;
    let mut line_no = 1u32;
    let mut line_start_byte = 0usize;
    let mut line_start_utf16 = 0u64;
    for found in matcher.find_iter(text) {
        let (start, end) = (found.start(), found.end());
        if whole_word && !is_whole_word(text, start, end) {
            continue;
        }
        let segment = &text[scan_byte..start];
        let mut last = 0usize;
        for newline in memchr::memchr_iter(b'\n', segment.as_bytes()) {
            scan_utf16 += utf16_len(&segment[last..=newline]);
            line_no += 1;
            line_start_byte = scan_byte + newline + 1;
            line_start_utf16 = scan_utf16;
            last = newline + 1;
        }
        scan_utf16 += utf16_len(&segment[last..]);
        scan_byte = start;

        let line_end = memchr::memchr(b'\n', &text.as_bytes()[start..])
            .map(|offset| start + offset)
            .unwrap_or(text.len());
        let from = scan_utf16;
        let length = utf16_len(found.as_str());
        let (line_text, line_text_start) = if line_end - line_start_byte <= MAX_LINE_TEXT_BYTES {
            (text[line_start_byte..line_end].to_string(), 0u32)
        } else {
            let window_start =
                floor_char_boundary(text, start.saturating_sub(LINE_WINDOW_BEFORE_BYTES).max(line_start_byte));
            let window_end =
                ceil_char_boundary(text, (end.max(start) + LINE_WINDOW_AFTER_BYTES).min(line_end));
            let window_start_utf16 = from - utf16_len(&text[window_start..start]);
            (
                text[window_start..window_end].to_string(),
                (window_start_utf16 - line_start_utf16) as u32,
            )
        };
        out.push(SearchMatch {
            line: line_no,
            column: (from - line_start_utf16 + 1) as u32,
            length: length as u32,
            from,
            to: from + length,
            line_text,
            line_text_start,
        });
        if out.len() >= limit {
            break;
        }
    }
    out
}

/// Strip a UTF-8 BOM and turn CRLF / CR line endings into LF, as the editor does.
fn normalize_text(bytes: &[u8]) -> Cow<'_, str> {
    let bytes = bytes.strip_prefix(b"\xEF\xBB\xBF").unwrap_or(bytes);
    let text = String::from_utf8_lossy(bytes);
    if memchr::memchr(b'\r', text.as_bytes()).is_none() {
        return text;
    }
    Cow::Owned(text.replace("\r\n", "\n").replace('\r', "\n"))
}

#[derive(Default)]
struct Counters {
    scanned: AtomicU64,
    skipped_large: AtomicU64,
    skipped_binary: AtomicU64,
    unreadable: AtomicU64,
    total_matches: AtomicUsize,
    truncated: AtomicBool,
}

impl Counters {
    /// Claim up to `wanted` matches of the global budget; returns the number granted.
    fn claim(&self, wanted: usize, max: usize) -> usize {
        let mut current = self.total_matches.load(Ordering::Relaxed);
        loop {
            let granted = wanted.min(max.saturating_sub(current));
            if granted == 0 {
                return 0;
            }
            match self.total_matches.compare_exchange_weak(
                current,
                current + granted,
                Ordering::Relaxed,
                Ordering::Relaxed,
            ) {
                Ok(_) => return granted,
                Err(actual) => current = actual,
            }
        }
    }
}

enum FileOutcome {
    Skipped,
    Scanned(Option<FileResult>),
}

fn search_file(plan: &Plan, counters: &Counters, path: &Path, rel: &str) -> FileOutcome {
    if let Some(include) = &plan.include {
        if !matches_path_or_parent(include, rel) {
            return FileOutcome::Skipped;
        }
    }
    if let Some(exclude) = &plan.entries.exclude {
        if matches_path_or_parent(exclude, rel) {
            return FileOutcome::Skipped;
        }
    }
    let name = rel.rsplit('/').next().unwrap_or(rel);
    if extension_of(name).is_some_and(|ext| plan.skip_extensions.contains(&ext)) {
        counters.skipped_binary.fetch_add(1, Ordering::Relaxed);
        return FileOutcome::Skipped;
    }
    match fs::metadata(path) {
        Ok(meta) if meta.len() > plan.max_file_bytes => {
            counters.skipped_large.fetch_add(1, Ordering::Relaxed);
            return FileOutcome::Skipped;
        }
        Ok(_) => {}
        Err(_) => {
            counters.unreadable.fetch_add(1, Ordering::Relaxed);
            return FileOutcome::Skipped;
        }
    }
    let bytes = match fs::read(path) {
        Ok(bytes) => bytes,
        Err(_) => {
            counters.unreadable.fetch_add(1, Ordering::Relaxed);
            return FileOutcome::Skipped;
        }
    };
    if memchr::memchr(0, &bytes).is_some() {
        counters.skipped_binary.fetch_add(1, Ordering::Relaxed);
        return FileOutcome::Skipped;
    }
    counters.scanned.fetch_add(1, Ordering::Relaxed);
    let text = normalize_text(&bytes);
    let remaining = plan
        .max_matches
        .saturating_sub(counters.total_matches.load(Ordering::Relaxed));
    if remaining == 0 {
        // The budget is spent: only report "limit reached" if more matches exist.
        if !search_text(&text, &plan.matcher, plan.whole_word, 1).is_empty() {
            counters.truncated.store(true, Ordering::Relaxed);
        }
        return FileOutcome::Scanned(None);
    }
    // Ask for one more than allowed so hitting the cap is detectable.
    let mut matches = search_text(&text, &plan.matcher, plan.whole_word, remaining.saturating_add(1));
    if matches.is_empty() {
        return FileOutcome::Scanned(None);
    }
    let granted = counters.claim(matches.len(), plan.max_matches);
    if granted < matches.len() {
        counters.truncated.store(true, Ordering::Relaxed);
        matches.truncate(granted);
    }
    if matches.is_empty() {
        return FileOutcome::Scanned(None);
    }
    FileOutcome::Scanned(Some(FileResult {
        path: path.to_string_lossy().into_owned(),
        matches,
    }))
}

/// Walk and search. `publish` receives batches; returning false cancels.
fn run_search(
    plan: Plan,
    cancelled: &AtomicBool,
    publish: &mut (dyn FnMut(SearchEvent) -> bool + Send),
) -> SearchSummary {
    let started = Instant::now();
    let plan = Arc::new(plan);
    let counters = Arc::new(Counters::default());
    let (sender, receiver) = mpsc::channel::<FileResult>();

    let walker = build_walker(plan.entries.clone());

    std::thread::scope(|scope| {
        let counters_for_publisher = counters.clone();
        let publisher = scope.spawn(move || {
            let mut pending: Vec<FileResult> = Vec::new();
            let mut last_publish = Instant::now();
            let mut sent_any = false;
            let mut keep_going = true;
            loop {
                let next = receiver.recv_timeout(PUBLISH_INTERVAL);
                let disconnected = matches!(next, Err(mpsc::RecvTimeoutError::Disconnected));
                if let Ok(result) = next {
                    pending.push(result);
                }
                let due = !sent_any || last_publish.elapsed() >= PUBLISH_INTERVAL;
                if keep_going && (due || disconnected) {
                    if !pending.is_empty() {
                        keep_going = publish(SearchEvent::Files {
                            results: std::mem::take(&mut pending),
                        });
                        sent_any = true;
                    }
                    if keep_going {
                        keep_going = publish(SearchEvent::Progress {
                            scanned: counters_for_publisher.scanned.load(Ordering::Relaxed),
                        });
                    }
                    last_publish = Instant::now();
                }
                if disconnected {
                    return keep_going;
                }
            }
        });

        walker.run(|| {
            let plan = plan.clone();
            let counters = counters.clone();
            let sender = sender.clone();
            Box::new(move |entry| {
                if cancelled.load(Ordering::Relaxed) || counters.truncated.load(Ordering::Relaxed) {
                    return WalkState::Quit;
                }
                let Ok(entry) = entry else {
                    return WalkState::Continue;
                };
                if !entry.file_type().is_some_and(|t| t.is_file()) {
                    return WalkState::Continue;
                }
                let Some(rel) = relative_path(&plan.entries.root, entry.path()) else {
                    return WalkState::Continue;
                };
                if let FileOutcome::Scanned(Some(result)) =
                    search_file(&plan, &counters, entry.path(), &rel)
                {
                    if sender.send(result).is_err() {
                        return WalkState::Quit;
                    }
                }
                WalkState::Continue
            })
        });
        drop(sender);
        if !publisher.join().unwrap_or(false) {
            cancelled.store(true, Ordering::Relaxed);
        }
    });

    SearchSummary {
        scanned_files: counters.scanned.load(Ordering::Relaxed),
        skipped_large: counters.skipped_large.load(Ordering::Relaxed),
        skipped_binary: counters.skipped_binary.load(Ordering::Relaxed),
        unreadable_files: counters.unreadable.load(Ordering::Relaxed),
        total_matches: counters.total_matches.load(Ordering::Relaxed) as u64,
        truncated: counters.truncated.load(Ordering::Relaxed),
        cancelled: cancelled.load(Ordering::Relaxed),
        elapsed_ms: started.elapsed().as_millis() as u64,
    }
}

// ---------------------------------------------------------------------------
// File listing for the Quick Open / Find in Project catalog
// ---------------------------------------------------------------------------

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ListRequest {
    root: String,
    use_ignore_files: bool,
    #[serde(default)]
    skip_names: Vec<String>,
    #[serde(default)]
    skip_dir_names: Vec<String>,
    /// Lowercase extensions (no dot) left out of the listing.
    #[serde(default)]
    skip_extensions: Vec<String>,
    max_entries: usize,
}

/// An ignore file met during the walk, so the front end can apply the same
/// rules to files created later (watcher events).
#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct IgnoreFile {
    /// Workspace-relative folder the rules apply to ("" for the root).
    base: String,
    /// `exclude` (`.git/info/exclude`), `.gitignore` or `.ignore`.
    name: String,
    content: String,
}

#[derive(Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ListResult {
    paths: Vec<String>,
    /// Folders that could not be read.
    partial_errors: Vec<String>,
    ignore_files: Vec<IgnoreFile>,
    truncated: bool,
    cancelled: bool,
    elapsed_ms: u64,
}

const IGNORE_FILE_NAMES: [&str; 2] = [".gitignore", ".ignore"];
const MAX_IGNORE_FILE_BYTES: u64 = 1024 * 1024;

enum ListItem {
    Path(String),
    Error(String),
    Ignore(IgnoreFile),
}

/// Unreadable-folder errors carry the folder path; other walk errors (bad
/// ignore-file lines and the like) are not folder failures.
fn error_folder(error: &ignore::Error) -> Option<PathBuf> {
    match error {
        ignore::Error::WithPath { path, err } if matches!(**err, ignore::Error::Io(_)) => {
            Some(path.clone())
        }
        ignore::Error::WithDepth { err, .. } => error_folder(err),
        _ => None,
    }
}

fn read_ignore_file(path: &Path) -> Option<String> {
    let meta = fs::metadata(path).ok()?;
    if !meta.is_file() || meta.len() > MAX_IGNORE_FILE_BYTES {
        return None;
    }
    fs::read(path).ok().map(|bytes| String::from_utf8_lossy(&bytes).into_owned())
}

fn run_listing(request: ListRequest, cancelled: &AtomicBool) -> Result<ListResult, SearchError> {
    let started = Instant::now();
    let root = PathBuf::from(&request.root);
    if !root.is_absolute() || !root.is_dir() {
        return Err(SearchError::new("invalidRoot", "The workspace folder is not available."));
    }
    let use_ignore = request.use_ignore_files;
    let policy = Arc::new(EntryPolicy {
        root: root.clone(),
        use_ignore_files: use_ignore,
        skip_names: lower_set(request.skip_names),
        skip_dir_names: lower_set(request.skip_dir_names),
        exclude: None,
    });
    let skip_extensions = Arc::new(lower_set(request.skip_extensions));
    let max_entries = request.max_entries.max(1);
    let count = Arc::new(AtomicUsize::new(0));
    let truncated = Arc::new(AtomicBool::new(false));
    let (sender, receiver) = mpsc::channel::<ListItem>();

    let mut result = ListResult::default();
    if use_ignore {
        if let Some(content) = read_ignore_file(&root.join(".git").join("info").join("exclude")) {
            result.ignore_files.push(IgnoreFile {
                base: String::new(),
                name: "exclude".into(),
                content,
            });
        }
    }

    build_walker(policy.clone()).run(|| {
        let policy = policy.clone();
        let skip_extensions = skip_extensions.clone();
        let count = count.clone();
        let truncated = truncated.clone();
        let sender = sender.clone();
        Box::new(move |entry| {
            if cancelled.load(Ordering::Relaxed) || truncated.load(Ordering::Relaxed) {
                return WalkState::Quit;
            }
            let entry = match entry {
                Ok(entry) => entry,
                Err(error) => {
                    if let Some(folder) = error_folder(&error) {
                        let _ = sender.send(ListItem::Error(folder.to_string_lossy().into_owned()));
                    }
                    return WalkState::Continue;
                }
            };
            if !entry.file_type().is_some_and(|t| t.is_file()) {
                return WalkState::Continue;
            }
            let name = entry.file_name().to_string_lossy();
            if extension_of(&name).is_some_and(|ext| skip_extensions.contains(&ext)) {
                return WalkState::Continue;
            }
            if use_ignore && IGNORE_FILE_NAMES.contains(&name.as_ref()) {
                if let (Some(content), Some(rel)) = (
                    read_ignore_file(entry.path()),
                    relative_path(&policy.root, entry.path()),
                ) {
                    let base = rel.rsplit_once('/').map(|(dir, _)| dir.to_string()).unwrap_or_default();
                    let _ = sender.send(ListItem::Ignore(IgnoreFile {
                        base,
                        name: name.to_string(),
                        content,
                    }));
                }
            }
            if count.fetch_add(1, Ordering::Relaxed) >= max_entries {
                truncated.store(true, Ordering::Relaxed);
                return WalkState::Quit;
            }
            if sender
                .send(ListItem::Path(entry.path().to_string_lossy().into_owned()))
                .is_err()
            {
                return WalkState::Quit;
            }
            WalkState::Continue
        })
    });
    drop(sender);
    for item in receiver {
        match item {
            ListItem::Path(path) => result.paths.push(path),
            ListItem::Error(path) => result.partial_errors.push(path),
            ListItem::Ignore(file) => result.ignore_files.push(file),
        }
    }
    result.truncated = truncated.load(Ordering::Relaxed);
    result.cancelled = cancelled.load(Ordering::Relaxed);
    result.elapsed_ms = started.elapsed().as_millis() as u64;
    Ok(result)
}

#[tauri::command]
pub async fn workspace_list_files(
    state: State<'_, WorkspaceSearchState>,
    job_id: u64,
    request: ListRequest,
) -> Result<ListResult, SearchError> {
    let state = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let cancelled = Arc::new(AtomicBool::new(false));
        state
            .0
            .lock()
            .map_err(|e| SearchError::new("failed", e.to_string()))?
            .insert(job_id, cancelled.clone());
        let result = run_listing(request, &cancelled);
        if let Ok(mut jobs) = state.0.lock() {
            jobs.remove(&job_id);
        }
        result
    })
    .await
    .map_err(|e| SearchError::new("failed", e.to_string()))?
}

#[tauri::command]
pub async fn workspace_search(
    state: State<'_, WorkspaceSearchState>,
    search_id: u64,
    request: SearchRequest,
    on_event: Channel<SearchEvent>,
) -> Result<SearchSummary, SearchError> {
    let state = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let plan = compile_plan(request)?;
        let cancelled = Arc::new(AtomicBool::new(false));
        state
            .0
            .lock()
            .map_err(|e| SearchError::new("failed", e.to_string()))?
            .insert(search_id, cancelled.clone());
        let summary = run_search(plan, &cancelled, &mut |event| on_event.send(event).is_ok());
        if let Ok(mut searches) = state.0.lock() {
            searches.remove(&search_id);
        }
        Ok(summary)
    })
    .await
    .map_err(|e| SearchError::new("failed", e.to_string()))?
}

#[tauri::command]
pub fn workspace_search_cancel(state: State<'_, WorkspaceSearchState>, search_id: u64) {
    if let Ok(searches) = state.0.lock() {
        if let Some(cancelled) = searches.get(&search_id) {
            cancelled.store(true, Ordering::Relaxed);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Temp(PathBuf);
    impl Temp {
        fn new() -> Self {
            static NEXT: AtomicU64 = AtomicU64::new(0);
            let path = std::env::temp_dir().join(format!(
                "spec-ops-search-{}-{}",
                std::process::id(),
                NEXT.fetch_add(1, Ordering::Relaxed)
            ));
            fs::create_dir_all(&path).unwrap();
            Self(path)
        }
        fn write(&self, rel: &str, content: impl AsRef<[u8]>) {
            let path = self.0.join(rel);
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            fs::write(path, content).unwrap();
        }
    }
    impl Drop for Temp {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    fn request(root: &Path, pattern: &str) -> SearchRequest {
        SearchRequest {
            root: root.to_string_lossy().into_owned(),
            pattern: pattern.into(),
            is_regex: false,
            case_sensitive: false,
            whole_word: false,
            include: vec![],
            exclude: vec![],
            use_ignore_files: true,
            skip_names: vec![".git".into()],
            skip_dir_names: vec!["node_modules".into()],
            skip_extensions: vec!["png".into()],
            max_file_bytes: 4 * 1024 * 1024,
            max_matches: 10_000,
        }
    }

    fn run(request: SearchRequest) -> (Vec<FileResult>, SearchSummary) {
        let plan = compile_plan(request).expect("plan");
        let mut results = Vec::new();
        let summary = run_search(plan, &AtomicBool::new(false), &mut |event| {
            if let SearchEvent::Files { results: batch } = event {
                results.extend(batch);
            }
            true
        });
        results.sort_by(|a, b| a.path.cmp(&b.path));
        (results, summary)
    }

    fn rel_paths(temp: &Temp, results: &[FileResult]) -> Vec<String> {
        results
            .iter()
            .map(|r| relative_path(&temp.0, Path::new(&r.path)).unwrap())
            .collect()
    }

    #[test]
    fn reports_editor_coordinates_in_utf16() {
        let matcher = Regex::new("(?mi)needle").unwrap();
        let text = "первая строка\n😀 x NEEDLE y needle\n";
        let matches = search_text(text, &matcher, false, 10);
        assert_eq!(matches.len(), 2);
        // "😀" is two UTF-16 units, so "NEEDLE" starts at column 6.
        assert_eq!((matches[0].line, matches[0].column, matches[0].length), (2, 6, 6));
        let line_start = "первая строка\n".encode_utf16().count() as u64;
        assert_eq!(matches[0].from, line_start + 5);
        assert_eq!(matches[0].to, line_start + 11);
        assert_eq!(matches[1].column, 15);
        assert_eq!(matches[0].line_text, "😀 x NEEDLE y needle");
    }

    #[test]
    fn whole_word_follows_unicode_word_rules() {
        let matcher = Regex::new("(?mi)слово").unwrap();
        let found = search_text("слово словарь пред_слово слово.", &matcher, true, 10);
        assert_eq!(found.iter().map(|m| m.column).collect::<Vec<_>>(), vec![1, 26]);
        let punct = Regex::new(&format!("(?m){}", regex::escape("foo("))).unwrap();
        let found = search_text("foo() xfoo() foo (", &punct, true, 10);
        assert_eq!(found.iter().map(|m| m.column).collect::<Vec<_>>(), vec![1]);
    }

    #[test]
    fn long_lines_are_windowed_around_the_match() {
        let matcher = Regex::new("(?m)needle").unwrap();
        let text = format!("{}needle{}", "x".repeat(5_000), "y".repeat(5_000));
        let found = search_text(&text, &matcher, false, 10);
        assert_eq!(found[0].column, 5_001);
        assert!(found[0].line_text.len() < 1_000);
        let offset = (found[0].column - 1 - found[0].line_text_start) as usize;
        assert_eq!(&found[0].line_text[offset..offset + 6], "needle");
    }

    #[test]
    fn normalizes_bom_and_line_endings() {
        let text = normalize_text(b"\xEF\xBB\xBFa\r\nb\rc");
        assert_eq!(text, "a\nb\nc");
    }

    #[test]
    fn walks_with_gitignore_skips_and_binary_detection() {
        let temp = Temp::new();
        temp.write(".gitignore", "Library/\n*.log\n");
        temp.write("src/a.ts", "const needle = 1;\n");
        temp.write(".github/ci.yml", "run: needle\n");
        temp.write("Library/cache.txt", "needle\n");
        temp.write("debug.log", "needle\n");
        temp.write("node_modules/x/index.js", "needle\n");
        temp.write(".git/config", "needle\n");
        temp.write("image.png", "needle");
        temp.write("blob.bin", b"needle\0\x01");
        let (results, summary) = run(request(&temp.0, "needle"));
        assert_eq!(rel_paths(&temp, &results), vec![".github/ci.yml", "src/a.ts"]);
        assert_eq!(summary.skipped_binary, 2);
        assert_eq!(summary.total_matches, 2);

        let mut all = request(&temp.0, "needle");
        all.use_ignore_files = false;
        let (results, _) = run(all);
        assert_eq!(
            rel_paths(&temp, &results),
            vec![".github/ci.yml", "Library/cache.txt", "debug.log", "src/a.ts"]
        );
    }

    #[test]
    fn applies_include_and_exclude_patterns() {
        let temp = Temp::new();
        temp.write("src/a.ts", "needle");
        temp.write("src/a.test.ts", "needle");
        temp.write("vendor/b.ts", "needle");
        temp.write("docs/c.md", "needle");
        let mut req = request(&temp.0, "needle");
        req.include = vec![r"^(?:.*/)?[^/]*\.ts$".into()];
        req.exclude = vec![r"^(?:.*/)?[^/]*\.test\.ts$".into(), r"^(?:.*/)?vendor$".into()];
        let (results, _) = run(req);
        assert_eq!(rel_paths(&temp, &results), vec!["src/a.ts"]);
    }

    #[test]
    fn stops_at_the_match_budget() {
        let temp = Temp::new();
        for n in 0..5 {
            temp.write(&format!("f{n}.txt"), "x ".repeat(100));
        }
        let mut req = request(&temp.0, "x");
        req.max_matches = 150;
        let (results, summary) = run(req);
        let total: usize = results.iter().map(|r| r.matches.len()).sum();
        assert_eq!(total, 150);
        assert!(summary.truncated);
    }

    #[test]
    fn skips_files_over_the_size_cap() {
        let temp = Temp::new();
        temp.write("big.txt", "needle ".repeat(100));
        let mut req = request(&temp.0, "needle");
        req.max_file_bytes = 10;
        let (results, summary) = run(req);
        assert!(results.is_empty());
        assert_eq!(summary.skipped_large, 1);
    }

    #[test]
    fn rejects_patterns_the_engine_cannot_compile() {
        let temp = Temp::new();
        let mut req = request(&temp.0, "(?<=a)b");
        req.is_regex = true;
        assert_eq!(compile_plan(req).err().map(|e| e.kind), Some("invalidPattern"));
    }

    #[test]
    fn compiles_patterns_the_front_end_generates() {
        // Translated JavaScript regex pieces and include/exclude glob sources.
        for source in [
            r"[0-9A-Za-z_]+(?-u:\b)[0-9][^0-9][^0-9A-Za-z_](?-u:\B)",
            r"[0-9A-Za-z_.-]+@[0-9]",
            r"\x{1F600}\x00[\x08]",
            r"(?<year>[0-9]{4})",
            r"\p{L}+\s*",
            r"^(?:.*/)?[^/]*\.ts$",
            r"^(?:.*/)?(?:a|b)/x$",
            r"^src/(?:.*/)?[^/]*\.(?:ts|TSX)$",
        ] {
            assert!(Regex::new(source).is_ok(), "{source}");
        }
        let ascii_word = Regex::new(r"(?-u:\b)[0-9A-Za-z_]+(?-u:\b)").unwrap();
        // ASCII classes, like JavaScript: Cyrillic letters are not word characters.
        assert_eq!(ascii_word.find("слово abc").map(|m| m.as_str()), Some("abc"));
    }

    /// `SEARCH_BENCH_ROOT=/path SEARCH_BENCH_QUERY=text cargo test --release
    /// --lib bench_search -- --ignored --nocapture`
    #[test]
    #[ignore]
    fn bench_search() {
        let root = std::env::var("SEARCH_BENCH_ROOT").expect("SEARCH_BENCH_ROOT");
        let query = std::env::var("SEARCH_BENCH_QUERY").unwrap_or_else(|_| "TODO".into());
        let mut req = request(Path::new(&root), &query);
        req.skip_names = vec![".git".into(), ".svelte-kit".into()];
        req.skip_dir_names = vec!["node_modules".into(), "target".into(), "dist".into(), "build".into()];
        for _ in 0..3 {
            let (results, summary) = run(request_clone(&req));
            println!(
                "{} files scanned, {} matches in {} files, {} ms",
                summary.scanned_files,
                summary.total_matches,
                results.len(),
                summary.elapsed_ms
            );
        }
    }

    fn request_clone(req: &SearchRequest) -> SearchRequest {
        SearchRequest {
            root: req.root.clone(),
            pattern: req.pattern.clone(),
            is_regex: req.is_regex,
            case_sensitive: req.case_sensitive,
            whole_word: req.whole_word,
            include: req.include.clone(),
            exclude: req.exclude.clone(),
            use_ignore_files: req.use_ignore_files,
            skip_names: req.skip_names.clone(),
            skip_dir_names: req.skip_dir_names.clone(),
            skip_extensions: req.skip_extensions.clone(),
            max_file_bytes: req.max_file_bytes,
            max_matches: req.max_matches,
        }
    }

    #[test]
    fn serializes_the_shapes_the_front_end_reads() {
        let request: SearchRequest = serde_json::from_value(serde_json::json!({
            "root": "/ws", "pattern": "x", "isRegex": false, "caseSensitive": true,
            "wholeWord": false, "include": [], "exclude": [], "useIgnoreFiles": true,
            "skipNames": [".git"], "skipDirNames": ["node_modules"], "skipExtensions": ["png"],
            "maxFileBytes": 10, "maxMatches": 5
        }))
        .unwrap();
        assert!(request.case_sensitive && request.use_ignore_files);
        let event = SearchEvent::Files {
            results: vec![FileResult {
                path: "/ws/a.ts".into(),
                matches: search_text("a needle", &Regex::new("needle").unwrap(), false, 1),
            }],
        };
        assert_eq!(
            serde_json::to_value(&event).unwrap(),
            serde_json::json!({ "kind": "files", "results": [{ "path": "/ws/a.ts", "matches": [{
                "line": 1, "column": 3, "length": 6, "from": 2, "to": 8,
                "lineText": "a needle", "lineTextStart": 0
            }] }] })
        );
        assert_eq!(
            serde_json::to_value(SearchEvent::Progress { scanned: 4 }).unwrap(),
            serde_json::json!({ "kind": "progress", "scanned": 4 })
        );
        let summary = serde_json::to_value(SearchSummary::default()).unwrap();
        for key in ["scannedFiles", "skippedLarge", "skippedBinary", "unreadableFiles", "totalMatches", "truncated", "cancelled", "elapsedMs"] {
            assert!(summary.get(key).is_some(), "{key}");
        }
        assert_eq!(
            serde_json::to_value(SearchError::new("invalidPattern", "bad")).unwrap(),
            serde_json::json!({ "kind": "invalidPattern", "message": "bad" })
        );
    }

    fn list_request(root: &Path) -> ListRequest {
        ListRequest {
            root: root.to_string_lossy().into_owned(),
            use_ignore_files: true,
            skip_names: vec![".git".into(), ".ds_store".into()],
            skip_dir_names: vec!["node_modules".into()],
            skip_extensions: vec!["zip".into()],
            max_entries: 100_000,
        }
    }

    #[test]
    fn lists_catalog_files_with_ignore_files_for_later_checks() {
        let temp = Temp::new();
        temp.write(".gitignore", "Library/\n*.log\n");
        temp.write(".git/info/exclude", "secret.txt\n");
        temp.write(".git/config", "x");
        temp.write(".github/workflows/ci.yml", "x");
        temp.write("Assets/Player.cs", "x");
        temp.write("Assets/logo.png", "x");
        temp.write("Assets/pack.zip", "x");
        temp.write("Library/cache.txt", "x");
        temp.write("debug.log", "x");
        temp.write("secret.txt", "x");
        temp.write("pkg/.ignore", "out/\n");
        temp.write("pkg/out/x.ts", "x");
        temp.write("node_modules/a/index.js", "x");
        temp.write(".DS_Store", "x");
        let result = run_listing(list_request(&temp.0), &AtomicBool::new(false)).unwrap();
        let mut paths: Vec<String> = result
            .paths
            .iter()
            .map(|p| relative_path(&temp.0, Path::new(p)).unwrap())
            .collect();
        paths.sort();
        assert_eq!(
            paths,
            vec![
                ".github/workflows/ci.yml",
                ".gitignore",
                "Assets/Player.cs",
                "Assets/logo.png",
                "pkg/.ignore",
            ]
        );
        let mut ignore: Vec<(String, String)> = result
            .ignore_files
            .iter()
            .map(|f| (f.base.clone(), f.name.clone()))
            .collect();
        ignore.sort();
        assert_eq!(
            ignore,
            vec![
                (String::new(), ".gitignore".to_string()),
                (String::new(), "exclude".to_string()),
                ("pkg".to_string(), ".ignore".to_string()),
            ]
        );
        assert!(!result.truncated);

        let mut all = list_request(&temp.0);
        all.use_ignore_files = false;
        let result = run_listing(all, &AtomicBool::new(false)).unwrap();
        assert_eq!(result.paths.len(), 9);
        assert!(result.ignore_files.is_empty());
    }

    #[test]
    fn listing_stops_at_the_entry_cap_and_on_cancel() {
        let temp = Temp::new();
        for n in 0..20 {
            temp.write(&format!("f{n}.txt"), "x");
        }
        let mut req = list_request(&temp.0);
        req.max_entries = 5;
        let result = run_listing(req, &AtomicBool::new(false)).unwrap();
        assert!(result.truncated);
        assert!(result.paths.len() <= 5);
        let cancelled = run_listing(list_request(&temp.0), &AtomicBool::new(true)).unwrap();
        assert!(cancelled.cancelled);
        assert!(cancelled.paths.is_empty());
        assert_eq!(
            run_listing(ListRequest { root: "relative".into(), ..list_request(&temp.0) }, &AtomicBool::new(false))
                .err()
                .map(|e| e.kind),
            Some("invalidRoot")
        );
    }

    #[test]
    fn serializes_listing_results() {
        let value = serde_json::to_value(ListResult {
            paths: vec!["/ws/a.ts".into()],
            partial_errors: vec!["/ws/locked".into()],
            ignore_files: vec![IgnoreFile { base: String::new(), name: ".gitignore".into(), content: "x".into() }],
            ..ListResult::default()
        })
        .unwrap();
        assert_eq!(value["paths"][0], "/ws/a.ts");
        assert_eq!(value["partialErrors"][0], "/ws/locked");
        assert_eq!(value["ignoreFiles"][0]["name"], ".gitignore");
        for key in ["truncated", "cancelled", "elapsedMs"] {
            assert!(value.get(key).is_some(), "{key}");
        }
    }

    /// `SEARCH_BENCH_ROOT=/path cargo test --release --lib bench_listing -- --ignored --nocapture`
    #[test]
    #[ignore]
    fn bench_listing() {
        let root = std::env::var("SEARCH_BENCH_ROOT").expect("SEARCH_BENCH_ROOT");
        let mut req = list_request(Path::new(&root));
        req.skip_names = vec![".git".into(), ".svelte-kit".into(), ".idea".into(), ".vs".into()];
        req.skip_dir_names = vec!["node_modules".into(), "target".into(), "dist".into(), "build".into()];
        for _ in 0..3 {
            let result = run_listing(
                ListRequest { root: req.root.clone(), skip_names: req.skip_names.clone(), skip_dir_names: req.skip_dir_names.clone(), skip_extensions: req.skip_extensions.clone(), ..list_request(Path::new(&root)) },
                &AtomicBool::new(false),
            )
            .unwrap();
            println!("{} files, {} ignore files, {} ms", result.paths.len(), result.ignore_files.len(), result.elapsed_ms);
        }
    }

    #[test]
    fn cancellation_stops_the_walk() {
        let temp = Temp::new();
        temp.write("a.txt", "needle");
        let plan = compile_plan(request(&temp.0, "needle")).unwrap();
        let summary = run_search(plan, &AtomicBool::new(true), &mut |_| true);
        assert!(summary.cancelled);
        assert_eq!(summary.scanned_files, 0);
    }
}
