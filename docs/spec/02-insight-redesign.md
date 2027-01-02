# Insight: phân tích lại, bỏ test case kiểu QC, định nghĩa lại cho mọi vị trí

Người viết: An (BA). Ngày 2026-12-10. Trạng thái: **Ngừng dùng từ 2027-01-02**, sổ Insight đã gỡ khỏi code; giữ lại để tra lịch sử. Bổ sung cho `01-core-spec.md`: thay **C2**, **BR-I07..I10**, **AC-I04/I05/I08/I11** của bản đó.

## 1. Kết luận

Test case dạng "kịch bản từng bước", như cách Insight đang làm, **không cần** cho dev và cũng không phải chỗ QC làm việc. Thứ cần giữ là **danh sách điều phải đúng (check) kèm bằng chứng**, mỗi acceptance criterion một dòng.

Đề xuất định nghĩa lại Insight là **sổ tin cậy của một đầu việc**: mở ra là trả lời được 3 câu trong khoảng 1 phút:
1. Agent hiểu đúng việc chưa?
2. Cái gì đã được chứng minh, bằng gì?
3. Còn gì đang chờ tôi (hoặc ai đó) quyết?

## 2. Bằng chứng từ dữ liệu thật

Trên máy sếp chỉ có đúng **1 bộ** dữ liệu Insight: `<app-repo>/.omp/insights/` (1 topic pilot). Tui đã dò toàn bộ ổ đĩa, không có `docs/insights/` ở repo nào.

| Đo | Kết quả | Ý nghĩa |
|---|---|---|
| Số test case | 136 (2 case/requirement, 68 requirement) | Một spec tạo ra 136 kịch bản. Không ai đọc hết |
| Kích thước | `testcases/<topic>.json` 100 KB, lớn gần gấp đôi spec `docs/<topic>.json` 57 KB | Phần test còn nặng hơn phần cần hiểu |
| Đã chạy | **0 case có `runs`**. 89 `untested`, 47 `blocked` | Chưa lần nào dùng tới phần run history, regressed, flaky |
| Case viết theo API BE | 54% case có bước `GET/POST/PUT…` gọi endpoint BE | Với dev FE thì đó là test của BE, giải thích vì sao sếp "không biết coi để làm gì" |
| Lý do `blocked` | Phần lớn là thiếu môi trường, quyền, seed data, hoặc BE chưa có (vd. "Cần mock server", "403 thiếu quyền ghi", "Cần Backend bổ sung bảng…") | Đây là **việc cần ai đó xử lý**, không phải trạng thái test. Đang bị giấu trong 47 dòng test |
| Kết quả đã kiểm bị lạc chỗ | Vài `blockedReason` ghi "Đã xác nhận nhánh âm 400 (mã lỗi BE)…" | Đã kiểm một phần nhưng không có run, không có evidence: thông tin có giá trị nằm sai chỗ |
| Chia sẻ | `.omp/` nằm trong `.gitignore` (dòng 43) | Ngoài máy sếp không ai thấy. BE, QC, BA không dùng được |
| Lần sửa cuối | 2026-11-12, đứng yên gần 4 tuần | |

Song song đó, quy trình thật của team đã có chỗ lưu kết quả kiểm: quy trình ship của team (§2a) yêu cầu **mỗi AC có ít nhất 1 artifact** (ảnh trước/sau, ảnh từng bước, log), AC không chạy được thì ghi "not exercised + reason" vào MR. Testcases của Insight đang là một hệ thống thứ hai, song song và không nối với hệ thống này.

## 3. Mỗi vị trí cần gì từ Insight

| Vị trí | Câu hỏi khi mở Insight | Cần thấy | Testcases hiện tại có đáp ứng không |
|---|---|---|---|
| Dev (FE/BE) | Làm gì, đâu là phần của tui, làm xong chưa, còn kẹt gì | Brief, các check của layer mình, open item chặn mình, diagram | Không: lẫn case BE/FE, mỗi case vài bước, không biết case nào thuộc ai |
| Lead / reviewer | MR này đã chứng minh những AC nào, bằng chứng đâu, rủi ro gì | Check kèm evidence + commit, decision, check đã cũ so với HEAD | Một phần (trang MR), nhưng 0 run nên trống |
| QC | Dev/agent đã tự kiểm gì, chỗ nào chưa kiểm để tui đào sâu | Check có trạng thái "not verified" kèm lý do, evidence, môi trường | Không: QC có bộ case và tool riêng (`qc-defect-classes-contract`); kịch bản do agent sinh trùng với việc của QC |
| BA / PO | Requirement nào đã xong và có bằng chứng, câu hỏi nào đang chờ tôi | Độ phủ requirement → check, open question có owner | Không: câu hỏi mở bị giấu trong `blocked` |
| Việc không phải code (HR, kế toán, research, báo cáo) | Kết quả agent đưa ra đúng không, dựa trên nguồn nào | Brief, claim cần đúng kèm nguồn/đối chiếu, chỗ chưa chắc | Không: model chỉ dành cho phần mềm (steps, API, commit) |

## 4. Benchmark: thời AI người ta giữ gì

| Nguồn | Họ giữ gì | Họ không giữ gì |
|---|---|---|
| Kiro specs ([kiro.dev/docs/specs](https://kiro.dev/docs/specs/)) | `requirements.md` (user story + acceptance criteria dạng EARS), `design.md` (kiến trúc, sequence diagram), `tasks.md` | Không có file test case từng bước. Kiểm bằng acceptance criteria và property-based test |
| GitHub Spec Kit ([github/spec-kit](https://github.com/github/spec-kit)) | spec → plan → tasks; bug fix: nguyên nhân đã đánh giá, fix có phạm vi, **verification được ghi lại** | Không có test case thủ công |
| ISTQB CTFL v4.0, ch. 4 | Checklist-based testing và exploratory testing là kỹ thuật chính thức, dùng khi tài liệu chưa đủ hoặc thay đổi nhanh | Test case chi tiết chỉ đáng viết khi được chạy lặp lại nhiều lần |
| ADR (Nygard 2011; MADR) | Mỗi quyết định: context, decision, consequences, status (proposed/accepted/superseded) | |
| RAID log / BABOK v3 (Assumptions, Constraints, Issues) | Câu hỏi, giả định, blocker đều có owner và hạn | |
| Quy trình ship của team (§2a) | AC → artifact; "not exercised + reason" | |

Hướng chung: tài liệu cho người đọc gồm **yêu cầu + tiêu chí kiểm + thiết kế/diagram + quyết định + bằng chứng kiểm**. Kịch bản chạy lặp lại thì đưa thành **test tự động trong repo**, vì máy chạy được và luôn đúng với code. Kịch bản thủ công là việc của QC, nằm trong tool của QC.

## 5. Insight mới: 5 khối, mỗi khối trả lời 1 câu

```mermaid
flowchart LR
  B[Brief<br/>Việc gì, vì sao, phạm vi] --> C[Checks<br/>Điều phải đúng + bằng chứng]
  B --> O[Open items<br/>Câu hỏi, giả định, blocker, ai xử lý]
  O -->|đã chốt| D[Decisions<br/>Chốt gì, ai chốt, thay cái nào]
  D --> C
  B --> M[Map<br/>Flow, state, ERD]
  C -. so commit với HEAD/MR .-> S{{Stale: cần kiểm lại}}
  W[Work: issue/MR] <-->|refs| B
```

| Khối | Câu trả lời | Nội dung | Thay cho |
|---|---|---|---|
| **Brief** | Agent hiểu việc thế nào | Mục tiêu, actor, trong phạm vi / ngoài phạm vi, nguồn (link), `refs` tới issue/MR. Dài tối đa 1 màn hình | `docs/<slug>.json` `summary` + `sections` (34 section là quá dài cho brief, chuyển thành link nguồn) |
| **Checks** | Đã chứng minh được gì | Mỗi AC/requirement một check, câu dạng pass/fail. Field: `id`, `text`, `layer` (fe/be/qc/data/any), `how` (1 dòng: UI, API, unit test, đối chiếu số liệu…), `status`, `evidence[]`, `commit`, `checked_at`, `by` (agent/người), `automated` (đường dẫn test) | `testcases` (136 kịch bản) + `requirements` |
| **Open items** | Còn chờ gì, chờ ai | `kind` (question/assumption/blocker/risk), `text`, `owner` (BE/BA/QC/PO/tên), `blocks` (id các check bị chặn), `status` open/resolved, `resolution` | 47 `blockedReason` + mục "chỗ tài liệu khác nhau" |
| **Decisions** | Đã chốt gì | `id`, `decision`, `why`, `by`, `at`, `supersedes`, link nguồn (comment GitLab, Lark) | Hiện không có chỗ, đang nằm rải rác trong chat |
| **Map** | Nhìn tổng thể ra sao | Diagram Mermaid/SVG/Excalidraw như hiện tại | Giữ nguyên `diagrams/` |

### 5.1 Check thay test case như thế nào

| | Test case cũ | Check mới |
|---|---|---|
| Đơn vị | 1 kịch bản (precondition + steps + expected) | 1 điều phải đúng, thường 1 check/AC |
| Ví dụ | TC-EF-01 và TC-EF-02 cho REQ-EF-01, mỗi cái 2 bước API | `CHK-EF-01` "Confirm đơn tạo đúng 1 fulfillment", `layer: be`, `how: API` |
| Bị chặn | `status: blocked` + `blockedReason` | `status: not_verified` + link tới open item `OI-03 blocker owner: BE "cần mock server"` |
| Có kết quả | `runs[]` append (chưa dùng lần nào) | Lần kiểm cuối + `commit` + `evidence`. Lịch sử xem trong git log của file |
| Kiểm lặp lại | Chạy lại kịch bản bằng tay | `automated: apps/web/.../confirm.test.ts`, CI chạy |
| Edge case | 51 case `edge` riêng lẻ | Gộp vào check của AC, hoặc thành check riêng nếu là AC thật. Phần còn lại là việc exploratory của QC |

### 5.2 Mỗi vị trí nhìn cùng dữ liệu theo cách riêng (lens)

| Lens | Mặc định hiện | Dùng cho |
|---|---|---|
| **Build** (dev) | Brief, check lọc theo `layer` của mình, open item đang chặn mình, Map | Bắt tay vào code, biết khi nào xong |
| **Review** (lead) | Check của MR đang mở: evidence, check stale theo head MR, decision mới | Duyệt MR. Nằm trong drawer MR của Work |
| **Verify** (QC) | Check `not_verified` và lý do, evidence đã có, môi trường | Biết chỗ nào cần tự kiểm, xuất bảng sang MR/tool QC |
| **Decide** (BA/PO) | Open item `owner` = mình, độ phủ requirement → check | Trả lời câu hỏi, chốt quyết định |

### 5.3 Dùng cho việc không phải code

Giữ đủ 5 khối, chỉ đổi nghĩa của Checks:
- **Payroll / tài chính:** check = "Tổng lương tháng 11 khớp bảng công ±0 đồng", `how: đối chiếu file X`, evidence = file đối chiếu.
- **Research / báo cáo:** check = mỗi claim quan trọng, evidence = link nguồn sơ cấp.
- **HR / vận hành:** check = điều kiện quy trình (đủ chữ ký, đúng hạn), evidence = file/ảnh.

`commit` thì không bắt buộc. Không có git thì tính stale theo `checked_at` so với ngày nguồn thay đổi.

## 6. Business rules (thay BR-I07..I10 của spec gốc)

- **BR-N01** Một topic có đúng 1 Brief. Brief vượt ~1 màn hình (`[PLACEHOLDER]` 400 từ) thì panel cảnh báo.
- **BR-N02** Check là câu kiểm được pass/fail. Mỗi requirement/AC có ít nhất 1 check. Panel cảnh báo khi một topic vượt `[PLACEHOLDER]` 3 check/requirement hoặc 40 check/topic.
- **BR-N03** `status` của check: `not_verified` (mặc định), `pass`, `fail`. Có `pass`/`fail` thì bắt buộc có `evidence` (≥1) và `checked_at`. Nếu thiếu, panel hiện `not_verified` kèm cảnh báo "thiếu bằng chứng".
- **BR-N04** Kết quả suy ra từ đọc code không phải `pass` (giữ quy tắc của skill cũ).
- **BR-N05** Không có trạng thái `blocked` trên check. Check bị chặn thì `not_verified` và trỏ tới open item qua `blocks`.
- **BR-N06** Open item bắt buộc có `kind` và `owner`. `resolved` thì bắt buộc có `resolution`. Nếu resolution là một lựa chọn thì phải tạo kèm 1 decision.
- **BR-N07** Decision chỉ thêm mới, không sửa nội dung. Muốn đổi thì tạo decision mới có `supersedes`.
- **BR-N08** Check `pass/fail` có `commit` khác HEAD (hoặc khác head MR trong lens Review) thì hiện "cần kiểm lại". Không có `commit` thì so `checked_at` với lần đổi nguồn gần nhất.
- **BR-N09** Topic có `refs` (vd. `crm#12`, `app!1500`) thì drawer issue/MR trong Work hiện Insight của topic đó. Đây là điểm nối Work ↔ Insight, thay cho cách ghép theo REQ id/từ khoá (BR-I13 cũ, chỉ giữ làm fallback).
- **BR-N10** Kịch bản từng bước không lưu trong Insight. Check chạy lặp lại thì ghi đường dẫn test tự động vào `automated`.
- **BR-N11** "Add to chat" của lens Review/Verify tạo bảng AC → check → evidence theo format "Trước | Sau" của quy trình ship, để dán thẳng vào MR.
- **BR-N12** Dữ liệu cũ (`testcases/*.json`) vẫn đọc được: mỗi requirement → 1 check (status lấy theo case tệ nhất), mỗi `blockedReason` → 1 open item `kind: blocker`, owner `unknown`. Chỉ hiển thị, không tự ghi đè file cũ.

## 7. Acceptance criteria

- **AC-N01** Given topic pilot convert từ dữ liệu cũ, When mở lens Build với `layer = fe`, Then chỉ thấy check FE và open item chặn chúng, không thấy check chỉ gọi API BE.
- **AC-N02** Given check `pass` không có evidence, Then panel hiện `not_verified` + "thiếu bằng chứng".
- **AC-N03** Given 47 case `blocked` cũ, When đọc qua BR-N12, Then số open item `blocker` = số `blockedReason` khác nhau, mỗi cái trỏ đúng check của requirement tương ứng.
- **AC-N04** Given open item `resolved` không có `resolution`, Then panel báo lỗi dữ liệu ở đúng item đó.
- **AC-N05** Given check `pass` ở commit `abc123`, HEAD là `def456`, Then hiện "cần kiểm lại".
- **AC-N06** Given topic có `refs: ["app!1500"]`, When mở MR !1500 trong Work, Then tab Insight hiện checks + evidence của topic.
- **AC-N07** Given lens Review, When bấm Add to chat, Then composer nhận bảng Markdown AC | check | status | evidence, chưa gửi.
- **AC-N08** Given topic không phải code (không có git, check có `how: đối chiếu file`), Then panel hiện đủ 5 khối, stale tính theo `checked_at`.
- **AC-N09** Given skill `insight-files` mới, When agent được yêu cầu "viết insight cho issue X", Then file sinh ra pass JSON Schema, không có field `steps`, mỗi requirement có ≥1 check, mỗi blocker là open item có owner.
- **AC-N10** Given 1 decision có `supersedes: D-02`, Then D-02 hiện gạch ngang, link sang decision mới.

| BR | AC | | BR | AC |
|---|---|---|---|---|
| N01 | unit test cảnh báo độ dài | | N07 | N10 |
| N02 | N09, unit test cảnh báo số lượng | | N08 | N05, N08 |
| N03 | N02 | | N09 | N06 |
| N04 | review skill (không test tự động được) | | N10 | N09 |
| N05 | N03, N09 | | N11 | N07 |
| N06 | N04, N09 | | N12 | N03, N01 |

## 8. Bỏ gì, giữ gì, chuyển đi đâu

| Thành phần hiện tại | Quyết định | Lý do |
|---|---|---|
| `testcases/` có steps, preconditions | **Bỏ** khỏi Insight. Đọc dữ liệu cũ qua BR-N12 | 0 run, trùng việc của QC, không dành cho dev |
| `runs[]`, regressed, flaky | **Bỏ**. Chỉ giữ lần kiểm cuối + git history | Flaky/regression là việc của CI |
| Traceability REQ → TC | **Giữ, đổi tên**: requirement → check | Đây là phần BA/PO cần |
| Stale theo commit | **Giữ** | Lead/QC cần |
| Checklist MR | **Giữ, nâng cấp** qua `refs` + lens Review | Điểm nối với Work |
| `environments.json` | **Giữ** cho lens Verify | |
| `docs/<slug>.json` dài 34 section | **Rút** thành Brief + link nguồn | Nguồn đầy đủ đã có ở spec/Lark/GitLab |
| `diagrams/` | **Giữ nguyên** | |
| `charts/` | **Giữ** — tab Charts trong insight | Số liệu, trend, hình nhanh; panel trước chỉ đọc `diagrams/` nên tab này mới thêm |
| Decisions, Open items | **Thêm mới** | Thời AI, phần người cần làm nhất là quyết định. Hiện chưa có chỗ lưu |

## 9. Quyết định (đã chốt 2026-12-10)

DI-1 **Bỏ** · DI-2 **commit `docs/insights/`** · DI-3 **1 topic = 1 đầu việc có `refs`** · DI-4 **1 `insight.json`/topic** · DI-5 QC dùng nhiều tool → giải ở `03`.

Bảng gốc:

| # | Câu hỏi | Đề xuất mặc định | Phương án khác |
|---|---|---|---|
| DI-1 | Bỏ hẳn test case từng bước khỏi Insight | **Bỏ**, chỉ còn check + evidence (BR-N10) | Giữ steps làm field tuỳ chọn ẩn trong check: QC dùng được nhưng agent sẽ lại sinh dày đặc |
| DI-2 | Insight lưu ở đâu | **`docs/insights/` được commit** vào repo, đi cùng MR (team thấy được, review được) | Giữ cục bộ, gitignore như `.omp/` hiện tại: riêng tư, nhưng BE/QC/BA không dùng được |
| DI-3 | Đơn vị topic | **1 topic = 1 đầu việc** (issue hoặc epic) có `refs` | 1 topic = 1 tài liệu nguồn (như hiện tại): khó nối với Work |
| DI-4 | Format file | **1 `insight.json`/topic + `diagrams/` + `charts/`**, panel render, xuất Markdown khi cần | Markdown có frontmatter (kiểu Kiro): diff dễ đọc, nhưng status/evidence parse dễ sai |
| DI-5 | QC của team đang lưu test case ở đâu (Lark, Excel, GitLab?) | Chưa biết. Cần sếp hoặc QC xác nhận để quyết định lens Verify xuất ra format nào | |

## Nhiều dự án trong Topics

Web, Hermes, Codex và MCP App dùng thư mục hiện tại làm mặc định. Thêm thư mục bằng hộp thoại OS, quét một lần khi chọn, gộp topic theo cặp (dự án, thư mục topic). Lọc từng dự án, bỏ ghim không xóa file. Chọn thư mục cha không cần Git. Không mở rộng quyền ghi tracker hoặc quyền của bridge giới hạn workspace.

## Hàng đợi kiểm tra

`topicsQ` lọc theo tên, mã và ref. `risk` lọc topic có lỗi, cần kiểm lại, bị chặn hoặc chưa xác định độ mới. Một topic có thể thuộc nhiều nhóm. Giữ các tham số này và `attn` khi đọc chi tiết rồi quay lại. Không dùng trạng thái sạch cho tìm kiếm rỗng hay lỗi đọc. Panel hẹp vẫn hiện các vấn đề dưới tên topic.

## Chưa kiểm
- Tui chưa hỏi QC/BE/BA của team họ có dùng Insight không. Dữ liệu `.gitignore` cho thấy là không thể dùng, nhưng chưa ai xác nhận nhu cầu.
- Phân loại lý do `blocked` tui làm bằng đọc lướt và từ khoá, chưa đếm chính xác số blocker khác nhau. AC-N03 sẽ đếm khi convert thật.
