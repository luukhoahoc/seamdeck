# 06. Lộ trình mở rộng cho open source (Đề xuất, CHƯA chốt)

Người viết: Lia, 2026-12-12. Nguồn: chat Gemini của sếp Học (`Thiết lập seamdeck.pdf`; vòng 1 lúc 00:19 có 4 trang, vòng 2 lúc 01:27 có 13 trang), đối chiếu với repo ở `60a6ebc` cộng phần P2 chưa commit. Chưa có mục nào ở đây là quyết định: tới khi sếp chốt các câu ở §6, `04` vẫn thắng.

## 0. Thước đo giữ nguyên

Mọi đề xuất phải qua 3 lọc đã chốt: D9 (plugin, không làm harness), D13 (chỉ giữ sự thật về topic/issue), D14 (agent tự lấy ngữ cảnh và tự ghi điều đã chốt, người không phải copy/dán).

Gemini chẩn đoán đúng: seamdeck không thiếu lõi. Thứ còn thiếu là **đường cài dưới 1 phút** và **thứ người chưa cài cũng thấy được**. Gemini không biết P2a–c đã xong, và không đọc code (tự nói vậy ở trang 6), nên vài gợi ý trùng việc đã làm hoặc giả định lệnh chưa có.

## 1. Vòng 1: đối chiếu 6 gợi ý

| # | Gợi ý | Đã có trong repo | Qua D14? | Đề xuất |
|---|---|---|---|---|
| G1 | `seamdeck_record_open_item` | Còn mở ở `04` §5.2 | Có: gặp chỗ mơ hồ thì agent ghi lại để hỏi người, không tự bịa | **Làm ở P2** (P2h). Đi chung đường ghi với `record_decision` (BR-C04), thêm thao tác `resolve` |
| G2 | `seamdeck_preflight` trước khi agent báo xong | Logic có sẵn: `insight::coverage` (`insight.rs:242`), `insight::stale` (`insight.rs:338`) | Có | **Gộp vào gate** (§2). Không làm tool riêng |
| G3 | Đọc JUnit/CTRF thành kết quả check (`seamdeck verify`) | `check.automated` có ở `model.rs:97`; spec `03` Q-5 để Phase 3 | Có: evidence do máy ghi, agent không tự khai `pass` | **Kéo lên P2.5**. Map theo `automated`; muốn `pass` phải có `commit` và link artifact CI (giữ BR-N03) |
| G4 | `seamdeck init` + `seamdeck new <issue-url>` | Chưa có. Hiện phải tự gõ `claude mcp add …` / `codex plugin marketplace add …` | `init`: không phải tính năng cho agent, nhưng là điều kiện để có người dùng. `new`: có (dựng topic từ đề bài, khỏi copy) | `init` **gắn vào P2f** (chưa có binary phát hành thì `init` vô nghĩa). `new` để **P3** |
| G5 | GitHub-first + host VS Code/Cursor | Work đã đọc GitHub (`work/`); conformance P2g mới tính GitLab mock | Host mới: trung tính | Thêm **GitHub mock vào P2g**. Webview VS Code/Cursor để **P4** cùng MCP App (giữ D6) |
| G6 | Sticky comment trên PR/MR (`ci-comment`) kiểu Codecov | Không | **Không**: đây là báo cáo cho reviewer, cùng loại M1 đã bỏ ở D14 | Gác. Nếu sếp vẫn muốn vì lý do lan truyền: chỉ in Markdown ra stdout, CI tự post, seamdeck không giữ token (giữ D4). Xem Q1 |

## 2. Vòng 2: định vị 3 lớp, vòng khép kín, gate

### 2.1 Sếp hỏi: dồn nhiều thứ vậy có làm sản phẩm loãng và khó làm UI không?

Không loãng, với điều kiện giữ **1 luật ranh giới**: core (Rust) chỉ phán những gì máy đo được chính xác từ repo và git (cộng phần đọc tracker để lấy refs). Thứ gì cần "gu" để chấm (code có slop không, mô tả MR có sáo không, ticket viết có tốt không) thì giao cho skill, để AI của host tự chấm theo rubric rồi ghi kết quả về qua CLI/MCP. Gemini cũng kết luận vậy, và luật này khớp D9/D14.

Đề xuất định vị: **"Git-native context and verification gate for any coding agent"**, gồm 3 lớp:

| Lớp | Là gì | Có gì |
|---|---|---|
| Core | Rust CLI + MCP, trọng tài cứng (exit 0/1) | `context`, `record_*`, `gate`, `verify`, `validate` |
| Skills | Playbook theo chuẩn agentskills, `init` cài vào mọi host | `insight-files` (đã có), `seamdeck-ship`, `unslop-diff`, `unslop-mr` |
| Deck | UI chỉ để quan sát | Work + Insight như hiện tại, **không thêm trang nào**: thêm 1 dải Gate trong MR drawer và 1 nút Ship |

UI không khó, vì không mở trang cấu hình rule, không có thư viện prompt, không có bảng hygiene. Luật nằm trong file và skill; UI chỉ hiện kết quả.

### 2.2 Vòng khép kín (Insight → Work → Agent → Gate → Evidence)

Đồng ý với khung của Gemini. Từng chặng ánh xạ vào repo như sau:

| Chặng | Gemini đề xuất | Hiện có | Còn thiếu |
|---|---|---|---|
| Insight → Work | Từ open item/check dựng bản nháp issue, người duyệt rồi mới tạo; `seamdeck link` ghi ref ngược vào topic | `work.write` tắt mặc định (D4), `addToChat` (BR-X04) | `issue draft`, `link`: **P3** |
| Work → Agent | Nút "Ship with agent" chèn prompt mẫu vào composer, không tự gửi | `addToChat` + `seamdeck_context` | Mẫu prompt nằm trong core (mọi host dùng chung) + nút: **P2j** |
| Agent → Gate | Chạy `seamdeck gate` trước khi báo xong, fail thì sửa lại | `validate`, `--against`, `stale`, `coverage` | `gate` gom các hàm trên: **P2i** |
| Gate → Evidence → Work | `record_check` kèm commit + URL; xuất bảng sang MR; QC trả biên nhận | `record_check`, comment QC (spec `03`) | `seamdeck export --format mr` **chưa có** (spec `03` BR-Q08 có, code thì không): **P2k** |
| Sau khi ship | `seamdeck hygiene` | Không | Xem §2.4 |

### 2.3 Lỗi trong bản `gate.rs` của Gemini (trang 6–14)

Khung `GateInput → evaluate_gate → GateReport` (hàm thuần, test không cần git, `violations[].fix` để agent tự sửa) thì nên giữ. Phải sửa 6 chỗ:

1. **Mode `full` đòi mọi check của topic đều `pass`** (`in_scope = true`). Như vậy cả check layer `qc` cũng bị đòi, trong khi QC chỉ trả kết quả sau khi có MR (spec `03`), nên gate trước MR luôn đỏ. Sửa: phạm vi = check còn hiệu lực, có `covers` khớp diff, và `layer != qc`.
2. **Tiêu chí "fresh" là `commit == HEAD`**: chặt hơn cách `insight::stale` đang làm (`insight.rs:330`). Hiện tại, check có `covers` chỉ stale khi file nằm trong `covers` đổi sau commit đó; check không có `covers` mới dùng luật `commit == HEAD` (BR-N08). Giữ cách hiện tại, nếu không thì mỗi commit chỉ sửa docs cũng bắt ghi lại mọi check.
3. **Tự kiểm lại schema/evidence/`by.kind`**: `validate.rs` đã làm (`validate.rs:399`, `:430` kiểm URL http(s); BR-S02). Gate gọi `validate` + `against`, không viết lại.
4. **Kiểm mô tả MR bằng `contains("TODO")` và tên heading**: dễ báo nhầm (TODO nằm trong code block) và mỗi repo một mẫu MR. Chỉ giữ 1 luật cứng: mô tả MR có nhắc `ref`. Phần còn lại giao skill `unslop-mr`.
5. **Giả định có `seamdeck export --format mr`**: lệnh này chưa có. Chặng 5 của prompt ship phụ thuộc P2k.
6. **Cần thêm crate `toml` cho `.seamdeck.toml`**: hiện `crates/core/Cargo.toml` mới có `globset`. Xem §2.5.

Exit code: `validate` đang dùng 0/1 (`main.rs:183-185`); gate giữ 0 = pass, 1 = có vi phạm, 2 = lỗi tham số/git.

### 2.4 Hygiene sau khi ship

- **Giữ** (là sự thật của topic, đúng D13): MR đã merge mà topic vẫn còn open item `open` hoặc check `not_verified`. Đi chung gate, chế độ `--post-merge`, **P3** (cần Work đọc trạng thái merged).
- **Gác**: issue/MR mở quá N ngày, MR có commit mới sau lần xuất bảng. Đây là báo cáo quản lý; tracker đã làm, và D14 đã bỏ loại này.

### 2.5 `.seamdeck.toml`

Đề xuất: **chưa tạo ở P2**. Gate chạy bằng mặc định trong code (bỏ qua `docs/**`, `**/*.md`, các lockfile phổ biến; mode mặc định `lite`), cộng cờ `--ignore <glob>` / `--mode`. Chỉ thêm file (khi đó mới cần crate `toml`) khi có repo thứ hai cần ghi đè thật (YAGNI). Nếu làm thì file chỉ có `[gate]`; `[mr]`/`[hygiene]` không cần vì §2.3.4 và §2.4. Xem Q7.

### 2.6 Testcase và skill

- **Testcase**: không quay lại sinh test case từng bước. Spec `02` đã có số đo (136 kịch bản, 0 lần chạy). Giữ trục Brief → Checks → `automated`.
- **Skill**: `seamdeck-ship` chính là prompt ship (§2.2) viết thành skill. `unslop-diff`/`unslop-mr` dựng lại từ các skill sếp đang dùng (`antislop-code`, `unslop-anything`); **kiểm licence** trước khi đóng gói vào bản OSS.

## 3. Chỗ thiếu Gemini không thấy (từ repo)

1. ~~**P2a–c chưa commit**~~ Đã commit 2026-12-12 theo nhóm phase (P2a–c, P2h–n), xem `docs/plan/p2.md`.
2. **P2e omp và P2g conformance** còn mở. **P2d Hermes** chưa có trên `main`; **P2f release** đã có CLI Linux x64 trên PyPI và npm, chưa đủ 5 target (`docs/plan/p2.md`).
3. **Chưa kiểm**: một lượt agent trong Codex gọi tool thật; `cwd` mà Codex đưa cho MCP process; live locale; `xdg-open` khi chạy service.
4. **Sẵn sàng open source**: README đã có cách cài và chạy nhanh; spec tiếng Việt, người ngoài đọc `docs/overview.md` (tiếng Anh); có `CONTRIBUTING.md`; còn thiếu ảnh demo và lockup trên README.
5. **Tên trên registry**: `seamdeck` đã phát hành `0.1.0` trên [PyPI](https://pypi.org/project/seamdeck/0.1.0/) và [npm](https://www.npmjs.com/package/seamdeck/v/0.1.0), chỉ Linux x86_64/glibc. Chưa phát hành trên crates.io và chưa có listing trên MCP Registry.

## 4. Lộ trình đề xuất

| Phase | Slice | Nội dung | Cổng kiểm |
|---|---|---|---|
| P2 | **P2-0** ✅ | Commit P2a–c + logo theo slice; sửa README Status | `cargo test`, `pnpm test`, CI xanh trên `main` |
| P2 | **P2h** ✅ | `seamdeck_record_open_item` (`add`/`resolve`) | Như Record exit ở `04` §4: ghi sai thì file không đổi; Insight hiện OI mới trong ≤ 5 s |
| P2 | **P2i** ✅ | `gate::evaluate` (hàm thuần) + `seamdeck gate [--ref] [--topic] [--base] [--mode lite\|full] [--json]` + MCP `seamdeck_gate` (chỉ đọc) + RPC `insight.gate` → dải Gate trong MR drawer, thay dòng coverage | Fixture: diff 5 file, 3 có `covers`, 1 check stale theo `insight::stale`, 1 blocker mở, 1 check `qc` chưa verify → `full` báo đúng 2 uncovered/1 stale/1 blocker, **không** báo check `qc`; exit 1; cây file không đổi |
| P2 | **P2j** ✅ | Mẫu prompt ship trong core + nút "Ship with agent" ở Issue drawer (chỉ chèn, không gửi) + skill `seamdeck-ship` | Prompt có đủ ref/url/topic/branch/mode; không host nào tự gửi (BR-X04) |
| P2 | **P2o** | Quy trình dự án trong topic: `delivery` (S12 đến S15), `seamdeck flow`, MCP `seamdeck_record_flow`, luật `delivery.*` trong gate, thanh quy trình ở Topic, Issue drawer và MR drawer, prompt theo từng bước | Một việc thật đi hết quy trình bằng hai phiên agent khác nhau, gate `full` exit 0 |
| P2 | **P2k** ✅ | `seamdeck export --topic --format mr\|csv` (BR-Q08, 8 cột) | Snapshot bảng đúng thứ tự cột; check `retired` không xuất hiện |
| P2 | **P2l** ✅ | `seamdeck init` (source base `base.json` + `MAP.md`) + `seamdeck map` / `seamdeck_map` (spec `07`, D15) | `init --check` exit 1 khi module/docs đổi; chạy lại giữ purpose đã sửa |
| P2 | **P2m** ✅ | Work ghi native trên GitLab/GitHub/Linear: tick checklist, sửa MR/PR, comment (sửa, xoá, trả lời, copy link, resolve, theo dòng), review, reaction, ảnh trong comment, PR + Actions GitHub, auto-complete người/label | Chạy thật trên sandbox: GitLab 23/23, Linear 18/18, GitHub PR test; dữ liệu test đã dọn |
| P2 | **P2n** ✅ | Tiếng Trung, toast qua OS, xem ảnh, tải về (nhớ thư mục), error boundary theo trang, settings mới | vitest + chạy tay trên Codex |
| P2 | P2d, P2e | Như `p2.md` | AC-X12, AC-X01 |
| P2 | P2f + **setup** | Release 5 target; `seamdeck setup [--dry-run]` (D15: tên `init` đã dùng cho P2l) dò claude/codex/omp/hermes (và cursor/windsurf nếu có config MCP), in ra việc sẽ làm, hỏi rồi mới ghi; chạy lại không đổi gì; cài kèm skill pack | Máy sạch: cài → `setup` → agent gọi được `seamdeck_context` trong ≤ 60 s |
| P2 | P2g + **GitHub** | Conformance thêm GitHub mock | Cùng số liệu GitLab/GitHub trên web/Codex/Hermes/omp |
| P2.5 | **verify** ✅ | `seamdeck verify --junit FILE \| --ctrf FILE --commit SHA --evidence URL` → cập nhật check có `automated` khớp; gate `full` dùng kết quả này | Fixture JUnit 3 case (pass/fail/skip) → 2 check đổi, `skip` giữ nguyên; thiếu `--evidence` thì từ chối (BR-N03) |
| P3 | **new**, **issue draft/link**, **post-merge**, OSS | `seamdeck new <issue-url>`; draft issue từ OI/check + `link` ghi ref; `gate --post-merge` (§2.4); skill `unslop-diff`/`unslop-mr`; `docs/overview.md` tiếng Anh, CONTRIBUTING, demo | Topic sinh ra qua được `seamdeck validate`; draft không bao giờ tự tạo issue khi `work.write` tắt |
| P4 | Host mới | MCP App, webview VS Code/Cursor, Antigravity; `ci-comment` nếu Q1 = làm | AC host như `01` §7 |

Vẫn gác (không đổi): dashboard báo cáo, chi phí token (M5), bộ nhớ sở thích người dùng (D13), hygiene theo tuổi issue/MR (§2.4), sinh test case từng bước.

## 5. Logo

Đã chốt (Q4): monogram `sd` ghép mảnh puzzle, forest `#25372B` + mint `#82BCA3`. Đã dùng ở favicon web, brand sidebar, rail và menu Codex, plugin card (`docs/brand/README.md`).

## 6. Cần sếp chốt

- ~~**Q2**~~ Chốt 2026-12-12: P2h–P2k làm trước host Hermes/omp. Core/CLI/MCP đã xong (`docs/plan/p2.md` As built P2h–P2k); còn dải Gate trong MR drawer và nút Ship ở Issue drawer.
- **Q6** Lấy định vị 3 lớp (§2.1) làm câu mở đầu của README, và cho `gate` thay `preflight`?
- **Q7** `.seamdeck.toml`: chưa làm ở P2, chỉ dùng mặc định + cờ (đề xuất); hay làm ngay theo bản của Gemini?
- **Q3** Kéo JUnit/CTRF từ P3 lên P2.5?
- **Q1** `ci-comment`: gác (đề xuất, vì trái D14) hay làm ở P4 dạng chỉ in ra stdout?
- ~~**Q5**~~ Chốt 2026-12-28: có `docs/overview.md` tiếng Anh, spec giữ tiếng Việt.
- ~~**Q4**~~ Chốt 2026-12-12: dùng logo `sd`.
