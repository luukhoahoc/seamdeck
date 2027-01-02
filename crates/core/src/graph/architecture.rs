use std::collections::{BTreeMap, BTreeSet};
use std::fmt::Write;

use serde::Serialize;

use super::{Graph, structure::runtime};

#[derive(Serialize)]
pub struct Evidence {
    pub source: String,
    pub line: usize,
    pub target: String,
}

#[derive(Serialize)]
pub struct Module {
    pub path: String,
    pub files: Vec<String>,
    pub fan_in: usize,
    pub fan_out: usize,
    pub layers: Vec<Vec<String>>,
    pub communities: Vec<Vec<String>>,
    pub entries: Vec<String>,
    pub hubs: Vec<(String, usize)>,
    pub rules: Vec<(String, String)>,
}

#[derive(Serialize)]
pub struct Architecture {
    pub modules: Vec<Module>,
    pub edges: Vec<Evidence>,
    pub cycles: Vec<Vec<String>>,
    pub skipped_files: usize,
}

fn module_for(file: &str, declared: &[String]) -> String {
    let parts: Vec<_> = file.split('/').collect();
    for i in 0..parts.len().saturating_sub(2) {
        if matches!(parts[i], "features" | "modules" | "domains") {
            return parts[..i + 2].join("/");
        }
    }
    if let Some(module) = declared
        .iter()
        .filter(|m| {
            file.strip_prefix(m.as_str())
                .is_some_and(|end| end.starts_with('/'))
        })
        .max_by_key(|m| m.len())
    {
        return module.clone();
    }
    if parts.len() > 2 {
        parts[..2].join("/")
    } else {
        parts
            .first()
            .filter(|_| parts.len() > 1)
            .unwrap_or(&".")
            .to_string()
    }
}

// Kosaraju's two walks use explicit stacks so a deep repo cannot exhaust the call stack.
fn components(adjacency: &[BTreeSet<usize>]) -> Vec<Vec<usize>> {
    let mut reverse = vec![Vec::new(); adjacency.len()];
    for (i, links) in adjacency.iter().enumerate() {
        for &j in links {
            reverse[j].push(i);
        }
    }
    let mut visited = BTreeSet::new();
    let mut order = Vec::new();
    for start in 0..adjacency.len() {
        let mut stack = vec![(start, false)];
        while let Some((node, exit)) = stack.pop() {
            if exit {
                order.push(node);
            } else if visited.insert(node) {
                stack.push((node, true));
                stack.extend(adjacency[node].iter().map(|&next| (next, false)));
            }
        }
    }
    let mut output = Vec::new();
    visited.clear();
    for start in order.into_iter().rev() {
        if visited.contains(&start) {
            continue;
        }
        let mut group = Vec::new();
        let mut stack = vec![start];
        while let Some(node) = stack.pop() {
            if visited.insert(node) {
                group.push(node);
                stack.extend(&reverse[node]);
            }
        }
        group.sort_unstable();
        output.push(group);
    }
    output
}

fn target_layers(graph: &[BTreeSet<usize>]) -> (Vec<Vec<usize>>, Vec<Vec<usize>>) {
    let components = components(graph);
    let mut component_of = vec![0; graph.len()];
    for (i, group) in components.iter().enumerate() {
        for &file in group {
            component_of[file] = i;
        }
    }
    let mut incoming = vec![BTreeSet::new(); components.len()];
    let mut outgoing = vec![BTreeSet::new(); components.len()];
    for (i, links) in graph.iter().enumerate() {
        for &j in links {
            let (a, b) = (component_of[i], component_of[j]);
            if a != b {
                outgoing[a].insert(b);
                incoming[b].insert(a);
            }
        }
    }
    let mut ready: Vec<_> = outgoing
        .iter()
        .enumerate()
        .filter_map(|(i, s)| s.is_empty().then_some(i))
        .collect();
    let mut layers = Vec::new();
    while !ready.is_empty() {
        let mut layer = Vec::new();
        let mut next = Vec::new();
        for component in ready {
            layer.extend_from_slice(&components[component]);
            for &i in &incoming[component] {
                outgoing[i].remove(&component);
                if outgoing[i].is_empty() {
                    next.push(i);
                }
            }
        }
        layer.sort_unstable();
        layers.push(layer);
        ready = next;
    }
    layers.reverse();
    let cycles = components.into_iter().filter(|g| g.len() > 1).collect();
    (layers, cycles)
}

fn communities(ids: &[usize], adjacent: &[BTreeSet<usize>]) -> Vec<Vec<usize>> {
    let mut labels: BTreeMap<_, _> = ids.iter().map(|&i| (i, i)).collect();
    for _ in 0..6 {
        let mut changed = false;
        for &i in ids {
            let mut scores = BTreeMap::<_, usize>::new();
            for &j in &adjacent[i] {
                if let Some(&label) = labels.get(&j) {
                    let weight = if adjacent[j].len() > 12 { 1 } else { 3 };
                    *scores.entry(label).or_default() += weight;
                }
            }
            let old = labels[&i];
            if let Some((&best, &score)) = scores
                .iter()
                .max_by_key(|&(&label, &score)| (score, std::cmp::Reverse(label)))
                && score > scores.get(&old).copied().unwrap_or(0)
            {
                labels.insert(i, best);
                changed = true;
            }
        }
        if !changed {
            break;
        }
    }
    let mut groups = BTreeMap::<_, Vec<_>>::new();
    for (file, label) in labels {
        groups.entry(label).or_default().push(file);
    }
    let mut groups: Vec<_> = groups.into_values().filter(|ids| ids.len() > 1).collect();
    groups.sort_by_key(|ids| (std::cmp::Reverse(ids.len()), ids[0]));
    groups
}

impl Graph {
    /// Structural projection. History and nearby filenames never create architecture edges.
    pub fn architecture(&self, root: &std::path::Path) -> Result<Architecture, String> {
        let file_names: Vec<_> = self
            .structure
            .files
            .keys()
            .filter(|p| runtime(p))
            .map(String::as_str)
            .collect();
        let known: BTreeMap<_, _> = file_names
            .iter()
            .enumerate()
            .map(|(i, &p)| (p, i))
            .collect();
        let manifests = crate::repo::list_files(root)
            .into_iter()
            .filter_map(|p| {
                let (dir, name) = p.rsplit_once('/')?;
                matches!(
                    name,
                    "package.json" | "Cargo.toml" | "go.mod" | "pyproject.toml"
                )
                .then(|| dir.to_owned())
            })
            .collect::<Vec<_>>();
        let membership: Vec<_> = file_names
            .iter()
            .map(|p| module_for(p, &manifests))
            .collect();
        let mut members = BTreeMap::<_, Vec<_>>::new();
        for (i, m) in membership.iter().enumerate() {
            members.entry(m.as_str()).or_default().push(i);
        }
        let mut dependencies = vec![BTreeSet::new(); file_names.len()];
        let mut adjacent = vec![BTreeSet::new(); file_names.len()];
        let mut degree = vec![0; file_names.len()];
        let mut evidence = Vec::new();
        let mut upstream = BTreeMap::<_, BTreeSet<_>>::new();
        let mut downstream = BTreeMap::<_, BTreeSet<_>>::new();
        let mut witnessed = BTreeSet::new();
        for (i, &p) in file_names.iter().enumerate() {
            for link in &self.structure.files[p] {
                let Some(&j) = known.get(link.target.as_str()) else {
                    continue;
                };
                if dependencies[i].insert(j) {
                    degree[j] += 1;
                    adjacent[i].insert(j);
                    adjacent[j].insert(i);
                }
                let (m, n) = (&membership[i], &membership[j]);
                if m != n {
                    downstream.entry(m.as_str()).or_default().insert(n.as_str());
                    upstream.entry(n.as_str()).or_default().insert(m.as_str());
                    if witnessed.insert((m, n)) {
                        evidence.push(Evidence {
                            source: p.into(),
                            line: link.line,
                            target: link.target.clone(),
                        });
                    }
                }
            }
        }
        let (layers, cycles) = target_layers(&dependencies);
        let mut layered = BTreeMap::<_, BTreeMap<usize, Vec<String>>>::new();
        for (layer, files) in layers.iter().enumerate() {
            for &i in files {
                layered
                    .entry(membership[i].as_str())
                    .or_default()
                    .entry(layer)
                    .or_default()
                    .push(file_names[i].to_owned());
            }
        }
        let records = crate::compound::list(root)?;
        let mut by_module = BTreeMap::<_, Vec<_>>::new();
        for entry in records
            .into_iter()
            .filter(|e| e.status == crate::compound::Status::Verified)
        {
            let scopes: BTreeSet<_> = entry
                .record
                .draft
                .anchors
                .iter()
                .filter_map(|a| known.get(a.path.as_str()).map(|&i| membership[i].as_str()))
                .collect();
            for m in scopes {
                by_module
                    .entry(m)
                    .or_default()
                    .push((entry.record.id.clone(), entry.record.draft.title.clone()));
            }
        }
        let modules = members
            .into_iter()
            .map(|(path, ids)| {
                let mut hubs: Vec<_> = ids
                    .iter()
                    .filter(|&&i| degree[i] >= 6)
                    .map(|&i| (file_names[i].to_owned(), degree[i]))
                    .collect();
                hubs.sort_by_key(|(p, n)| (std::cmp::Reverse(*n), p.clone()));
                hubs.truncate(5);
                let entries = ids
                    .iter()
                    .filter(|&&i| degree[i] == 0 && !dependencies[i].is_empty())
                    .take(6)
                    .map(|&i| file_names[i].to_owned())
                    .collect();
                Module {
                    path: path.to_owned(),
                    files: ids.iter().map(|&i| file_names[i].to_owned()).collect(),
                    fan_in: upstream.get(path).map_or(0, BTreeSet::len),
                    fan_out: downstream.get(path).map_or(0, BTreeSet::len),
                    layers: layered
                        .remove(path)
                        .unwrap_or_default()
                        .into_values()
                        .collect(),
                    communities: communities(&ids, &adjacent)
                        .into_iter()
                        .map(|files| {
                            files
                                .into_iter()
                                .map(|i| file_names[i].to_owned())
                                .collect()
                        })
                        .collect(),
                    entries,
                    hubs,
                    rules: by_module.remove(path).unwrap_or_default(),
                }
            })
            .collect();
        let cycles = cycles
            .into_iter()
            .map(|c| c.into_iter().map(|i| file_names[i].to_owned()).collect())
            .collect();
        Ok(Architecture {
            modules,
            edges: evidence,
            cycles,
            skipped_files: self.structure.skipped,
        })
    }
}

impl Architecture {
    pub fn summary(&self, selector: Option<&str>) -> Result<String, String> {
        let mut header = format!(
            "Architecture: {} modules, {} cross-module links, {} dependency cycles\n",
            self.modules.len(),
            self.edges.len(),
            self.cycles.len()
        );
        if self.skipped_files > 0 {
            let _ = writeln!(
                header,
                "{} unreadable/oversized files; structural coverage is partial",
                self.skipped_files
            );
        }
        let matches: Vec<_> = self
            .modules
            .iter()
            .filter(|m| {
                selector.is_none_or(|s| {
                    m.path == s || m.path.strip_suffix(s).is_some_and(|x| x.ends_with('/'))
                })
            })
            .collect();
        if matches.is_empty() && selector.is_some() {
            return Err("no matching module; run arch first to see module paths".into());
        }
        let mut lines = vec![header];
        for m in matches {
            lines.push(format!(
                "{}  {} files, {} in / {} out, {} dependency layers\n",
                m.path,
                m.files.len(),
                m.fan_in,
                m.fan_out,
                m.layers.len()
            ));
            if selector.is_some() {
                lines.extend(m.layers.iter().enumerate().map(|(i, layer)| {
                    format!(
                        "  Layer {}: {}\n",
                        i + 1,
                        layer
                            .iter()
                            .take(3)
                            .map(String::as_str)
                            .collect::<Vec<_>>()
                            .join(", ")
                    )
                }));
                lines.extend(m.communities.iter().take(3).map(|group| {
                    format!(
                        "  Related group ({} files): {}\n",
                        group.len(),
                        group
                            .iter()
                            .take(2)
                            .map(String::as_str)
                            .collect::<Vec<_>>()
                            .join(", ")
                    )
                }));
                lines.extend(
                    m.hubs
                        .iter()
                        .map(|(path, degree)| format!("  Hub: {path} ({degree} incoming)\n")),
                );
                lines.extend(
                    self.edges
                        .iter()
                        .filter(|e| e.source.starts_with(&m.path) || e.target.starts_with(&m.path))
                        .take(4)
                        .map(|e| format!("  {}:{} → {}\n", e.source, e.line, e.target)),
                );
            } else {
                lines.extend(m.entries.iter().take(1).map(|p| format!("  Entry: {p}\n")));
            }
            lines.extend(
                m.rules
                    .iter()
                    .take(4)
                    .map(|(id, title)| format!("  {id}  {title}\n")),
            );
        }
        Ok(crate::compound::bounded(lines))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn structural_communities_keep_disconnected_groups_apart() {
        let adjacent = [
            BTreeSet::from([1, 2]),
            BTreeSet::from([0, 2]),
            BTreeSet::from([0, 1]),
            BTreeSet::from([4]),
            BTreeSet::from([3]),
            BTreeSet::new(),
        ];
        assert_eq!(
            communities(&[0, 1, 2, 3, 4, 5], &adjacent),
            vec![vec![0, 1, 2], vec![3, 4]]
        );
    }

    #[test]
    fn dependency_cycles_condense_before_layers() {
        let edges = [
            BTreeSet::from([1]),
            BTreeSet::from([2]),
            BTreeSet::from([1, 3]),
            BTreeSet::new(),
        ];
        let (layers, cycles) = target_layers(&edges);
        assert_eq!(layers, vec![vec![0], vec![1, 2], vec![3]]);
        assert_eq!(cycles, vec![vec![1, 2]]);
    }
}
