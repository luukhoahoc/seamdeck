# 04. Lộ trình sau P1: agent context + 2 field schema (Accepted 2026-12-10, đổi theo D14 ngày 2026-12-11)

Người viết: Lia. Duyệt: sếp Học, 2026-12-10 23:43 ("chọn cả 5 module vào lộ trình và có thêm 2 field"); đổi phạm vi 2026-12-11 17:27 (D14: gác M2/M3/M5, M4 thành MCP tool, M1 thu thành một dòng trong MR drawer).
File này thắng `01`–`03` khi mâu thuẫn.

## 0. Nguyên tắc: plugin, không phải harness (D9)

`seamdeck` **không** dựng harness hay agent runner mới. Nó là plugin gắn vào các harness phổ biến (omp, Codex, Claude Code, Hermes, Antigravity…) để hỗ trợ. Không tính năng nào được spawn, lập lịch, chạy hay dừng agent; mọi thao tác "điều khiển" chỉ là mở/nhảy tới thứ host đã có (session, worktree, issue, MR).

**Ranh giới dữ liệu (D13, chốt 2026-12-11):** seamdeck chỉ giữ sự thật của topic/issue trong repo (`docs/insights/`). Sở thích, quy ước và cách làm việc của người dùng thuộc hệ memory của harness; không tính năng nào lưu, suy diễn hay đồng bộ chúng.

## 1. Vì sao đổi lộ trình (D14, chốt 2026-12-11)

Bản 2026-12-10 thêm 5 module (M1 Review packet, M2 Agent board, M3 Release seal, M4 Context pack, M5 Spend). Xem wireframe xong, sếp Học đánh giá: M1, M2, M3, M5 là trang báo cáo cho người (reviewer, lead, release), không làm việc dùng agent tốt hơn và không giúp agent hiểu ngữ cảnh. M4 đúng hướng nhưng sai hình thức: một trang để người copy rồi dán cho agent.

Thước đo mới cho mọi tính năng: **agent có tự lấy được ngữ cảnh đúng, và tự ghi lại được điều đã chốt, mà người không phải copy/dán không?** Tính năng không qua được câu này thì gác.

Số liệu nền (≤ 90 ngày tại 2026-12-10, giữ từ bản trước): 10% team có các agent dùng chung một góc nhìn về codebase (Sourcegraph Big Code 2026, 2026-11-16); 93% dev cần AI ghi nguồn (Stack Overflow Developer Survey 2026, 2026-10-06). Chưa hỏi dev/QC thật nào; pilot kiểm.

## 2. Hai field schema thêm vào P0 (Type 1 sau P1)

| Field | Kiểu | Bắt buộc | Quy tắc |
|---|---|---|---|
| `check.covers` | `string[]` | Không | Glob đường dẫn tương đối gốc repo mà check này phủ (vd. `apps/crm/src/partner/**`). Cấm đường dẫn tuyệt đối, cấm `..`. Thiếu hoặc rỗng = **chưa biết phủ gì**, không phải "phủ tất cả" |
| `check.by` | object `{kind, name?, harness?, session?}` | Khi `status` là `pass`/`fail` | `kind`: `agent` \| `human`. `harness`: `omp`/`codex`/`claude-code`/`hermes`/`antigravity`/… (chuỗi tự do, không enum). `session`: ID phiên của host nếu có. **Thay** `by` dạng chuỗi trong `02` §5 |

- **BR-S01** `seamdeck validate` báo lỗi khi `covers` có glob sai cú pháp, đường dẫn tuyệt đối hoặc `..`.
- **BR-S02** `pass`/`fail` thiếu `by.kind` → lỗi (cùng nhóm với BR-N03 thiếu evidence).
- **BR-S03** `by.kind = agent` + `pass` vẫn là verdict `self`; verdict `qc` không bao giờ lấy từ file (giữ `03`).

## 3. Phạm vi sau D14

| Mục | Quyết định | Phase | Ghi chú |
|---|---|---|---|
| **Agent context (MCP)** | **Làm.** Thay M4. Agent tự gọi tool, không có trang riêng | **P2**, kéo phần tối thiểu của `crates/mcp` từ P4 lên | §3.1 |
| **"Chưa có check phủ" trong MR** | **Làm, thu gọn.** Thay M1: một dòng trong khối Insight của MR drawer, không phải trang | **P2** | §3.2 |
| M1 Review packet (trang riêng) | Bỏ | | Thay bằng §3.2 |
| M2 Agent board | **Gác** | | Herdr/Kanban đã làm việc này |
| M3 Release seal | **Gác** | | Báo cáo cho người, không đụng agent |
| M4 Context pack (trang riêng) | Bỏ | | Thay bằng §3.1 |
| M5 Spend | **Gác** | | Cổng spike nhiều khả năng không qua (< 3/5 host đo được usage) |

"Gác" = không lên lộ trình, không làm UI, không viết BR/AC. Muốn mở lại phải có bằng chứng từ pilot và một quyết định mới.

### 3.1 Agent context qua MCP

Tên tool dùng `_` vì một số client chỉ nhận `[a-zA-Z0-9_-]`. Ba tool, cho mọi agent có MCP (Claude Code, Codex CLI, omp, Hermes, Antigravity). Tool đọc/ghi `docs/insights/` trong repo (D13), **không** đụng tracker (ghi tracker vẫn theo `work.write`, D4) và **không** lưu gì về người dùng.

| Tool | Vào | Ra / làm gì |
|---|---|---|
| `seamdeck_context` | `cwd` (tuỳ chọn, mặc định thư mục server được mở; nâng lên git top level); `topic`, `ref` hoặc `branch` (tuỳ chọn, mặc định suy từ branch hiện tại) | Topic khớp: Brief, các quyết định **đang có hiệu lực** (bỏ cái đã bị `supersedes`), open item còn mở, tóm tắt checks (đếm theo trạng thái + check stale so với `HEAD`), link nguồn của từng dòng. Không khớp topic nào thì trả `null` kèm lý do, không đoán |
| `seamdeck_record_decision` | `cwd`, `topic`, `decision`, `why`, `sources[]`, `supersedes?` | Append vào `decisions` (id kế tiếp, `at` = giờ hiện tại, `by` = agent + harness + session). Chạy validator trước khi ghi; sai thì không ghi |
| `seamdeck_record_check` | `cwd`, `topic`, `id`, `status`, `evidence[]`, `commit`, `checked_at?` | Cập nhật đúng check đó. Giữ BR-N03/BR-S02: `pass`/`fail` thiếu evidence hoặc thiếu `commit` thì từ chối. Verdict QC không bao giờ ghi qua tool này (BR-S03) |

- **BR-C01** Khớp topic theo thứ tự: tham số `topic` → `ref` → issue ref suy từ tên branch (quy ước `<type>/<iid>-…` hoặc `refs` của topic chứa branch) → không khớp. Nhiều topic khớp thì trả danh sách tên, không gộp.
- **BR-C02** Mỗi dòng trong `context` có nguồn (link hoặc `D-xx`/`OI-xx`); dòng thiếu nguồn vẫn trả nhưng gắn `source: null`, agent không được coi là đã xác minh.
- **BR-C03** `context` nhắm dưới 6.000 byte JSON gọn (khoảng 1.500 token), gửi đúng dạng gọn đã đo. Vượt thì báo `truncated: true` và cắt lần lượt: danh sách dài trong Brief, `not_verified_list`, quyết định của topic khác, `flow.missing` (giữ 3 dòng, ghi `missing_more`), phần phụ của quyết định (`at_file`, `at`, `quote` khi đã có `source`, mọi chỗ `affects` trừ chỗ `todo`), rồi `goal` (giữ ít nhất 300 ký tự). Câu quyết định, lý do và open item không bao giờ cắt, nên topic nhiều quyết định vẫn có thể vượt.
- **BR-C04** Hai tool `record_*` khoá thư mục topic, đọc lại, sửa, chạy validator rồi ghi atomic (file tạm + rename); sai thì không ghi gì. File ra dạng canonical (BR-Q11), field lạ được giữ nguyên.
- **BR-C05** Không tool nào tự chạy khi người dùng chưa cài: MCP server chỉ đăng ký khi host bật seamdeck; harness vẫn hỏi quyền như mọi tool ghi file.

### 3.2 "Chưa có check phủ" trong MR drawer

Trong khối Insight của MR drawer (đã có ở P1h): thêm một dòng **"N file đổi chưa có check phủ"** = file trong diff MR không khớp glob `covers` nào của các check thuộc topic tham chiếu MR. Bấm vào thì mở danh sách file. Thiếu `covers` ở mọi check thì ghi "chưa biết phủ gì", không ghi 0.

## 4. Cổng kiểm

- **Context exit:** Given fixture `insight-demo` ở branch có issue nằm trong `refs` của topic RL, When agent gọi `seamdeck_context` với `cwd` repo, Then nhận Brief của RL, quyết định D-02 (không có D-01 vì đã bị thay), OI-01, mỗi dòng có nguồn; branch không khớp topic nào thì nhận `null` + lý do.
- **Record exit:** `record_decision` với `supersedes: "D-02"` thêm D-03 và file vẫn qua `seamdeck validate`; trang Insight hiện D-03 trong ≤ 5 s (AC-I09). `record_check` `pass` không evidence bị từ chối với mã lỗi BR-N03, file không đổi.
- **Coverage exit:** Given MR sửa 5 file, 3 file nằm trong `covers`, Then dòng hiện "2 file đổi chưa có check phủ" và liệt kê đúng 2 file.
- **Thứ tự:** **P0 → P1 → P2 (host + MCP context + dòng coverage) → P3 (migrate/archive) → P4 (MCP App, host mới)**.

## 5. Còn mở

1. Quy ước tên branch → issue ref cho BR-C01: chỉ `<type>/<iid>-slug`, hay đọc thêm trailer trong commit.
2. Có cần tool thứ tư `seamdeck_record_open_item` ngay P2 không, hay agent ghi open item qua skill `insight-files` như hiện tại.
3. BR-C03 để 1.500 token; topic nhiều quyết định vẫn vượt vì câu quyết định và lý do không bị cắt.

## 6. Ngôn ngữ theo lớp (D11, chốt 2026-12-11)

| Lớp | Ngôn ngữ | Quy tắc |
|---|---|---|
| Core (`crates/core`, `cli`, `cdp`, `mcp`) | **Rust** | Mọi logic nghiệp vụ: schema, validator, tracker, git, guard read/write, agent context (§3.1) |
| Adapter host (`hosts/*`) | Ngôn ngữ **host bắt buộc** | Chỉ 3 việc: nạp UI, chuyển `invoke` sang `seamdeck serve` (JSON-RPC) hoặc link `seamdeck-core`, khai báo HostCapabilities (§4.3 của `01`). **Không logic nghiệp vụ**, mỗi adapter ≤ ~150 dòng |
| UI (`ui/`) | **TypeScript + TSX** | Build bằng esbuild ra 1 bundle ESM/host; output là JS thuần. Hermes: React để external (dùng React của app, chỉ import `react/jsx-runtime`). Host không có React thì bundle kèm |
| Type dùng chung | Sinh từ Rust | Type TS của contract sinh từ type Rust, không viết tay; CI báo lỗi khi file sinh ra lệch |

Adapter theo host:

| Host | Cách gắn | Ngôn ngữ adapter |
|---|---|---|
| omp (Tauri) | Link `seamdeck-core` in-process | Rust |
| Codex desktop | `crates/cdp` inject UI + `host.js` | Rust + JS |
| Hermes desktop | `plugin.js` (ESM, không JSX syntax) + shim `plugin_api.py` ≤ 80 dòng | JS + Python |
| Claude Code, Codex CLI, agent CLI khác | MCP server `crates/mcp` + skill + hook gọi binary | Rust |
| Antigravity | Plugin (`plugin.json` + sidecar) gọi `seamdeck serve` | JS |

Tham chiếu: `agy-powertools` 2.20.1 viết UI bằng JS thuần dựng DOM (`lib/native-ui.js` 12.320 dòng, `lib/native-panels.js` 12.223 dòng; 1 file `.jsx` 22 dòng build qua esbuild). Chạy tốt cho 1 host; seamdeck chọn TSX vì nhiều trang × 5 host cần type check contract và component dùng lại.

Chưa kiểm: bundle TSX nạp vào Hermes plugin và inject vào Codex; cơ chế sidecar của Antigravity gọi binary ngoài.
