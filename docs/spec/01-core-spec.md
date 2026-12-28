# Spec: Work và Insight thành 2 tính năng core độc lập, cắm được vào mọi harness desktop

Người viết: An (BA). Ngày: 2026-12-10. Trạng thái: **Accepted 2026-12-10** (sếp duyệt toàn bộ đề xuất). Phần Insight bị thay bởi `02` và `03`, xem bảng thay thế trong `README.md`. Tên `seamdeck` đã chốt (D1). **D3 đổi sang Rust 2026-12-10** (mục 4.8).
Tên sản phẩm/repo: `seamdeck` (chốt 2026-12-10). Module con: `seamdeck-work`, `seamdeck-insight`.

---

## 1. Problem

**Người dùng:** dev/lead/BA/QC dùng agent desktop (omp, Codex, Hermes, sau này thêm harness khác).
**Việc cần làm:** khi đang chat với agent thì (a) xem và xử lý ticket, MR, pipeline (**Work**) và (b) xem spec, test case, diagram, kết quả chạy test mà agent viết ra trong repo (**Insight**), rồi đẩy ngữ cảnh đó vào chat mà không phải mở browser.
**Hôm nay đang làm vầy:** mỗi harness có một bản riêng, viết lại theo từng host:
- omp-desktop: code in-tree trong fork (React + Tauri/Rust), Work đọc và ghi được.
- Codex desktop: 2 plugin `codex-work-plugin`, `codex-insights-plugin`, chỉ đọc, chèn UI qua cổng DevTools (CDP 9230). Build **phải có** checkout omp-desktop (`OMP_SRC`).
- Hermes desktop và harness khác: chưa có.

**Kết quả đo được (outcome):**
1. Một nguồn code duy nhất cho mỗi tính năng. Thêm harness mới chỉ cần viết **1 host adapter**, không đụng vào code tính năng.
2. Build độc lập: `git clone` repo mới rồi build được, không cần omp-desktop.
3. Cùng một project mẫu thì mọi host hiển thị **cùng số liệu** (số issue, số test case, trạng thái pass/fail).
4. 2 repo Codex plugin được archive, người đang cài có đường migrate rõ ràng, không có máy nào bị gãy.

---

## 2. Sources

| # | Nguồn | Nội dung | Đã kiểm |
|---|---|---|---|
| S1 | `~/Work/omp-desktop` (fork của `apoc/omp-desktop`, nhánh `develop`, đi trước upstream 105 commit) | `docs/work.md`, `docs/insights.md`, `src/design/work-panel.jsx` (529 dòng), `src/design/insights-panel.jsx` (389), `insights-diagrams.jsx` (357), `src/app/work-adapters.js` (337), `work-views.js` (209), `work-review.js` (116), `src-tauri/src/work.rs` (501) | đọc code + `git cat-file` so với `upstream/master` |
| S2 | `github.com/LuuKhoaHoc/codex-work-plugin` v0.1.2, 4 commit, public, 0 star, 0 issue | README, `runtime/controller.py` (584), `host.js` (308), `src/core`, `src/work` | đọc code, chạy `node test/ref-url.test.mjs` → 8/8 ok, `strip-log` ok |
| S3 | `github.com/LuuKhoaHoc/codex-insights-plugin` v0.1.2, 4 commit, public, 0 star, 0 issue | README, `skills/insights-files/SKILL.md`, `src/insights/*` (1.370 dòng) | chạy `node test/insights-model.test.mjs` → 4 nhóm ok |
| S4 | `github.com/LuuKhoaHoc/codex-fast-plugin` | dùng chung runtime `codex-panels` (lệnh `fast_get`/`fast_set` nằm trong `controller.py` của S2/S3) | đọc README + `controller.py:387-433` |
| S5 | Máy hiện tại | `codex-panels.service` đang chạy, `~/.config/codex-flags.conf` có `--remote-debugging-port=9230` | `systemctl --user status` |
| S6 | Hermes Desktop Plugin SDK | `~/.hermes/hermes-agent/apps/docs/content/en/developer-guide/desktop-plugin-sdk.md`: `panes`, `routes`, `sidebar.nav`, `host.composer.insertText`, `host.state.cwd`, `plugin_api.py` | đọc doc |
| S7 | MCP Apps, SEP-1865, **Stable 2026-01-26** | `ui://` resource, `ui/message`, `ui/open-link`, `ui/update-model-context`, `displayMode: inline/fullscreen/pip`, CSP | [spec](https://github.com/modelcontextprotocol/ext-apps/blob/main/specification/2026-01-26/apps.mdx) |
| S8 | Codex hỗ trợ MCP Apps | openai/codex#21019 đóng COMPLETED 2026-08-05 (đã render MCP App inline từ bản 26.616). #55167 (tool do app khai báo chưa gọi được) vẫn **OPEN** | `gh issue view` |
| S9 | Agent Skills (agentskills.io) | chuẩn mở `SKILL.md`; Codex, Claude Code, Gemini CLI, Cursor đọc được | web search |
| S10 | GitHub docs | [Archive](https://docs.github.com/en/repositories/archiving-a-github-repository/archiving-repositories): repo thành read-only, vẫn clone/fork được, unarchive được. [Rename](https://docs.github.com/en/repositories/creating-and-managing-repositories/renaming-a-repository): redirect clone/fetch | web_extract |

### 2.1 Code này của ai (quan trọng cho chữ "độc bản")

Kết quả kiểm từng file mà build Codex plugin kéo từ `OMP_SRC` (`build/build.mjs:46-75`), so với `upstream/master`:

| Thuộc fork của sếp (chỉ có trong fork) | Lấy từ upstream apoc (MIT) |
|---|---|
| `work-adapters.js`, `work-views.js`, `work-review.js`, `insights-panel.jsx`, `insights-diagrams.jsx`, `insights-filter.js`, `mermaid-blocks.js`, `excalidraw-svg.js`, `icon-paths.js`, bản vendored `mermaid.min.js` | `i18n.js` (189), `drag-reorder.js` (79), 5 hook `design/ui/use-*.js` (~350), `icons.jsx` (40), bản vendored React/Babel/marked |

`[INFERENCE]` Toàn bộ logic Work/Insight là code của sếp (commit trong fork, author Luu Khoa Hoc). Phần upstream chỉ là ~660 dòng hook UI, i18n, icon và thư viện vendored. Nên "độc bản" khả thi: viết lại hoặc giữ phần upstream kèm NOTICE MIT. Không có rủi ro license.

### 2.2 Các nguồn đang lệch nhau và tui đề xuất chọn bên nào

| # | Chỗ lệch | omp-desktop (S1) | Codex plugin (S2/S3) | Đề xuất | Căn cứ |
|---|---|---|---|---|---|
| C1 | Work ghi dữ liệu | Có: move cột, sửa title/label/body, comment, approve/revoke, merge (có guard sha), retry pipeline | Chỉ đọc: chặn ở 3 lớp (UI, GET-only, runtime từ chối flag ghi và GraphQL mutation) | **Chia quyền theo tầng.** Mặc định read-only. Quyền ghi là capability `work.write` do user bật cho từng host. Merge luôn hỏi lại và gửi sha, không bao giờ auto-merge | Least privilege (NIST SP 800-53 AC-6); hard rule git của sếp; GitLab Workflow cho VS Code cũng tách quyền theo token scope |
| C2 | Model dữ liệu Insight | Phẳng: docs / testcases / diagrams, chip chọn document | Dossier theo topic (slug): traceability REQ→TC→diagram, runs, environments, stale, QC report, checklist MR | ~~Lấy model của Codex làm format v1~~ **SUPERSEDED** bởi `02` + `03`: Brief / Checks / Open items / Decisions / Map, không còn test case từng bước | Traceability matrix (BABOK v3 §5.1; ISO/IEC/IEEE 29119-3 test documentation) |
| C3 | Xoá file Insight | Có (`insights_delete`, chỉ file đúng shape, không symlink) | Không (build patch bỏ nút, controller từ chối) | Read-only mặc định. Xoá là capability tuỳ chọn `insight.delete`, giữ đúng guard của `work.rs:349` | File là sản phẩm của agent, chỉ agent hoặc git quản. Panel xoá được thì có thể mất evidence QC |
| C4 | Lưu cấu hình Work | `localStorage` của webview (`omp.work.connections`, `omp.work.views`) | `localStorage` của Codex, lần đầu đọc lén sqlite localstorage của omp (`controller.py:352`) | **Một file config chung** `$XDG_CONFIG_HOME/seamdeck/work.json` (không chứa secret). Lần đầu chạy thì migrate từ 2 chỗ cũ | XDG Base Directory Spec; giải luôn chuyện đọc sqlite của app khác |
| C5 | Runtime/backend | Rust Tauri command (`work.rs`) | Python stdlib (`controller.py` + CDP) | **Một core Rust** (crate `seamdeck-core`, D3): omp link thẳng crate, các host khác gọi binary `seamdeck` qua cùng một contract | Ports & Adapters (Cockburn, Hexagonal Architecture) |
| C6 | Tên gọi | "Insights" | "Insights" | Sếp gọi "Insight". Chốt 1 tên dùng cho repo, UI, skill (D1) | |
| C7 | Làm mới dữ liệu Insight | Poll 4 s | Đọc khi mở panel / khi đổi topic | File watcher nếu host hỗ trợ, không thì poll 4 s (giữ hành vi omp) | |

---

## 3. Standard flow vs requirement

### 3.1 Benchmark kiến trúc "một tính năng, nhiều host"

| Hệ tham chiếu | Cách làm | Bài học áp dụng |
|---|---|---|
| VS Code extension API | Extension chỉ import 1 module (`vscode`), host cấp capability; UI qua webview | Host port hẹp, có version, capability negotiation |
| Hermes Desktop Plugin SDK (S6) | Plugin import đúng `@hermes/plugin-sdk`; contribution areas `panes`/`routes`/`sidebar.nav`; backend `plugin_api.py` | Hermes là host **chính thống** tốt nhất hiện có: có đủ page, pane, rail, composer, cwd |
| MCP Apps (S7) | Server MCP trả `ui://` HTML, host render iframe sandbox; `ui/message` đẩy text vào chat | Lớp phủ rộng nhất (Claude Desktop, VS Code, ChatGPT, Codex) nhưng **chỉ inline/fullscreen theo lượt tool call**, không phải panel dock cố định |
| Agent Skills (S9) | 1 folder `SKILL.md` chạy trên nhiều agent | Skill `insight-files` ship theo chuẩn này thì agent nào cũng ghi đúng format |

### 3.2 Luồng chuẩn so với hiện trạng

```mermaid
flowchart TD
  A[1. Contract dữ liệu có version<br/>Insight format v1 + Work config schema] --> B[2. Core service headless<br/>tracker adapters, insight reader, git]
  B --> C[3. UI bundle không phụ thuộc host<br/>mount el, hostPort]
  C --> D[4. Host adapters]
  D --> D1[omp-desktop: in-tree, Tauri invoke]
  D --> D2[Codex: CDP inject + MCP App]
  D --> D3[Hermes: Desktop Plugin SDK]
  D --> D4[MCP App: Claude Desktop, VS Code, ...]
  D --> D5[Fallback: trang web localhost]
  B --> E[5. Skill SKILL.md cho agent ghi file]
  D --> F[6. Bộ conformance test cho mọi adapter]
  B --> G[7. Phát hành, migrate, archive repo cũ]

  classDef covered fill:#d4f7dc,stroke:#2b8a3e
  classDef changed fill:#fff3bf,stroke:#e67700
  classDef skipped fill:#ffe3e3,stroke:#c92a2a
  class A changed
  class B changed
  class C changed
  class D1 covered
  class D2 covered
  class D3 skipped
  class D4 skipped
  class D5 skipped
  class E covered
  class F skipped
  class G skipped
```

| Bước | Hiện trạng | Đánh dấu | Đề xuất |
|---|---|---|---|
| 1 Contract | Format Insight chỉ mô tả bằng văn trong `docs/insights.md` và `SKILL.md`, không có version, không có JSON Schema; 2 bản lệch nhau (C2) | changed | Viết `schema/insight/v1/*.schema.json` + field `"version": 1`. Work config cũng có schema |
| 2 Core | Logic nằm 2 nơi (Rust + Python), adapter tracker trộn trong UI layer (`window.OMP_WORK`) | changed | Gộp về **một** core Rust headless (port `work.rs` + `controller.py`), gọi qua contract lệnh (mục 4.4, 4.8) |
| 3 UI | Bundle phụ thuộc biến global của omp (`window.OMP_TR`, `__cdxTabs`, `OMP_WORK`) và build cần `OMP_SRC` | changed | UI chỉ nói chuyện qua `HostPort`; build tự chứa trong repo |
| 4 Adapter omp/Codex | Có | covered | Viết lại thành adapter mỏng trên core chung |
| 4 Adapter Hermes, MCP App, web | Chưa có | skipped | Hermes là adapter chính thống thứ 1; MCP App và web là phase 2 |
| 5 Skill | Có `insights-files` nhưng ship trong plugin Codex | covered | Chuyển ra repo mới, theo chuẩn Agent Skills để harness nào cũng cài được |
| 6 Conformance test | Chỉ có unit test model | skipped | Một project fixture, mọi adapter phải ra cùng số liệu (AC-X01) |
| 7 Migrate + archive | Chưa có | skipped | Quy trình ở mục 7 |

---

## 4. Model

### 4.1 Kiến trúc đích (Ports & Adapters)

```mermaid
flowchart LR
  subgraph repo["repo seamdeck (monorepo, đề xuất D2)"]
    S[schema/<br/>JSON Schema sinh từ type Rust bằng schemars]
    K[skills/insight-files<br/>SKILL.md]
    CORE[crates/core  Rust<br/>tracker adapters: gitlab, github, linear<br/>insight reader + CHK validator, receipt parser<br/>git stale, MR match, command router + guard read/write]
    CLI[crates/cli  Rust<br/>binary seamdeck: validate, serve, call]
    UI[ui/  TypeScript + JSX<br/>kit, i18n en/vi, icons<br/>work/, insight/]
    H1[hosts/omp<br/>link crate core trong Tauri]
    H2[hosts/codex<br/>crates/cdp Rust + host.js inject]
    H3[hosts/hermes<br/>plugin.js + plugin_api.py shim]
    H4[crates/mcp  Rust rmcp<br/>MCP server + ui:// resources]
    H5[hosts/web<br/>localhost page]
  end
  UI -->|HostPort| H1 & H2 & H3 & H4 & H5
  H1 -->|in-process| CORE
  H2 & H3 & H4 & H5 -->|JSON-RPC, seamdeck serve| CLI
  CLI --> CORE
  CORE --> GL[(glab / gh / HTTP token env)]
  CORE --> FS[(project/docs/insights)]
  CORE --> GIT[(git log, HEAD)]
```

### 4.2 Entities

| Entity | Field chính | Phạm vi sở hữu | Lưu ở đâu |
|---|---|---|---|
| `Connection` | `id`, `platform` (gitlab/github/linear), `transport` (cli/token), `host`, `tokenEnv` (**tên** biến, không phải giá trị) | user, máy | `work.json` |
| `View` | `id`, `connectionId`, `show` (issues/mrs/pipelines), `scope` (project/group/repo/team), `whose`, `team[]`, `columns[]`, `branch` | user | `work.json` |
| `WorkItem` | `ref` (`inv#36`, `app!1144`), `kind`, `title`, `state`, `labels`, `assignees`, `due`, `updatedAt`, `sha` (MR) | tracker | không lưu, đọc live |
| `Topic` | `slug`, `title`, files | project | `docs/insights/` |
| `Requirement` | `id` (`REQ-<AREA>-NN`), `text`, `priority` | topic | `docs/<slug>.json` |
| ~~`TestCase`~~ (bỏ, DI-1) | `id`, `title`, `requirement` (1 id, list, hoặc chuỗi phân cách), `type`, `priority`, `steps[]`, `expected`, `status`, `runs[]`, `automated` | topic | `testcases/<slug>.json` |
| ~~`Run`~~ (bỏ, DI-1) | `status`, `ran_at` ISO 8601, `commit`, `branch`, `run_note`, `evidence[]`, `mr`, `env` | test case, append-only | trong `runs[]` |
| `Diagram` | `file`, `ext`, `title` | topic (theo prefix `<slug>-`) | `diagrams/` |
| `Chart` | `file`, `ext`, `title` | topic (theo prefix `<slug>-`) | `charts/` |
| `Environment` | `name`, `url`, `account`, `note` (**không** password) | project | `environments.json` |
| `HostCapabilities` | `surfaces` (page/pane/inline), `composer`, `openUrl`, `cwd`, `locale`, `theme`, `write` | host | adapter khai báo lúc khởi động |

### 4.3 HostPort (contract UI ↔ host), gom từ những gì 2 bản hiện tại thực sự gọi

Đã grep `window.__cdxTabs.*` và `invoke("…")` trong S1, S2, S3:

| Method | Bắt buộc | omp | Codex (hiện tại) | Hermes (S6) | MCP App (S7) | Khi host không có |
|---|---|---|---|---|---|---|
| `invoke(cmd, args)` | có | Tauri invoke | `__cdxTabs.invoke` → controller | `ctx.rest` → `plugin_api.py` | `tools/call` (tool visibility `app`) | — |
| `addToChat(text)` (không gửi) | không | có | `__cdxTabs.addToChat` | `host.composer.insertText(null, text, {mode:'block'})` | `ui/message` (**gửi luôn**, xem BR-X04) | copy clipboard + toast |
| `openUrl(url, external)` | có | có | `open_url_external` | `host.navigate`/system | `ui/open-link` | `window.open` |
| `project()` (root đang mở) | có | có | `project` đọc state Codex | `host.state.cwd` | tham số tool | ô nhập path |
| `locale()` | có | có | `codex_locale` | state app | `hostContext` | `navigator.language` |
| `theme()` token | có | CSS var | `codex-theme.css` | `ui.*` / CSS var | `hostContext.styles` | theme mặc định |
| `surfaces` | có | page + pane | page (rail) + pane phải | `routes` + `sidebar.nav` + `panes` | inline/fullscreen | — |
| `fullPage`, `showBrowser` | không | — | có | — | `ui/request-display-mode` | bỏ qua |

### 4.4 Command contract (UI/host → core), có version

| Command | Quyền | Nguồn hiện tại |
|---|---|---|
| `work.cli {tool: glab|gh, args[]}` | read; ghi khi `work.write` | `controller.py:243`, `work.rs` |
| `work.http {url, method, auth, tokenEnv, body}` | read (GET, Linear query); ghi khi `work.write` | `controller.py:263` |
| `work.config.get / set` | local | mới (thay localStorage) |
| `insight.read {project}` | read | `controller.py:92`, `work.rs:312` |
| `insight.file {project, path}` (evidence) | read, chỉ trong `docs/insights/` | `controller.py:133` |
| `insight.stale {project, topic}` | read (`git log`) | `controller.py:186` |
| `insight.forRepo {remote}` (checklist MR) | read | `controller.py:209` |
| `insight.flowPrompt {project, topic, ask, ids?, env?, mr?}` | read, trả text prompt | `prompt.rs` |
| `insight.approve {project, topic, gate, subject}` | ghi 1 lượt duyệt; từ chối khi `subject` đã cũ (BR-I16) | `flow.rs` |
| `insight.delete {project, file}` | chỉ khi `insight.delete` bật | `work.rs:349` |
| `ping` → `{version, features, capabilities}` | — | `controller.py:420` |

### 4.5 State machine

**TestCase.status** (theo SKILL.md hiện tại):

```mermaid
stateDiagram-v2
  [*] --> untested
  untested --> pass: run thật
  untested --> fail: run thật
  untested --> blocked: thiếu precondition/env/gap spec-code
  pass --> fail: run mới (đánh dấu regressed)
  fail --> pass: run mới
  blocked --> pass
  blocked --> fail
  pass --> needs_rerun: commit của run khác HEAD hoặc head MR
  fail --> needs_rerun
  needs_rerun --> pass
  needs_rerun --> fail
```
`needs_rerun`, `regressed`, `flaky` là trạng thái **suy ra** khi hiển thị, không ghi vào file. `runs[]` chỉ append, không có transition nào xoá run.

**Capability `work.write` theo host:**

```mermaid
stateDiagram-v2
  [*] --> ReadOnly
  ReadOnly --> WriteEnabled: user bật trong settings của host (mỗi host riêng)
  WriteEnabled --> ReadOnly: user tắt
  note right of WriteEnabled
    merge: luôn confirm + gửi sha
    không bao giờ set auto-merge
  end note
```

### 4.6 Permissions

| Hành động | ReadOnly | WriteEnabled | Ghi chú |
|---|---|---|---|
| Xem issue/MR/pipeline/diff/job log | ✓ | ✓ | |
| Add to chat | ✓ | ✓ | không tự gửi (trừ MCP App, BR-X04) |
| Move cột, sửa title/label/body, close/reopen | ✗ | ✓ | re-read trước khi lưu (BR-W06) |
| Xem cảm xúc / thả, bỏ cảm xúc; đính kèm ảnh vào comment | ✓ / ✗ | ✓ | BR-W09, BR-W10 |
| Comment, approve/revoke | ✗ | ✓ | |
| Chạy, retry, hủy pipeline và job (kể cả job thủ công) | ✗ | ✓ + confirm | xác nhận ghi rõ dự án, ref, job. GitLab; GitHub mới có retry. Không có MCP tool |
| Merge | ✗ | ✓ + confirm | sha guard, chỉ khi GitLab báo mergeable |
| Xem Insight | ✓ | ✓ | |
| Xoá file Insight | ✗ | chỉ khi `insight.delete` bật | |

### 4.7 Data lifecycle

- `work.json`: tạo khi lưu view đầu tiên; migrate 1 lần từ `omp.work.*` (omp localStorage) và `localStorage` Codex; không bao giờ chứa token.
- File Insight: agent tạo và sửa; panel chỉ đọc (mặc định), trừ nút duyệt của quy trình (`insight.approve`, BR-I16); `runs[]` append-only; git là audit trail.
- Evidence: `docs/insights/evidence/<topic>/<case-id>.*`; retention theo git của project.

### 4.8 Ngôn ngữ và đóng gói (D3: Rust)

```
seamdeck/
  Cargo.toml                workspace
  crates/core               seamdeck-core: type insight.json/work.json (serde), CHK validator,
                            parser biên nhận QC, tracker gitlab/github/linear (reqwest + glab/gh argv),
                            git stale, guard read/write. Không có I/O UI.
  crates/cli                binary `seamdeck`: validate | serve | call | schema
  crates/cdp                inject ui bundle + host.js vào Codex qua CDP, bridge invoke (thay controller.py, ws.py, launcher.py)
  crates/mcp                P4, rmcp
  schema/                   *.schema.json sinh bằng `seamdeck schema` (schemars)
  ui/                       TS/JSX, build ra 1 bundle dùng chung mọi host
  hosts/codex/host.js       cầu nối trong renderer Codex
  hosts/hermes/             plugin.js + plugin_api.py (shim ≤ 80 dòng)
  hosts/omp/                hướng dẫn thêm dependency `seamdeck-core` vào src-tauri
  skills/insight-files/     SKILL.md (Agent Skills)
```

| Nhu cầu | Crate dự kiến | Ghi chú |
|---|---|---|
| JSON + schema | `serde`, `serde_json`, `schemars` | omp đang dùng `serde_json` |
| HTTP tracker | `reqwest` (rustls) | omp đang dùng `reqwest` 0.13 |
| CDP websocket | `tokio-tungstenite` | thay `ws.py` tự viết |
| MCP | `rmcp` | SDK chính thức, `modelcontextprotocol/rust-sdk` |
| File watcher (BR-I15) | `notify` | fallback poll 4 s |
| Gọi `glab`/`gh`/`git` | `std::process::Command` (argv, không shell) | giữ BR-W03 |

**Transport giữa host và core:** JSON-RPC 2.0 theo contract 4.4. omp gọi hàm Rust trực tiếp. Hermes shim và MCP nói với `seamdeck serve` qua Unix socket `$XDG_RUNTIME_DIR/seamdeck/serve.sock` (Windows: named pipe). Codex: `serve` giữ CDP và bridge `__cdxTabs.invoke`.

**Phát hành:** 1 tag = 1 version cho binary, wheel PyPI (`pipx install seamdeck`), npm (`npx seamdeck`), bundle UI và plugin Codex/Hermes.

---

## 5. Business rules

### Chung (X)
- **BR-X01** UI không gọi API nội bộ của host nào; mọi thứ qua `HostPort` (4.3). Kiểm được bằng lint chặn `window.OMP_*`, `__cdxTabs` trong `ui/`.
- **BR-X02** Core trả `ping.version` theo SemVer; adapter khai `requires: ">=1.0 <2"`; lệch major thì UI báo "cần cập nhật" thay vì chạy sai.
- **BR-X03** Secret không bao giờ tới UI, `work.json`, log hay storage của host. Token đọc từ env **lúc request** ở core; transport CLI dùng login sẵn của `glab`/`gh`.
- **BR-X04** `addToChat` chỉ đặt text vào composer, không gửi. Host chỉ có `ui/message` (MCP App, gửi thẳng) thì nút đổi nhãn thành "Gửi vào chat" và hỏi lại trước khi gửi.
- **BR-X05** Link chỉ mở `http(s)`; click thường mở browser của host, Shift/Ctrl/Cmd+click mở browser hệ thống (giữ hành vi S2).
- **BR-X06** UI theo ngôn ngữ của host app đang gắn vào: tiếng Anh (mặc định), tiếng Việt, tiếng Trung giản thể (`zh-*`, kể cả `zh-TW` tới khi có bản phồn thể). Ngôn ngữ khác rơi về tiếng Anh. Host đổi ngôn ngữ lúc đang mở thì UI đổi theo, không cần tải lại (`HostPort.onLocaleChange`; Codex đọc `<html lang>`, web đọc `languagechange`). Ngày giờ và thời gian tương đối định dạng theo ngôn ngữ UI, không theo trình duyệt. Chuỗi thiếu bản dịch thì rơi về tiếng Anh, không hiện key; catalog `zh` phải đủ mọi key (test chặn).
- **BR-X07** Một máy chỉ có **một** `seamdeck serve` cho mỗi user, giữ bằng lock file `$XDG_RUNTIME_DIR/seamdeck/serve.lock`. Mọi host ngoài process (Codex, Hermes, MCP, web) dùng chung bản đó. omp link crate trong process nhưng **không** mở CDP. Chỉ `serve` được giữ kết nối CDP tới Codex. Thay cho luật "runtime mới nhất thắng" hiện nay.
- **BR-X08** Mọi logic nghiệp vụ (parse và validate `insight.json`, CHK-ID, parser biên nhận QC, guard read/write, stale, MR match, gọi tracker) chỉ nằm trong `crates/core`. UI, `host.js` và shim không được lặp lại logic này.
- **BR-X09** Code runtime không phải Rust chỉ được phép ở các vị trí sau: `ui/` (TS/JSX), `hosts/codex/host.js` (cầu nối inject vào renderer), `hosts/hermes/plugin_api.py` (shim ≤ 80 dòng, chỉ stdlib, chỉ chuyển request sang `seamdeck serve`) và 2 module của plugin Claude Code `hosts/claude-code/hooks/{register.tsx,register.test.ts}` (Claude Code nạp module từ chính thư mục plugin nên không đặt được trong `ui/`; `/seamdeck` chỉ chạy `seamdeck web` rồi mở trình duyệt, vì plugin API không có webview). VS Code nạp `hosts/vscode/extension.js` và `hosts/vscode/server.js` từ VSIX để chuyển tiếp RPC qua socket. OpenChamber chạy `hosts/openchamber/service/main.js` như service của extension (tái dùng `server.js` của VS Code để nối socket `seamdeck serve`; panel là bundle của `ui/`). Các file test `hosts/vscode/test/{server,webview}.test.js`, `hosts/openchamber/test/service.test.js` và `hosts/zed/smoke.py` chỉ chạy lúc kiểm thử.
- **BR-X10** Binary `seamdeck` chạy không cần Python hay Node. Mỗi release build đủ 5 target (linux x64/arm64, macOS x64/arm64, windows x64) và phát hành cùng một version qua: GitHub Release, PyPI (wheel binary, maturin `bindings = "bin"`), npm (package theo nền tảng qua `optionalDependencies`).
- **BR-X11** `schema/*.schema.json` được **sinh** từ type Rust (schemars), không viết tay. File commit trong repo phải khớp file sinh ra.
- **BR-X12** Toast của UI là notification của OS, đi qua RPC `os.notify` của core (`notify-send` trên Linux/BSD, `osascript` trên macOS), nên host không phải tự làm toast. Text đi qua argv, không qua shell; markup bị escape. Core không gửi được (Windows, thiếu `notify-send`) thì UI hiện toast trong app cho tới hết phiên.
- **BR-X13** File UI tạo ra (ảnh đã chú thích) do core ghi, qua `files.save`; host không dùng `<a download>` (Electron lưu thẳng vào thư mục tải của nó, không hỏi). Cài đặt ở `work.json` → `files {saveDir?, ask}` (mặc định: thư mục tải của OS, `ask: true`), sửa ở Settings › Tải về (`files.get`, `files.set`, `files.pickDir`). `ask`: mở hộp thoại lưu của OS (portal trên Linux/BSD qua `rfd`, rồi `zenity`/`kdialog`/`yad`; Windows qua `rfd`; macOS qua `osascript`) bắt đầu ở `saveDir`, và nhớ thư mục user chọn làm `saveDir`. Không hỏi (hoặc máy không có hộp thoại): ghi thẳng vào `saveDir`, không bao giờ đè file có sẵn (`tên (1).png`). Tên file chỉ lấy basename, bỏ ký tự điều khiển/cấm; tối đa 50 MiB; chương trình nhận argv, không qua shell. Thư mục đã đặt bị xoá thì quay về thư mục mặc định.
- **BR-X14** Copy, "Gửi vào chat" và "Ship with agent" phải chạy trên mọi OS và mọi host, kể cả khung MCP App bị sandbox không có `clipboard-write`. Thứ tự: `navigator.clipboard`, rồi chọn text + `execCommand("copy")`, rồi RPC `os.copy` của core (`pbcopy` trên macOS; `wl-copy`, `xclip`, `xsel` trên Linux/BSD; text qua stdin, không qua shell; tối đa 1 MiB), rồi hộp thoại có sẵn text đã chọn để người dùng tự copy (Ctrl/⌘+C). Host web không dùng `os.copy` vì trình duyệt có thể ở máy khác server. Windows chưa có `os.copy`: hai bước đầu và hộp thoại vẫn chạy. Resource MCP App khai báo `_meta.ui.permissions.clipboardWrite` để host nào tôn trọng thì cấp thẳng quyền cho khung.

### Work (W)
- **BR-W01** Mặc định read-only: chỉ GET, Linear chỉ GraphQL query. Lệnh `glab api`/`gh api` có `-X` khác GET, `-f/-F/--field/--raw-field/--input` bị từ chối ở core (port nguyên luật từ `controller.py:230-240`).
- **BR-W02** Ghi chỉ chạy khi capability `work.write` bật cho host đó; core kiểm cờ, không tin UI.
- **BR-W03** Transport CLI chỉ chạy `glab api …` / `gh api …`, truyền argv, không qua shell.
- **BR-W04** View group GitLab gắn repo vào từng item (`inv#36`); Pipelines view bắt buộc đúng 1 project (GitLab chỉ list pipeline theo project). GitHub: Issue, Pull request (view Merge request) và Actions run (view Pipeline), mỗi view đúng 1 repo, không có group. Linear: chỉ Issue. Form view chỉ hiện lựa chọn nền tảng đó load được (`ui/src/work/platforms.ts`); core từ chối phần còn lại (`view_problems`).
- **BR-W05** Merge: chỉ bật khi tracker báo mergeable (GitHub `mergeable_state` clean/unstable/has_hooks); hỏi lại; gửi `sha` đang hiển thị (GitLab `sha`, GitHub `PUT pulls/:n/merge {sha}`); có push mới thì tracker từ chối (409) và UI báo "đã có commit mới". Không bao giờ set `merge_when_pipeline_succeeds` hay auto-merge. GitHub không gỡ approve được (chỉ admin dismiss) nên UI không hiện nút gỡ; Chạy lại = `rerun-failed-jobs` cho run lỗi.
- **BR-W06** Lưu ticket: đọc lại trước; `updated_at` khác lúc mở thì không ghi, hiện "Load latest" (optimistic concurrency, giữ hành vi S1).
- **BR-W07** Ticket mang nhiều nhãn cột thì nằm ở cột đầu tiên theo thứ tự board.
- **BR-W08** Gantt: có `due` thì lấy `due` làm mốc; không có thì từ `created` tới `closed`/`updated`, tối thiểu 3 ngày.
- **BR-W09** Thả cảm xúc ở mọi chỗ nền tảng cho: GitLab award emoji (issue, MR, mọi note, tên bất kỳ), GitHub reaction (issue, PR, comment, review, comment theo dòng; chỉ 8 loại của GitHub), Linear reaction (issue, comment). Đọc mọi subject của một drawer bằng 1 GraphQL query (core coi `api graphql -f query=<query>` và POST `/graphql` có body query là đọc, nên host read-only vẫn xem được); thả/bỏ là ghi, cần `work.write`. Id và tên emoji được kiểm regex trước khi ghép vào query.
- **BR-W10** Ảnh trong comment (issue, MR/PR): nút, dán hoặc kéo thả; core `work.upload {connId, project, name, data}` nhận bytes, kiểm magic bytes (PNG/JPEG/GIF/WebP, ≤ 10 MiB), tự dựng request: GitLab `POST projects/:id/uploads` (glab `--form file=@<bản sao tạm 0700 do core ghi>` hoặc multipart với token), Linear `fileUpload` rồi PUT lên URL ký sẵn không kèm token. UI không truyền path, URL hay token. GitHub không có API đính kèm file vào comment nên bị từ chối kèm lý do; nút ảnh tắt và nói rõ. `work.cli` vẫn cấm `-F`/`--form`.
- **BR-W11** Ghi native, vẫn qua `work.write` của host: tick checkbox (mô tả issue/MR, comment của mình), sửa MR/PR (tiêu đề, draft, nhánh đích, label, assignee, reviewer, mô tả), sửa/xoá/trả lời/resolve comment, line comment, gửi review (comment / approve / yêu cầu sửa). Mọi lần sửa đều đọc lại trước; bản server mới hơn thì không ghi (như BR-W06). Tick checkbox đổi đúng một dòng theo thứ tự task ngoài khối code; dòng đó đổi chữ thì từ chối và tải lại.
- **BR-W12** Comment: chỉ hiện sửa/xoá trên comment của chính mình (tracker vẫn là bên quyết quyền); review GitHub sửa được nhưng không xoá được; "Copy link" luôn có, link lấy từ tracker (GitLab `#note_<id>`, GitHub `html_url`). Line comment và review gắn HEAD đang hiển thị; có commit mới thì tracker/UI báo "đã có commit mới". GitLab "yêu cầu sửa" = GraphQL `mergeRequestRequestChanges` (cần GitLab ≥ 17), tóm tắt gửi kèm như một comment.


### Insight (I)
- **BR-I01** Root là `<project>/docs/insights/`; project chỉ có `.omp/insights/` vẫn đọc được (legacy).
- **BR-I02** *(sửa bởi `03`: bỏ `evidence/` nhị phân và account trong `environments.json`; root là `docs/insights/<topic>/insight.json` + `diagrams/` + `charts/`)* Chỉ đọc đúng các shape: `docs/<slug>.json`, `testcases/<slug>.json`, `diagrams/*.{mmd,mermaid,svg,png,html,excalidraw}`, `charts/*.{mmd,mermaid,svg,png,html,excalidraw}`, `environments.json`, `evidence/<topic>/*`. Không theo symlink, không đọc ra ngoài root.
- **BR-I03** Mỗi file ≤ 2 MB; tối đa 60 diagram/chart (gộp `diagrams/` và `charts/`). Vượt thì hiện thẻ lỗi kèm tên file, không làm sập panel.
- **BR-I04** JSON hỏng thì hiện thẻ lỗi của đúng file đó; các file khác vẫn hiện.
- **BR-I05** File có `"version"` lớn hơn bản core hỗ trợ thì vẫn đọc các field biết, kèm cảnh báo "format mới hơn". Không có `version` thì coi là v1.
- **BR-I06** Topic = slug. Diagram không bắt đầu bằng `<slug>-` vào nhóm "Unsorted".
- **BR-I07** ~~SUPERSEDED (xem `02` BR-N, `03` BR-Q)~~ Case nối requirement qua `requirement`; case không có id hợp lệ trong `docs/<slug>.json` thì vào nhóm "No requirement".
- **BR-I08** ~~SUPERSEDED (xem `02` BR-N, `03` BR-Q)~~ `runs[]` chỉ append. Status hiển thị = run cuối. **Regressed** = run cuối `fail` và có ít nhất 1 run `pass` trước đó. **Flaky** = trong N run gần nhất có cả pass và fail xen kẽ (N = 4, `[PLACEHOLDER]`, sếp chốt).
- **BR-I09** ~~SUPERSEDED (xem `02` BR-N, `03` BR-Q)~~ Run có `commit` khác HEAD của checkout (hoặc head của MR trên trang MR) thì hiện "cần chạy lại".
- **BR-I10** ~~SUPERSEDED (xem `02` BR-N, `03` BR-Q)~~ Bộ case quá 14 ngày mà chưa case nào chạy thì gập lại, gắn nhãn "chưa dùng".
- **BR-I11** Render an toàn: SVG qua `<img>` data URL, HTML trong `<iframe sandbox="">`, Mermaid ở `securityLevel: strict`, Excalidraw thành SVG tĩnh. Không chạy script của file.
- **BR-I12** `environments.json` không được có password/token; core từ chối hiển thị field tên `password|token|secret` (hiện `***`).
- **BR-I13** ~~SUPERSEDED (xem `02` BR-N, `03` BR-Q)~~ Ghép MR với topic theo thứ tự: REQ id trong title/branch/description của MR > file đổi chứa slug > từ trùng với title case.
- **BR-I14** Stale: liệt kê commit đã đổi file có tên chứa slug hoặc từ đầu title, tính từ lúc file topic được ghi (chỉ `git log`, read-only).
- **BR-I16** Quy trình của topic (`delivery`, quyết định S12 đến S15 ở `05`): core suy ra bước hiện tại từ file và git, không ai tự đặt bước. Người dùng duyệt bằng nút trên trang (`via: panel`) hoặc bằng lời do agent ghi lại (`via: quote`). Nút duyệt là đường ghi duy nhất của panel ngoài `insight.delete`: hiện nội dung sẽ duyệt, hỏi lại một lần, và chỉ thêm vào `approvals`.
- **BR-I17** Mọi prompt giao việc cho agent do core viết (`prompt.rs`), UI chỉ xin và đưa vào chat theo BR-X04.
- **BR-I15** Làm mới: có file watcher thì dùng, không thì poll 4 s; đang mở panel mới poll.

### 5.3 CLI tools
- `ladder <rev>`: các branch và release tag (đuôi `v`) chứa commit. UAT luôn `null`: repo không có marker deploy, và suy đoán sẽ báo deploy không xảy ra.
- `verify --topic T "<cmd>" --covers G1,G2`: chạy `sh -c`, ghi `docs/insights/<T>/guard.json` (canonical, append-only) với `id/run/covers/exit/commit/at/mode`. `guards --topic T` báo receipt stale khi file covered đổi giữa commit và HEAD. Exit code của `verify` theo guard: 0 khi guard qua, 1 khi guard fail (receipt vẫn được ghi), 2 khi sai tham số. Đây là self-asserted, không phải verdict; từ 0.9.0 gate `full` đòi mỗi check `pass` khớp diff phải có receipt (`05` S11).
- `verify --topic T --check CHK-<TOPIC>-NN --source S --run-id R --covers G1,G2 --evidence URL[,URL]`: cùng lệnh nhưng nêu check/source/run id/evidence. Key trùng (`source/run_id/check/commit/covers/evidence/exit`) không tạo bản ghi mới; `covers` rỗng để scope unknown.
- `verify --topic T (--junit F… | --ctrf F…) --commit SHA --evidence URL[,URL] [--root DIR]`: đọc report, không chạy lệnh. Check có `automated` khớp nguyên vẹn một đường dẫn file test (tính từ `--root`, mặc định gốc repo), tên suite/classname, module pytest dạng chấm, hoặc suite nextest của file `<crate>/tests/x.rs` thì nhận `status`, `evidence`, `commit`, `checked_at`, `by` = agent harness `ci`, kèm receipt `source=ci`, `mode=report`. Có test hỏng là `fail`; không hỏng và có test đạt là `pass`; toàn skip hoặc không khớp thì giữ nguyên và liệt kê. Report không sửa `fail` người ghi (kể cả report hỏng, để lần pass sau không lật được). `pass` từ report không đè `fail` ở cùng commit hay `pass` người ghi ở cùng commit; không gì đè verdict ở commit mới hơn. Exit 0 mọi kết quả đạt, 1 có check hỏng, 2 không ghi được gì. DTD bị từ chối. Report không được ký.
- **Nguồn chứng minh** (`gate` → `checks.proof`, `insight.read` → `proof`, giao diện): mỗi `pass` thuộc một trong `ci` (receipt từ report), `run` (receipt lệnh đã chạy), `person`, `claimed` (chỉ tự khai), `contradicted` (có lượt chạy hỏng ở cùng commit). Nhãn `ci` là `source` receipt tự khai.
- `evidence --topic T --file F`: nhập JSONL `seamdeck.evidence/1` offline, không chạy lệnh, không đổi branch. Mỗi line bắt buộc `schema`, `source`, `run_id`, `check`, `commit` (hex 7–40), `result` (`pass`/`fail`/`blocked`), `covers` (mảng ít nhất 1 glob); `evidence` mảng http(s), optional. Lỗi một dòng (scope rỗng, URL non-http, commit sai, field lạ type) → exit 1 và **không ghi gì**. Import lại cùng source/run/check/commit/covers/exit là duplicate, không sinh bản ghi trùng.
- `accounts [--env uat|staging|prod] [--project P]`: metadata pool (`id/project/env/role`), không đọc/print secret; `prod` trả `requires_confirmation: true` và `ask first`. Mật khẩu nằm ở store bí mật hiện có của team, ngoài repo.

---

## 6. Acceptance criteria

### Chung
- **AC-X01 (conformance)** Given repo fixture `fixtures/insight-demo` (3 topic, 20 case, 2 diagram, 1 JSON hỏng) và một GitLab mock, When mở Work và Insight trên từng adapter (omp, Codex, Hermes, web), Then số topic, số case theo status, số diagram, số issue theo cột **giống nhau** trên mọi adapter, và thẻ lỗi JSON xuất hiện đúng 1 lần.
- **AC-X02** Given repo mới clone sạch, không có `~/Work/omp-desktop`, When chạy lệnh build, Then build xong và test pass.
- **AC-X03** Given `ui/` có dòng gọi `window.__cdxTabs` hoặc `window.OMP_`, When chạy lint, Then lint fail.
- **AC-X04** Given core v2.0 và adapter khai `>=1.0 <2`, When mở panel, Then hiện "cần cập nhật adapter", không gọi lệnh nào.
- **AC-X05** Given đặt `GITLAB_TOKEN`, When dò toàn bộ `work.json`, localStorage của host, log core, response mọi lệnh, Then không chỗ nào chứa giá trị token.
- **AC-X06** Given host có composer, When bấm Add to chat, Then text nằm trong composer và **chưa gửi**. Given host MCP App, When bấm, Then hiện hộp xác nhận trước khi gửi.
- **AC-X07** Given omp, Codex và Hermes cùng mở, When đếm process `seamdeck serve` và kết nối tới port CDP 9230, Then đúng 1 process và đúng 1 kết nối.
- **AC-X08** Given host locale `vi` (hoặc `zh-CN`), Then nhãn UI tiếng Việt (hoặc tiếng Trung) và ngày giờ cùng ngôn ngữ; chuỗi thiếu dịch hiện tiếng Anh, không hiện key. Given host đổi `en` → `zh` lúc đang mở, Then nhãn đổi theo mà không tải lại.
- **AC-X09** Given máy sạch không có `python3` và `node`, When tải binary từ GitHub Release và chạy `seamdeck validate fixtures/insight-demo`, Then chạy xong và in đúng số topic/check.
- **AC-X10** Given tag release, When CI chạy xong, Then có artifact cho đủ 5 target; trên linux x64 cả `pipx install seamdeck` lẫn `npx seamdeck --version` đều in cùng version với tag.
- **AC-X11** Given repo, When CI chạy `cargo fmt --check`, `cargo clippy -- -D warnings`, `cargo test` và lệnh sinh schema, Then tất cả pass và `git diff --exit-code schema/` không có thay đổi.
- **AC-X12** Given repo, When liệt kê file `.py`/`.js`/`.ts` không nằm trong `ui/`, `hosts/codex/host.js`, `hosts/hermes/plugin_api.py`, các file Claude Code, VS Code, OpenChamber và Zed nêu ở BR-X09, `build/`, `test/`, `docs/design/` (prototype thiết kế, không ship, core không chạy; sếp chốt 2026-12-11), Then danh sách rỗng; `plugin_api.py` ≤ 80 dòng và chỉ import stdlib. Ngoại lệ còn lại: `schema/ts/*.ts` do `ts-rs` sinh, chỉ chứa `import type`/`export type` (không có lệnh chạy lúc runtime); check kiểm từng file (P1f, quyết định Type 2 ngày 2026-12-11).

### Work
- **AC-W01** Given read-only, When gửi `work.cli` với `-X POST` hoặc `work.http` method PUT hoặc GraphQL `mutation`, Then core trả `PermissionError`, tracker không nhận request.
- **AC-W02** Given read-only, Then UI không hiện nút move/edit/comment/approve/merge/retry.
- **AC-W03** Given `work.write` bật trên Hermes và tắt trên Codex, When thử move cột trên Codex, Then bị từ chối; trên Hermes thì chạy.
- **AC-W04** Given MR mergeable và có commit mới sau khi mở drawer, When bấm Merge và xác nhận, Then GitLab từ chối do sha lệch, UI báo "đã có commit mới", MR chưa merge.
- **AC-W05** Given ticket bị người khác sửa sau khi mở, When Ctrl+S, Then không ghi gì và hiện "Load latest".
- **AC-W06** Given view group GitLab, Then mỗi item có tiền tố repo (`inv#36`). Given Pipelines view chọn group, Then form báo bắt buộc 1 project.
- **AC-W07** Given `work.json` chưa có và omp localStorage có `omp.work.views`, When mở Work lần đầu, Then thấy đúng các view đó và `work.json` được tạo không chứa token.
- **AC-W08** Given ticket không `due`, mở ngày 01/12, đóng ngày 02/12, Then Gantt vẽ 3 ngày.

### Insight
- **AC-I01** Given symlink `docs/insights/docs/x.json → /etc/passwd`, Then core không đọc và không hiện nội dung.
- **AC-I02** Given 1 file 3 MB, Then thẻ lỗi "vượt 2 MB" cho file đó, các file khác vẫn hiện. Given 61 diagram, Then hiện 60 cùng thông báo giới hạn.
- **AC-I03** Given file `"version": 2` có thêm field lạ, Then các field v1 vẫn hiện, kèm cảnh báo format mới hơn.
- **AC-I04** ~~SUPERSEDED (xem `02` AC-N, `03` AC-Q)~~ Given case có runs `[pass, fail]`, Then gắn nhãn regressed. Given `[pass, fail, pass, fail]`, Then flaky.
- **AC-I05** ~~SUPERSEDED (xem `02` AC-N, `03` AC-Q)~~ Given run cuối có `commit` khác HEAD, Then case hiện "cần chạy lại".
- **AC-I06** Given SVG chứa `<script>` và HTML có `<script>`, Then không script nào chạy (kiểm bằng `console`/side effect).
- **AC-I07** Given `environments.json` có field `password`, Then giá trị hiện `***`.
- **AC-I08** ~~SUPERSEDED (xem `02` AC-N, `03` AC-Q)~~ Given MR description có `Covers REQ-PV-01`, Then trang MR trong Work hiện checklist topic `payroll-v2` với case của REQ-PV-01 lên đầu.
- **AC-I09** Given agent ghi thêm 1 case khi panel đang mở, Then case xuất hiện trong ≤ 5 s mà không reload.
- **AC-I10** Given read-only, Then không có nút xoá; gửi `insight.delete` thì core từ chối.
- **AC-I11** ~~SUPERSEDED (xem `02` AC-N, `03` AC-Q)~~ Given skill `insight-files` cài trên Codex, Claude Code và Hermes, When yêu cầu agent "viết test case cho spec X", Then file sinh ra pass JSON Schema v1.

### BR → AC

| BR | AC | | BR | AC |
|---|---|---|---|---|
| X01 | X03, X01 | | W05 | W04 |
| X02 | X04 | | W06 | W05 |
| X03 | X05 | | W07 | X01 (fixture nhiều nhãn) |
| X04 | X06 | | W08 | W08 |
| X05 | thủ công: click/Shift+click trên từng host | | I01 | X01 (fixture `.omp/insights`) |
| X06 | X08 | | I02 | I01 |
| X07 | X07 | | I03 | I02 |
| X08 | X01 (mọi host cùng số liệu vì chỉ có 1 logic) | | | |
| X09 | X12 | | | |
| X10 | X09, X10 | | | |
| X11 | X11 | | | |
| W01 | W01, W02 | | I04 | X01 |
| W02 | W03 | | I05 | I03 |
| W03 | W01 (argv có `;rm`) | | I06, I07 | X01 |
| W04 | W06 | | I08 | I04 |
| | | | I09 | I05 |
| | | | I10 | X01 (fixture set cũ) |
| | | | I11 | I06 |
| | | | I12 | I07 |
| | | | I13 | I08 |
| | | | I14 | unit test `insight.stale` trên repo git fixture |
| | | | I15 | I09 |
| C3 / delete | I10 | | Skill | I11 |

---

## 7. Lộ trình và đóng 2 repo cũ

**Không** xoá repo (không đảo ngược được; marketplace Codex đang clone từ URL đó). **Archive** (đảo ngược được, vẫn clone được, S10).

| Phase | Nội dung | Exit criteria |
|---|---|---|
| P0 Contract + spike Rust | Repo mới, Cargo workspace; `crates/core` có type `insight.json` v1 + CHK validator; `schemars` sinh `schema/`; `seamdeck validate`; `skills/insight-files`; fixture; CI build wheel Linux bằng maturin (chứng minh đường phát hành) | AC-X02, AC-X09 (linux), AC-X11, AC-Q09 |
| P1 Core + UI | Port `work.rs` (501 dòng) + logic `controller.py` (584) + `10-model.js` (258) vào `crates/core`; `seamdeck serve` (JSON-RPC); UI sang TS, bỏ phụ thuộc `OMP_*`, viết lại hoặc giữ kèm NOTICE ~660 dòng của upstream | AC-X03, AC-X12, AC-W01..W08 (web adapter) |
| P2 Host chính | `crates/cdp` thay `controller.py` + `ws.py` + `launcher.py` (tương đương v0.1.2, gồm Fast theo D5); Hermes plugin + shim; omp-desktop bỏ `work.rs`, thêm dependency `seamdeck-core`; release đủ 5 target | AC-X01, AC-X07 trên 3 host; AC-X10 |
| P3 Migrate + archive | (1) README + description 2 repo cũ ghi "Moved to `seamdeck`"; (2) release v0.1.3 cuối cho 2 plugin cũ: script `uninstall.sh` gỡ `codex-panels` + hướng dẫn cài bản mới; (3) xử lý `codex-fast-plugin` (D5); (4) archive | 0 máy còn chạy 2 controller CDP cùng lúc; `codex-fast` vẫn chạy |
| P4 Mở rộng | `crates/mcp` (rmcp) + MCP App (Claude Desktop, VS Code, Codex inline), web fallback, Antigravity | AC-X01 trên host mới |

**Rủi ro lớn nhất khi đóng repo (blue team):** runtime `codex-panels` hiện dùng chung cho **3** plugin, kể cả `codex-fast-plugin` (`controller.py:388-433` có `fast_get/fast_set`, luật "runtime mới nhất thắng"). Nếu archive 2 repo và cài runtime mới với tên service khác mà không xử lý Fast, máy sẽ có 2 controller cùng bám port 9230 và inject trùng, hoặc Fast mất controller. Bằng chứng quyết định: chạy AC-X07 + bấm nút Fast sau khi migrate trên chính máy sếp.

---

## 8. Recommendations (**đã duyệt 2026-12-10**; D1 chốt `seamdeck`; D3 đổi sang Rust)

| # | Gap / quyết định | Đề xuất mặc định | Căn cứ | Phương án khác + trade-off |
|---|---|---|---|---|
| D1 | Tên sản phẩm, repo, tên tính năng "Insight" hay "Insights" | **`seamdeck`** (chốt 2026-12-11, thay `seamseal`; xem D10 trong `README.md`); tính năng `Work` và `Insight` (số ít, theo cách sếp gọi); folder dữ liệu vẫn là `docs/insights/` để không phá file đã có | Đổi folder là one-way door với mọi repo đã có dữ liệu | Đổi cả folder thành `docs/insight/`: gọn tên nhưng phải migrate dữ liệu ở mọi project |
| D2 | 1 repo hay nhiều repo | **1 monorepo** `seamdeck`: `schema/ core/ ui/ hosts/* skills/`, release 1 version | Hiện 2 repo copy y hệt `runtime/` và `src/core` (`diff -rq` không ra khác biệt) nên phải có luật "runtime mới nhất thắng" | 2 repo tính năng + 1 repo core: rõ ranh giới nhưng 3 lần release, vẫn có lệch version; 2 repo tự vendor core: giữ nguyên nợ hiện tại |
| D3 | Ngôn ngữ core | **Rust cho mọi thứ trừ UI** (chốt 2026-12-10, thay Python 3.11 stdlib). UI giữ TS/JSX; còn 2 cầu nối không phải Rust: `host.js` và shim `plugin_api.py` (BR-X09). Chi tiết mục 4.8 | omp đã có backend Rust (`work.rs` 501 dòng) nên bỏ được bản Python trùng; 1 binary không cần Python/Node; MCP có SDK chính thức `rmcp` 3.13.0; schema khoá bằng type `serde` + `schemars`; Codex cũng viết bằng Rust (`codex-rs`) | Python stdlib: không phải build, nhưng còn 2 bản logic và cần Python ≥ 3.11 (`tomllib`). UI bằng Rust/WASM (Leptos/Dioxus): đã loại vì Hermes nhận component React (`sdk.d.ts`), Codex nhận JS inject, Mermaid là JS |
| D4 | Work có ghi không | **Read-only mặc định, `work.write` bật theo từng host** (C1) | Least privilege (NIST SP 800-53 AC-6); hard rule "không auto-merge" | Read-only tuyệt đối: an toàn nhất nhưng mất move/edit/merge đang dùng hằng ngày trên omp; ghi mặc định: tiện nhưng mọi host inject (CDP) đều có quyền ghi |
| D5 | `codex-fast-plugin` | **Gộp Fast vào `hosts/codex` như một feature nhỏ** rồi archive luôn repo Fast | Nó sống nhờ chung runtime CDP; tách riêng thì lại có 2 controller | Giữ Fast độc lập và tự mang runtime riêng: phải đổi port/tên service để khỏi đụng nhau |
| D6 | Host ưu tiên ở P2 | **Codex (CDP) + Hermes (SDK) + omp (in-tree)** | Hermes có SDK chính thống đủ page/pane/rail/composer (S6); Codex và omp là 2 chỗ sếp đang dùng | Đưa MCP App lên P2: phủ Claude Desktop/VS Code ngay, nhưng chỉ inline theo lượt tool call, không có panel dock (S7) và Codex chưa gọi được tool của app (#55167 OPEN) |
| R1 | Format không có version | Thêm `"version": 1` + JSON Schema | Chuẩn hoá contract (SemVer 2.0.0) | — |
| R2 | Config Work lưu trong localStorage từng host | `$XDG_CONFIG_HOME/seamdeck/work.json` | XDG Base Directory Spec | Giữ localStorage: mỗi host một bộ view khác nhau |
| R3 | Codex chỉ cắm được qua CDP (mọi process cùng user điều khiển được Codex khi port mở) | Giữ CDP cho Codex nhưng ghi rõ cảnh báo; theo dõi Codex mở UI extension API; song song chuẩn bị MCP App | README hiện tại đã cảnh báo rủi ro này | — |
| R4 | ~~Ngưỡng flaky~~ (không còn `runs[]`, bỏ) | `[PLACEHOLDER]` N = 4 run gần nhất | Không có chuẩn ngành cố định; Google dùng chạy lại nhiều lần để phát hiện flaky | sếp chốt N |
| R6 | Rust tốn build đa nền tảng | CI matrix 5 target bằng maturin-action/cargo-dist; P0 chỉ chứng minh linux x64, P2 mới đủ 5 | ruff phát hành 18 wheel binary trên PyPI; biome phát hành npm theo nền tảng (`@biomejs/cli-linux-x64`…) | Chỉ GitHub Release: đơn giản nhưng user phải tự đặt binary vào PATH |
| R5 | Bản quyền phần lấy từ upstream | Viết lại ~660 dòng hook/i18n/icon cho sạch "độc bản"; nếu giữ thì kèm `NOTICE` MIT | Điều khoản MIT yêu cầu giữ copyright notice | Giữ nguyên + NOTICE: nhanh, hợp lệ |
| R6 | Antigravity | Để P4; cần kiểm Antigravity có render MCP Apps không | Chưa kiểm, xem mục "Chưa biết" | Viết VS Code extension webview riêng |

### Chưa biết và cách kiểm
- Antigravity desktop có render MCP App không: cài 1 MCP server mẫu từ `modelcontextprotocol/ext-apps` rồi gọi tool.
- Codex có sắp mở UI extension API không: theo dõi openai/codex issues/changelog; hiện chưa thấy.
- Có ai ngoài sếp đang cài 2 plugin không: 0 star, 0 fork, 0 issue, **nhưng** `traffic/clones` 14 ngày gần nhất (đo 2026-12-10): `codex-work-plugin` 57 lượt / 44 nguồn, `codex-insights-plugin` 70 / 48, `codex-fast-plugin` 29 / 22. Một phần là `codex plugin marketplace` trên máy sếp tự fetch, phần còn lại chưa rõ là bot hay người dùng thật. Vì vậy P3 bắt buộc có README "Moved" và release cuối kèm script gỡ, không archive thẳng.
- Tui chưa mở UI live của 2 plugin trên Codex ở lượt này; hành vi UI trong spec lấy từ code và README.
