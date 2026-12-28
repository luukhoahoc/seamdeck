//! Parse and validate one `insight.json` document.
//!
//! Two layers: structural (serde: wrong types, missing fields, bad version and `null` are
//! errors, reported with a JSON pointer; unknown fields and a newer `version` are warnings, S5)
//! and semantic (the business rules below). The semantic layer reports every problem it finds,
//! not just the first one.

use std::collections::{HashMap, HashSet};
use std::path::Path;

use chrono::{DateTime, NaiveDate};
use serde_json::Value;
use url::Url;

use crate::diagnostic::Diagnostic;
use crate::model::{
    Affect, AffectStatus, ApprovalGate, ApprovalVia, Check, Delivery, Insight, OpenItemStatus,
    ReviewVerdict, SUPPORTED_VERSION, Status,
};

/// `^[A-Z][A-Z0-9]{1,5}$`
pub fn is_topic_id(s: &str) -> bool {
    let b = s.as_bytes();
    (2..=6).contains(&b.len())
        && b[0].is_ascii_uppercase()
        && b[1..]
            .iter()
            .all(|c| c.is_ascii_uppercase() || c.is_ascii_digit())
}

/// `^CHK-[A-Z][A-Z0-9]{1,5}-[0-9]{2,}$`. Returns the topic part.
pub fn check_id_topic(id: &str) -> Option<&str> {
    let rest = id.strip_prefix("CHK-")?;
    let (topic, num) = rest.rsplit_once('-')?;
    (is_topic_id(topic) && num.len() >= 2 && num.bytes().all(|c| c.is_ascii_digit()))
        .then_some(topic)
}

/// A document that has no errors, plus the warnings found while reading it.
#[derive(Debug, Clone, PartialEq)]
pub struct Parsed {
    pub insight: Insight,
    pub warnings: Vec<Diagnostic>,
}

/// Parse and validate a document. `Ok` means zero errors (it may still carry warnings).
/// `Err` lists every error, mixed with the warnings found so far; split them with
/// [`Diagnostic::is_error`].
pub fn validate_source(file: &Path, src: &str) -> Result<Parsed, Vec<Diagnostic>> {
    let Parsed {
        insight,
        mut warnings,
    } = parse_source(file, src)?;
    warnings.extend(validate_insight(file, &insight));
    if warnings.iter().any(Diagnostic::is_error) {
        Err(warnings)
    } else {
        Ok(Parsed { insight, warnings })
    }
}

/// Structural layer only: JSON syntax, version, shape, `null`. Lenient on unknown fields (S5):
/// they are ignored and reported as `unknown-field` warnings.
pub fn parse_source(file: &Path, src: &str) -> Result<Parsed, Vec<Diagnostic>> {
    let value: Value = serde_json::from_str(src).map_err(|e| {
        vec![Diagnostic::new(
            file,
            "",
            "json",
            format!(
                "invalid JSON at line {}, column {}: {e}",
                e.line(),
                e.column()
            ),
        )]
    })?;

    let mut warnings = Vec::new();
    if let Some(v) = value.get("version") {
        match classify_version(v) {
            Version::Current => {}
            Version::Newer => warnings.push(Diagnostic::warning(
                file,
                "/version",
                "newer-version",
                format!(
                    "version {v} is newer than {SUPPORTED_VERSION}; reading the fields this build knows"
                ),
            )),
            Version::Invalid => {
                return Err(vec![Diagnostic::new(
                    file,
                    "/version",
                    "version",
                    format!("version must be an integer >= {SUPPORTED_VERSION}, got {v}"),
                )]);
            }
        }
    }

    // `serde_ignored` reports every key the types do not know, without failing the parse.
    let mut unknown: Vec<(String, String)> = Vec::new();
    let mut on_ignored = |p: serde_ignored::Path<'_>| {
        let key = match &p {
            serde_ignored::Path::Map { key, .. } => key.clone(),
            _ => String::from("?"),
        };
        unknown.push((ignored_pointer(&p), key));
    };
    let typed = serde_path_to_error::deserialize::<_, Insight>(serde_ignored::Deserializer::new(
        &value,
        &mut on_ignored,
    ));
    for (ptr, key) in &unknown {
        warnings.push(Diagnostic::warning(
            file,
            ptr.clone(),
            "unknown-field",
            format!(
                "unknown field `{key}` is ignored (not part of insight.json v{SUPPORTED_VERSION})"
            ),
        ));
    }
    let insight = match typed {
        Ok(i) => i,
        Err(e) => {
            warnings.push(Diagnostic::new(
                file,
                pointer_of(e.path()),
                "schema",
                e.inner().to_string(),
            ));
            return Err(warnings);
        }
    };

    // S9: an optional field is omitted, never `null`. Serde maps `null` to "absent" for
    // `Option`, so the raw value is checked. Unknown subtrees are skipped: they get a warning.
    let skip: HashSet<&str> = unknown.iter().map(|(p, _)| p.as_str()).collect();
    let mut nulls = Vec::new();
    find_nulls(&value, &mut String::new(), &skip, &mut nulls);
    if !nulls.is_empty() {
        warnings.extend(nulls.into_iter().map(|ptr| {
            Diagnostic::new(
                file,
                ptr,
                "null",
                "`null` is not allowed; omit the key instead",
            )
        }));
        return Err(warnings);
    }
    Ok(Parsed { insight, warnings })
}

enum Version {
    Current,
    Newer,
    Invalid,
}

/// S5: `< 1` and non-integers (floats, strings, `null`, ...) are invalid, `> 1` is newer.
fn classify_version(v: &Value) -> Version {
    let Value::Number(n) = v else {
        return Version::Invalid;
    };
    match (n.as_i64(), n.as_u64()) {
        (Some(i), _) if i < 1 => Version::Invalid,
        (Some(i), _) if i == SUPPORTED_VERSION as i64 => Version::Current,
        (Some(_), _) | (None, Some(_)) => Version::Newer,
        (None, None) => Version::Invalid,
    }
}

fn find_nulls(v: &Value, ptr: &mut String, skip: &HashSet<&str>, out: &mut Vec<String>) {
    if skip.contains(ptr.as_str()) {
        return;
    }
    let len = ptr.len();
    match v {
        Value::Null => out.push(ptr.clone()),
        Value::Object(map) => {
            for (k, child) in map {
                ptr.push('/');
                ptr.push_str(&escape_pointer(k));
                find_nulls(child, ptr, skip, out);
                ptr.truncate(len);
            }
        }
        Value::Array(items) => {
            for (i, child) in items.iter().enumerate() {
                ptr.push('/');
                ptr.push_str(&i.to_string());
                find_nulls(child, ptr, skip, out);
                ptr.truncate(len);
            }
        }
        _ => {}
    }
}

fn escape_pointer(key: &str) -> String {
    key.replace('~', "~0").replace('/', "~1")
}

fn ignored_pointer(path: &serde_ignored::Path<'_>) -> String {
    use serde_ignored::Path;
    match path {
        Path::Root => String::new(),
        Path::Seq { parent, index } => format!("{}/{index}", ignored_pointer(parent)),
        Path::Map { parent, key } => format!("{}/{}", ignored_pointer(parent), escape_pointer(key)),
        Path::Some { parent }
        | Path::NewtypeStruct { parent }
        | Path::NewtypeVariant { parent } => ignored_pointer(parent),
    }
}

fn pointer_of(path: &serde_path_to_error::Path) -> String {
    use serde_path_to_error::Segment;
    let mut out = String::new();
    for seg in path.iter() {
        out.push('/');
        match seg {
            Segment::Seq { index } => out.push_str(&index.to_string()),
            Segment::Map { key } => out.push_str(&escape_pointer(key)),
            Segment::Enum { variant } => out.push_str(variant),
            Segment::Unknown => out.push('?'),
        }
    }
    out
}

/// S2: an RFC 3339 date-time, or a calendar date `YYYY-MM-DD`.
pub fn is_timestamp_or_date(s: &str) -> bool {
    DateTime::parse_from_rfc3339(s).is_ok() || is_ymd_date(s)
}

fn is_ymd_date(s: &str) -> bool {
    let b = s.as_bytes();
    let shape = b.len() == 10
        && b.iter().enumerate().all(|(i, c)| {
            if i == 4 || i == 7 {
                *c == b'-'
            } else {
                c.is_ascii_digit()
            }
        });
    shape
        && NaiveDate::from_ymd_opt(
            s[..4].parse().unwrap_or(0),
            s[5..7].parse().unwrap_or(0),
            s[8..].parse().unwrap_or(0),
        )
        .is_some()
}

/// Semantic layer. All rules, all problems.
pub fn validate_insight(file: &Path, doc: &Insight) -> Vec<Diagnostic> {
    let mut d = Vec::new();
    let mut push = |ptr: String, rule: &'static str, msg: String| {
        d.push(Diagnostic::new(file, ptr, rule, msg));
    };

    if !is_topic_id(&doc.topic) {
        push(
            "/topic".into(),
            "BR-Q02",
            format!("topic `{}` must match ^[A-Z][A-Z0-9]{{1,5}}$", doc.topic),
        );
    }
    for (i, r) in doc.refs.iter().enumerate() {
        if r.trim().is_empty() {
            push(format!("/refs/{i}"), "refs", "empty ref".into());
        }
    }
    if doc.brief.goal.trim().is_empty() {
        push(
            "/brief/goal".into(),
            "brief",
            "goal must not be empty".into(),
        );
    }

    // Check ids: format, topic match, uniqueness.
    let mut first_seen: HashMap<&str, usize> = HashMap::new();
    for (i, c) in doc.checks.iter().enumerate() {
        match check_id_topic(&c.id) {
            None => push(
                format!("/checks/{i}/id"),
                "BR-Q01",
                format!("check id `{}` must match CHK-<TOPIC>-NN", c.id),
            ),
            Some(t) if t != doc.topic => push(
                format!("/checks/{i}/id"),
                "BR-Q01",
                format!(
                    "check id `{}` does not belong to topic `{}`",
                    c.id, doc.topic
                ),
            ),
            Some(_) => {}
        }
        if let Some(prev) = first_seen.insert(&c.id, i) {
            push(
                format!("/checks/{i}/id"),
                "BR-Q01",
                format!("duplicate check id `{}` (first at /checks/{prev})", c.id),
            );
        }
        validate_check(c, i, &mut push);
    }

    let known: HashMap<&str, &Check> = doc.checks.iter().map(|c| (c.id.as_str(), c)).collect();

    for (i, o) in doc.open_items.iter().enumerate() {
        if o.owner.trim().is_empty() {
            push(
                format!("/open_items/{i}/owner"),
                "BR-N06",
                "open item needs an owner".into(),
            );
        }
        if o.text.trim().is_empty() {
            push(
                format!("/open_items/{i}/text"),
                "BR-N06",
                "empty text".into(),
            );
        }
        if o.status == OpenItemStatus::Resolved
            && o.resolution.as_deref().is_none_or(|r| r.trim().is_empty())
        {
            push(
                format!("/open_items/{i}/resolution"),
                "BR-N06",
                format!("open item `{}` is resolved but has no resolution", o.id),
            );
        }
        for (j, b) in o.blocks.iter().flatten().enumerate() {
            match known.get(b.as_str()) {
                None => push(
                    format!("/open_items/{i}/blocks/{j}"),
                    "blocks",
                    format!("blocks `{b}` but no such check exists in this topic"),
                ),
                // BR-N05: a check blocked by an open item cannot be judged yet. Retired checks
                // are out of the active set, so a stale `blocks` on them is not an error.
                Some(c)
                    if o.status == OpenItemStatus::Open
                        && c.retired != Some(true)
                        && c.status != Status::NotVerified =>
                {
                    push(
                        format!("/open_items/{i}/blocks/{j}"),
                        "BR-N05",
                        format!(
                            "`{b}` is {} but open item `{}` blocks it; set it to not_verified or resolve the open item",
                            status_word(c.status),
                            o.id
                        ),
                    );
                }
                Some(_) => {}
            }
        }
    }

    for (i, dec) in doc.decisions.iter().enumerate() {
        if !is_timestamp_or_date(&dec.at) {
            push(
                format!("/decisions/{i}/at"),
                "time",
                format!(
                    "`{}` is not an RFC 3339 date-time or a YYYY-MM-DD date",
                    dec.at
                ),
            );
        }
        for (j, a) in dec.affects.iter().flatten().enumerate() {
            validate_affect(a, &format!("/decisions/{i}/affects/{j}"), &known, &mut push);
        }
    }
    for (i, flow) in doc.flows.iter().flatten().enumerate() {
        if flow.title.trim().is_empty() || flow.steps.is_empty() {
            push(
                format!("/flows/{i}"),
                "flow",
                "a flow needs a title and at least one step".into(),
            );
        }
        for (j, step) in flow.steps.iter().enumerate() {
            if step.image.as_deref().is_some_and(|u| !is_http_url(u)) {
                push(
                    format!("/flows/{i}/steps/{j}/image"),
                    "flow",
                    "image must be an http(s) URL".into(),
                );
            }
        }
    }
    if let Some(delivery) = &doc.delivery {
        validate_delivery(delivery, &known, &mut push);
    }
    if doc.language.is_some() {
        d.extend(writing_warnings(file, doc));
    }
    d
}

fn validate_affect(
    a: &Affect,
    at: &str,
    checks: &HashMap<&str, &Check>,
    push: &mut impl FnMut(String, &'static str, String),
) {
    if a.place.trim().is_empty() {
        push(
            format!("{at}/place"),
            "affects",
            "place must not be empty".into(),
        );
    }
    if a.status == AffectStatus::Synced
        && !a.check.as_deref().is_some_and(|c| checks.contains_key(c))
    {
        push(
            format!("{at}/check"),
            "affects",
            format!("`{}` is synced but names no check of this topic", a.place),
        );
    }
    if a.status == AffectStatus::NotAffected
        && a.reason.as_deref().is_none_or(|r| r.trim().is_empty())
    {
        push(
            format!("{at}/reason"),
            "affects",
            format!("`{}` is not_affected but gives no reason", a.place),
        );
    }
    for (k, g) in a.paths.iter().flatten().enumerate() {
        if let Some(why) = covers_glob_error(g) {
            push(format!("{at}/paths/{k}"), "BR-S01", format!("`{g}`: {why}"));
        }
    }
}

/// Shape only. Whether a step is done, or an approval still holds, is [`crate::delivery`]'s call:
/// a topic in the middle of its flow is a valid file.
fn validate_delivery(
    d: &Delivery,
    checks: &HashMap<&str, &Check>,
    push: &mut impl FnMut(String, &'static str, String),
) {
    let mut bad =
        |at: String, message: &str| push(format!("/delivery/{at}"), "delivery", message.into());
    let time = "not an RFC 3339 date-time or a YYYY-MM-DD date";
    if d.reason.trim().is_empty() {
        bad("reason".into(), "say why this level fits");
    }
    if let Some(plan) = &d.plan {
        if plan.summary.trim().is_empty() {
            bad("plan/summary".into(), "summary must not be empty");
        }
        let mut seen = HashSet::new();
        for (i, t) in plan.tasks.iter().enumerate() {
            if t.id.trim().is_empty() || t.text.trim().is_empty() {
                bad(format!("plan/tasks/{i}"), "a task needs an id and a text");
            }
            if !seen.insert(&t.id) {
                bad(format!("plan/tasks/{i}/id"), "duplicate task id");
            }
            for (j, c) in t.checks.iter().enumerate() {
                if !checks.contains_key(c.as_str()) {
                    bad(
                        format!("plan/tasks/{i}/checks/{j}"),
                        "no such check in this topic",
                    );
                }
            }
        }
        for (i, c) in plan.riskiest.iter().enumerate() {
            if !checks.contains_key(c.as_str()) {
                bad(format!("plan/riskiest/{i}"), "no such check in this topic");
            }
        }
    }
    for (i, a) in d.approvals.iter().flatten().enumerate() {
        let tied = match a.gate {
            ApprovalGate::Final => is_commit_id(&a.subject),
            _ => a
                .subject
                .strip_prefix("sha256:")
                .is_some_and(|h| h.len() == 64 && h.bytes().all(|b| b.is_ascii_hexdigit())),
        };
        if !tied {
            bad(
                format!("approvals/{i}/subject"),
                "must be the commit for `final`, else sha256:<64 hex>",
            );
        }
        if a.via == ApprovalVia::Quote && a.quote.as_deref().is_none_or(|q| q.trim().is_empty()) {
            bad(
                format!("approvals/{i}/quote"),
                "an approval written by an agent needs the person's exact words",
            );
        }
        if !is_timestamp_or_date(&a.at) {
            bad(format!("approvals/{i}/at"), time);
        }
    }
    if let Some(r) = &d.review {
        if (r.verdict == ReviewVerdict::Pass) != r.findings.is_empty() {
            bad(
                "review/findings".into(),
                "`changes` lists what to fix; `pass` lists nothing",
            );
        }
        if !is_commit_id(&r.commit) {
            bad("review/commit".into(), "not a 7-40 char hex commit id");
        }
        if r.evidence.is_empty() || !r.evidence.iter().all(|e| is_http_url(e)) {
            bad("review/evidence".into(), "needs at least one http(s) link");
        }
        if r.by.session.as_deref().is_none_or(|s| s.trim().is_empty()) {
            bad("review/by/session".into(), "a review needs its session id");
        }
        if !is_timestamp_or_date(&r.at) {
            bad("review/at".into(), time);
        }
    }
    if let Some(r) = &d.release
        && !is_http_url(r)
        && !is_commit_id(r)
    {
        bad("release".into(), "must be an http(s) link or a commit id");
    }
}

/// Longest line a person reads comfortably in the panel.
const MAX_TEXT_LINE: usize = 200;

/// Advice for topics that declare a `language`; older topics are left as they are.
fn writing_warnings(file: &Path, doc: &Insight) -> Vec<Diagnostic> {
    let mut texts: Vec<(String, &str)> = vec![("/brief/goal".into(), &doc.brief.goal)];
    for (i, c) in doc.checks.iter().enumerate() {
        texts.push((format!("/checks/{i}/text"), &c.text));
        texts.push((format!("/checks/{i}/how"), &c.how));
    }
    for (i, o) in doc.open_items.iter().enumerate() {
        texts.push((format!("/open_items/{i}/text"), &o.text));
        if let Some(r) = &o.resolution {
            texts.push((format!("/open_items/{i}/resolution"), r));
        }
    }
    for (i, dec) in doc.decisions.iter().enumerate() {
        texts.push((format!("/decisions/{i}/decision"), &dec.decision));
        texts.push((format!("/decisions/{i}/why"), &dec.why));
    }
    for (i, flow) in doc.flows.iter().flatten().enumerate() {
        for (j, step) in flow.steps.iter().enumerate() {
            texts.push((format!("/flows/{i}/steps/{j}/action"), &step.action));
            texts.push((format!("/flows/{i}/steps/{j}/result"), &step.result));
        }
    }
    let long = texts
        .into_iter()
        .filter(|(_, t)| t.lines().any(|l| l.chars().count() > MAX_TEXT_LINE))
        .map(|(ptr, _)| {
            Diagnostic::warning(
                file,
                ptr,
                "writing.long-line",
                format!("a line is over {MAX_TEXT_LINE} characters; split it into short lines"),
            )
        });
    let unsourced = doc
        .decisions
        .iter()
        .enumerate()
        .filter(|(_, d)| d.sources.as_ref().is_none_or(Vec::is_empty) && d.quote.is_none())
        .map(|(i, d)| {
            Diagnostic::warning(
                file,
                format!("/decisions/{i}"),
                "writing.unsourced",
                format!("`{}` has no link in `sources` and no `quote`", d.id),
            )
        });
    long.chain(unsourced).collect()
}

fn validate_check(c: &Check, i: usize, push: &mut impl FnMut(String, &'static str, String)) {
    if c.text.trim().is_empty() {
        push(
            format!("/checks/{i}/text"),
            "check",
            "text must not be empty".into(),
        );
    }
    if c.how.trim().is_empty() {
        push(
            format!("/checks/{i}/how"),
            "check",
            "how must not be empty".into(),
        );
    }

    let judged = matches!(c.status, Status::Pass | Status::Fail);
    if judged {
        if c.evidence.is_empty() {
            push(
                format!("/checks/{i}/evidence"),
                "BR-N03",
                format!(
                    "`{}` is {} but has no evidence",
                    c.id,
                    status_word(c.status)
                ),
            );
        }
        if c.checked_at.is_none() {
            push(
                format!("/checks/{i}/checked_at"),
                "BR-N03",
                format!(
                    "`{}` is {} but has no checked_at",
                    c.id,
                    status_word(c.status)
                ),
            );
        }
        if c.by.is_none() {
            push(
                format!("/checks/{i}/by"),
                "BR-S02",
                format!("`{}` is {} but has no by.kind", c.id, status_word(c.status)),
            );
        }
    }

    for (j, e) in c.evidence.iter().enumerate() {
        if !is_http_url(e) {
            push(
                format!("/checks/{i}/evidence/{j}"),
                "evidence",
                format!("`{e}` is not an http(s) URL"),
            );
        }
    }
    if let Some(t) = &c.checked_at
        && !is_timestamp_or_date(t)
    {
        push(
            format!("/checks/{i}/checked_at"),
            "time",
            format!("`{t}` is not an RFC 3339 date-time or a YYYY-MM-DD date"),
        );
    }
    if let Some(sha) = &c.commit
        && !is_commit_id(sha)
    {
        push(
            format!("/checks/{i}/commit"),
            "commit",
            format!("`{sha}` is not a 7-40 char hex commit id"),
        );
    }
    for (j, g) in c.covers.iter().flatten().enumerate() {
        if let Some(why) = covers_glob_error(g) {
            push(
                format!("/checks/{i}/covers/{j}"),
                "BR-S01",
                format!("`{g}`: {why}"),
            );
        }
    }
}

fn status_word(s: Status) -> &'static str {
    match s {
        Status::NotVerified => "not_verified",
        Status::Pass => "pass",
        Status::Fail => "fail",
    }
}

fn is_commit_id(s: &str) -> bool {
    (7..=40).contains(&s.len()) && s.bytes().all(|b| b.is_ascii_hexdigit())
}

pub(crate) fn is_http_url(s: &str) -> bool {
    Url::parse(s).is_ok_and(|u| matches!(u.scheme(), "http" | "https") && u.has_host())
}

/// BR-S01: `covers` globs are repo-relative: no absolute path, no `..`, valid glob syntax.
///
/// One grammar on every OS: `/` is the only separator and `\\` is rejected (it is an escape on
/// Unix and a separator on Windows). Every `{a,b}` alternative is expanded and checked, so
/// `{/etc,src}/**` or `src/{..,x}/*` cannot hide an absolute path or `..`. Consumers must match
/// these globs against repo-relative paths from the file listing, never resolve them on disk.
pub fn covers_glob_error(glob: &str) -> Option<&'static str> {
    if glob.trim().is_empty() {
        return Some("empty glob");
    }
    if glob.contains('\\') {
        return Some("`\\` not allowed; use `/` as the only separator");
    }
    if globset::Glob::new(glob).is_err() {
        return Some("invalid glob syntax");
    }
    let Some(variants) = expand_braces(glob, MAX_BRACE_VARIANTS) else {
        return Some("too many `{a,b}` alternatives");
    };
    for v in &variants {
        let b = v.as_bytes();
        if v.starts_with(['/', '~']) || (b.len() >= 2 && b[1] == b':' && b[0].is_ascii_alphabetic())
        {
            return Some("absolute path not allowed (must be relative to the repo root)");
        }
        if v.split('/').any(|seg| seg == "..") {
            return Some("`..` not allowed");
        }
    }
    None
}

const MAX_BRACE_VARIANTS: usize = 256;

/// Expand `{a,b}` alternations (nested allowed). `None` when more than `limit` variants.
/// Unbalanced braces are left as-is (globset already rejected those).
fn expand_braces(glob: &str, limit: usize) -> Option<Vec<String>> {
    let Some(open) = glob.find('{') else {
        return Some(vec![glob.to_string()]);
    };
    let bytes = glob.as_bytes();
    let (mut depth, mut close, mut cuts) = (0usize, None, Vec::new());
    for (i, &ch) in bytes.iter().enumerate().skip(open) {
        match ch {
            b'{' => depth += 1,
            b'}' => {
                depth -= 1;
                if depth == 0 {
                    close = Some(i);
                    break;
                }
            }
            b',' if depth == 1 => cuts.push(i),
            _ => {}
        }
    }
    let Some(close) = close else {
        return Some(vec![glob.to_string()]);
    };
    let (head, tail) = (&glob[..open], &glob[close + 1..]);
    let mut bounds = vec![open];
    bounds.extend(cuts);
    bounds.push(close);
    let mut out = Vec::new();
    for w in bounds.windows(2) {
        let alt = &glob[w[0] + 1..w[1]];
        for v in expand_braces(&format!("{head}{alt}{tail}"), limit)? {
            out.push(v);
            if out.len() > limit {
                return None;
            }
        }
    }
    Some(out)
}
