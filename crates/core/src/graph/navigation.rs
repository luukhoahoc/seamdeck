use std::cmp::Reverse;
use std::collections::{BTreeMap, BTreeSet, BinaryHeap};

use serde::Serialize;

use super::structure::{Relation, runtime};
use super::{Graph, MAX_ANSWER, MAX_UNIT_FILES};

const NEIGHBORS: usize = 10;
const MAX_SEEDS: usize = 8;
const MAX_VISITS: usize = 500;
const MAX_STEPS: usize = 7;

#[derive(Clone, Copy, Debug, Eq, Ord, PartialEq, PartialOrd, Serialize)]
#[serde(rename_all = "snake_case")]
enum Kind {
    Import,
    ReExport,
    Module,
    Locale,
    Backlink,
    CoChange,
    SameFolder,
}

impl Kind {
    fn name(self) -> &'static str {
        match self {
            Self::Import => "imports",
            Self::ReExport => "re-exports",
            Self::Module => "references module",
            Self::Locale => "uses locale",
            Self::Backlink => "referenced by",
            Self::CoChange => "changed together",
            Self::SameFolder => "same folder only",
        }
    }

    fn cost(self) -> usize {
        match self {
            Self::Import | Self::ReExport | Self::Module | Self::Locale => 3,
            Self::Backlink => 4,
            Self::CoChange => 8,
            Self::SameFolder => 16,
        }
    }
}

impl From<Relation> for Kind {
    fn from(relation: Relation) -> Self {
        match relation {
            Relation::Import => Self::Import,
            Relation::ReExport => Self::ReExport,
            Relation::Module => Self::Module,
            Relation::Locale => Self::Locale,
        }
    }
}

#[derive(Clone, Debug, Eq, Ord, PartialEq, PartialOrd, Serialize)]
struct Step<'a> {
    file: &'a str,
    kind: Kind,
    line: Option<usize>,
    count: usize,
}

#[derive(Clone, Debug, Serialize)]
struct Hit<'a> {
    from: &'a str,
    #[serde(flatten)]
    step: Step<'a>,
    hops: usize,
}

struct Index<'a> {
    graph: &'a Graph,
    edges: BTreeMap<&'a str, BTreeMap<&'a str, Step<'a>>>,
    history: BTreeMap<&'a str, Vec<usize>>,
    folders: BTreeMap<&'a str, Vec<&'a str>>,
}

fn folder(file: &str) -> &str {
    file.rsplit_once('/').map_or("", |(p, _)| p)
}

impl<'a> Index<'a> {
    fn new(graph: &'a Graph) -> Self {
        let mut edges: BTreeMap<_, BTreeMap<_, _>> = BTreeMap::new();
        let mut history: BTreeMap<_, Vec<_>> = BTreeMap::new();
        let mut folders: BTreeMap<_, Vec<_>> = BTreeMap::new();
        let files = &graph.structure.files;
        for (file, links) in files {
            let file = file.as_str();
            folders.entry(folder(file)).or_default().push(file);
            for link in links {
                let target = link.target.as_str();
                if !files.contains_key(target) {
                    continue;
                }
                let step = Step {
                    file: target,
                    kind: link.relation.into(),
                    line: Some(link.line),
                    count: 0,
                };
                let back = Step {
                    file,
                    kind: Kind::Backlink,
                    line: Some(link.line),
                    count: 0,
                };
                edges.entry(target).or_default().entry(file).or_insert(back);
                let pair = edges.entry(file).or_default();
                if pair.get(target).is_none_or(|old| step.kind < old.kind) {
                    pair.insert(target, step);
                }
            }
        }
        for (i, unit) in graph.units.iter().enumerate() {
            if unit.files.len() > MAX_UNIT_FILES {
                continue;
            }
            for file in unit.files.iter().filter(|f| files.contains_key(f.as_str())) {
                history.entry(file.as_str()).or_default().push(i);
            }
        }
        Self {
            graph,
            edges,
            history,
            folders,
        }
    }

    fn penalty(&self, file: &str) -> usize {
        let degree = self.edges.get(file).map_or(0, BTreeMap::len);
        if degree > 16 { (degree / 8).min(18) } else { 0 }
    }

    fn neighbors(&self, file: &'a str) -> BTreeMap<&'a str, Step<'a>> {
        let mut out = self.edges.get(file).cloned().unwrap_or_default();
        let mut co = BTreeMap::<_, usize>::new();
        for &i in self.history.get(file).into_iter().flatten().rev().take(80) {
            for f in &self.graph.units[i].files {
                let f = f.as_str();
                if f != file && self.graph.structure.files.contains_key(f) {
                    *co.entry(f).or_default() += 1;
                }
            }
        }
        let mut ranked: Vec<_> = co.into_iter().collect();
        ranked.sort_by(|(a, an), (b, bn)| {
            let score =
                |f: &str, n| n as f64 / (self.history.get(f).map_or(1, Vec::len) as f64).sqrt();
            score(b, *bn)
                .total_cmp(&score(a, *an))
                .then_with(|| a.cmp(b))
        });
        for lane in [true, false] {
            for &(f, count) in ranked
                .iter()
                .filter(|(f, _)| runtime(f) == lane)
                .take(NEIGHBORS)
            {
                out.entry(f)
                    .and_modify(|step| step.count = count)
                    .or_insert(Step {
                        file: f,
                        kind: Kind::CoChange,
                        line: None,
                        count,
                    });
            }
        }
        out
    }

    fn cost(&self, step: &Step<'_>) -> usize {
        let base = step.kind.cost() + self.penalty(step.file);
        let corroboration = match step.count {
            0 | 1 => 0,
            2 => 1,
            3..=5 => 2,
            _ => 3,
        };
        base.saturating_sub(corroboration).max(1)
    }

    fn seed_files(&self, selectors: &[String]) -> Result<Vec<&'a str>, String> {
        if selectors.is_empty() || selectors.len() > MAX_SEEDS {
            return Err("provide 1–8 file paths, keywords, or issue references".into());
        }
        let mut out = BTreeSet::new();
        for selector in selectors {
            let selector = selector.trim();
            if selector.is_empty() || selector.chars().any(char::is_control) {
                return Err("invalid empty or control-character selector".into());
            }
            let files = &self.graph.structure.files;
            if let Some((file, _)) = files.get_key_value(selector) {
                out.insert(file.as_str());
                continue;
            }
            let query = selector.to_lowercase();
            if selector.starts_with(['#', '!']) {
                for unit in self
                    .graph
                    .units
                    .iter()
                    .rev()
                    .filter(|u| u.refs.iter().any(|r| r == selector))
                    .take(10)
                {
                    out.extend(
                        unit.files
                            .iter()
                            .map(String::as_str)
                            .filter(|p| runtime(p) && files.contains_key(*p))
                            .take(MAX_SEEDS),
                    );
                    if out.len() >= MAX_SEEDS {
                        break;
                    }
                }
            } else {
                let words: Vec<_> = query.split_whitespace().collect();
                let mut candidates: Vec<_> = files
                    .keys()
                    .filter(|f| runtime(f))
                    .filter_map(|f| {
                        let p = f.to_lowercase();
                        words.iter().all(|w| p.contains(w)).then(|| {
                            (
                                usize::from(!p.rsplit('/').next().unwrap_or(&p).contains(&query)),
                                p.len(),
                                f.as_str(),
                            )
                        })
                    })
                    .collect();
                candidates.sort_unstable();
                out.extend(candidates.into_iter().take(3).map(|(_, _, f)| f));
            }
        }
        if out.is_empty() {
            return Err("no indexed match; search exact text in the relevant directory".into());
        }
        Ok(out.into_iter().take(MAX_SEEDS).collect())
    }

    fn why(&self, seeds: &[&'a str]) -> (Vec<Hit<'a>>, Vec<Hit<'a>>) {
        let start: BTreeSet<_> = seeds.iter().copied().collect();
        let mut best = BTreeMap::new();
        let mut tests = BTreeMap::new();
        let mut put = |cost, from, step: Step<'a>, hops| {
            if start.contains(step.file) {
                return;
            }
            let set = if runtime(step.file) {
                &mut best
            } else {
                &mut tests
            };
            let rank = (cost, hops, step.file, from);
            let hit = Hit { from, step, hops };
            let row = set
                .entry(hit.step.file)
                .or_insert_with(|| (rank, hit.clone()));
            if rank < row.0 {
                *row = (rank, hit);
            }
        };
        for &seed in seeds {
            let adjacent = self.neighbors(seed);
            let mut next = Vec::new();
            for step in adjacent.into_values() {
                let cost = self.cost(&step);
                if runtime(step.file) && step.kind != Kind::Locale && self.penalty(step.file) <= 5 {
                    next.push((cost, step.file));
                }
                put(cost, seed, step, 1);
            }
            next.sort_unstable();
            for (cost, via) in next.into_iter().take(8) {
                for step in self
                    .neighbors(via)
                    .into_values()
                    .filter(|s| runtime(s.file))
                {
                    put(cost + self.cost(&step), via, step, 2);
                }
            }
            let mut nearby: Vec<_> = self
                .folders
                .get(folder(seed))
                .into_iter()
                .flatten()
                .copied()
                .filter(|file| *file != seed && runtime(file))
                .collect();
            nearby.sort_by_key(|file| (Reverse(self.history.get(file).map_or(0, Vec::len)), *file));
            for f in nearby.into_iter().take(NEIGHBORS) {
                put(
                    14,
                    seed,
                    Step {
                        file: f,
                        kind: Kind::SameFolder,
                        line: None,
                        count: 0,
                    },
                    1,
                );
            }
        }
        let rank = |m: BTreeMap<_, ((_, _, _, _), _)>| {
            let mut v: Vec<_> = m.into_values().collect();
            v.sort_by_key(|row| row.0);
            v.into_iter().map(|(_, hit)| hit)
        };
        (
            rank(best).take(NEIGHBORS).collect(),
            rank(tests).take(3).collect(),
        )
    }

    fn route(&self, from: &'a str, to: &'a str) -> Result<Option<(usize, Vec<Step<'a>>)>, String> {
        let mut q = BinaryHeap::from([Reverse((0, 0, from))]);
        let mut best = BTreeMap::from([((from, 0), 0)]);
        let mut previous = BTreeMap::new();
        let mut visits = 0;
        while let Some(Reverse((cost, hops, file))) = q.pop() {
            let key = (file, hops);
            if best.get(&key) != Some(&cost) {
                continue;
            }
            visits += 1;
            if visits > MAX_VISITS {
                return Err("route search limit reached; narrow the scope".into());
            }
            if file == to {
                let mut path = Vec::new();
                let mut current = key;
                while let Some((parent, step)) = previous.get(&current) {
                    let step: &Step<'_> = step;
                    path.push(step.clone());
                    current = *parent;
                }
                path.reverse();
                return Ok(Some((cost, path)));
            }
            if hops == MAX_STEPS {
                continue;
            }
            for step in self.neighbors(file).into_values() {
                if !runtime(step.file) && step.file != to {
                    continue;
                }
                let candidate = (step.file, hops + 1);
                let next_cost = cost + self.cost(&step);
                if best.get(&candidate).is_some_and(|&old| old <= next_cost) {
                    continue;
                }
                best.insert(candidate, next_cost);
                previous.insert(candidate, (key, step));
                q.push(Reverse((next_cost, candidate.1, candidate.0)));
            }
        }
        Ok(None)
    }
}

fn bounded(start: &str, lines: impl IntoIterator<Item = String>) -> String {
    const MORE: &str = "… truncated; narrow the query or inspect a listed file\n";
    let mut answer = String::new();
    for line in std::iter::once(start.to_owned()).chain(lines) {
        if answer.len() + line.len() + MORE.len() > MAX_ANSWER {
            answer.push_str(MORE);
            break;
        }
        answer.push_str(&line);
    }
    answer
}

fn source_hint(from: &str, step: &Step<'_>) -> String {
    let at = if step.kind == Kind::Backlink {
        step.file
    } else {
        from
    };
    step.line.map_or_else(
        || {
            if step.count > 0 {
                format!(", {} history units", step.count)
            } else {
                String::new()
            }
        },
        |line| format!(", {at}:{line}"),
    )
}

#[derive(Serialize)]
pub struct GraphLink {
    pub from: String,
    pub to: String,
    pub reason: String,
}

#[derive(Serialize)]
pub struct GraphAnswer {
    pub text: String,
    pub seeds: Vec<String>,
    pub links: Vec<GraphLink>,
}

fn route_links(from: &str, steps: &[Step<'_>]) -> Vec<GraphLink> {
    let mut previous = from;
    steps
        .iter()
        .map(|step| {
            let link = GraphLink {
                from: previous.to_owned(),
                to: step.file.to_owned(),
                reason: format!("{}{}", step.kind.name(), source_hint(previous, step)),
            };
            previous = step.file;
            link
        })
        .collect()
}

impl Graph {
    /// Ranked reading hints across structural and historical edges, never an edit list.
    pub fn navigate(&self, selectors: &[String]) -> Result<String, String> {
        Ok(self.navigation(selectors)?.text)
    }

    pub fn navigation(&self, selectors: &[String]) -> Result<GraphAnswer, String> {
        let index = Index::new(self);
        let seeds = index.seed_files(selectors)?;
        let (hits, tests) = index.why(&seeds);
        let start = format!("Start: {}\nRuntime reading hints:\n", seeds.join(", "));
        let link = |h: &Hit<'_>| GraphLink {
            from: h.from.into(),
            to: h.step.file.into(),
            reason: format!("{}{}", h.step.kind.name(), source_hint(h.from, &h.step)),
        };
        let mut links: Vec<_> = hits.iter().map(link).collect();
        let rows = |links: &[GraphLink]| -> Vec<String> {
            links
                .iter()
                .map(|l| format!("  {}  {}\n", l.to, l.reason))
                .collect()
        };
        let mut lines = rows(&links);
        if lines.is_empty() {
            lines
                .push("  No indexed neighbors; search exact text in the relevant module.\n".into());
        }
        if !tests.is_empty() {
            let test_links: Vec<_> = tests.iter().map(link).collect();
            lines.push("Tests (separate):\n".into());
            lines.extend(rows(&test_links));
            links.extend(test_links);
        }
        if self.structure.skipped > 0 {
            lines.push(format!(
                "{} oversized or unreadable source files were not parsed.\n",
                self.structure.skipped
            ));
        }
        lines.push("Check these locations against the task; if a requirement is missing, search it directly.\n".into());
        Ok(GraphAnswer {
            text: bounded(&start, lines),
            seeds: seeds.into_iter().map(str::to_owned).collect(),
            links,
        })
    }

    /// Minimum-cost known route within the hop and search limits. Never follows test-only links implicitly.
    pub fn route(&self, from: &str, to: &str) -> Result<String, String> {
        Ok(self.path(from, to)?.text)
    }

    pub fn is_indexed(&self, file: &str) -> bool {
        self.structure.files.contains_key(file)
    }

    pub fn path_with_records(
        &self,
        root: &std::path::Path,
        from: &str,
        to: &str,
    ) -> Result<GraphAnswer, String> {
        if self.is_indexed(from) && self.is_indexed(to) {
            return self.path(from, to);
        }
        let memory = crate::compound::list(root)?;
        let index = Index::new(self);
        let connections = |endpoint: &str| -> Result<Vec<(String, String)>, String> {
            if self.is_indexed(endpoint) {
                return Ok(vec![(endpoint.to_owned(), String::new())]);
            }
            let mut links = BTreeMap::new();
            for entry in crate::compound::relevant(&memory, &[endpoint.to_owned()]) {
                let record = &entry.record;
                if record.id != endpoint && record.draft.reference != endpoint {
                    continue;
                }
                for anchor in &record.draft.anchors {
                    if self.is_indexed(&anchor.path) {
                        links
                            .entry(anchor.path.clone())
                            .or_insert_with(|| format!("verified anchor {}", record.id));
                    }
                }
            }
            if links.is_empty() && endpoint.starts_with(['#', '!']) {
                for file in index.seed_files(&[endpoint.to_owned()]).unwrap_or_default() {
                    links.insert(file.into(), format!("history mentions {endpoint}"));
                }
            }
            if links.is_empty() {
                return Err(format!(
                    "no indexed file or verified anchor for {endpoint:?}"
                ));
            }
            Ok(links.into_iter().take(4).collect())
        };
        let starts = connections(from)?;
        let ends = connections(to)?;
        let mut best: Option<(usize, Vec<GraphLink>)> = None;
        let mut exhausted = false;
        for (start, first) in &starts {
            for (end, last) in &ends {
                let result = match index.route(start, end) {
                    Ok(result) => result,
                    Err(_) => {
                        exhausted = true;
                        continue;
                    }
                };
                let Some((cost, steps)) = result else {
                    continue;
                };
                let mut links = route_links(start, &steps);
                if !first.is_empty() {
                    links.insert(
                        0,
                        GraphLink {
                            from: from.into(),
                            to: start.clone(),
                            reason: first.clone(),
                        },
                    );
                }
                if !last.is_empty() {
                    links.push(GraphLink {
                        from: end.clone(),
                        to: to.into(),
                        reason: last.clone(),
                    });
                }
                let entry_cost = |reason: &str| {
                    if reason.is_empty() {
                        0
                    } else if reason.starts_with("verified anchor") {
                        2
                    } else {
                        8
                    }
                };
                let cost = cost + entry_cost(first) + entry_cost(last);
                if best
                    .as_ref()
                    .is_none_or(|(prior, path)| (cost, links.len()) < (*prior, path.len()))
                {
                    best = Some((cost, links));
                }
            }
        }
        if best.is_none() && exhausted {
            return Err("route search limit reached; narrow the scope".into());
        }
        let links = best.map_or_else(Vec::new, |(_, links)| links);
        let text = if links.is_empty() {
            "No indexed route between the available anchors.\n".into()
        } else {
            bounded(
                &format!("{from}\n"),
                links
                    .iter()
                    .map(|link| format!("  {} → {}\n", link.reason, link.to)),
            )
        };
        Ok(GraphAnswer {
            text,
            seeds: vec![from.into(), to.into()],
            links,
        })
    }

    pub fn path(&self, from: &str, to: &str) -> Result<GraphAnswer, String> {
        let index = Index::new(self);
        let endpoint = |f: &str| {
            self.structure
                .files
                .get_key_value(f)
                .map(|(name, _)| name.as_str())
                .ok_or_else(|| format!("not an indexed file: {f:?}"))
        };
        let (from, to) = (endpoint(from)?, endpoint(to)?);
        let seeds = vec![from.to_owned(), to.to_owned()];
        let Some((_, path)) = index.route(from, to)? else {
            return Ok(GraphAnswer {
                text: "No indexed route within the hop limit; inspect both ends directly.\n".into(),
                seeds,
                links: vec![],
            });
        };
        let links = route_links(from, &path);
        let text = bounded(
            &format!("{from}\n"),
            links
                .iter()
                .map(|link| format!("  {} → {}\n", link.reason, link.to)),
        );
        Ok(GraphAnswer { text, seeds, links })
    }
}
