# Insight v2: check có ID ổn định, kết quả QC đi qua GitLab, mỗi QC giữ nguyên tool của mình

Người viết: An (BA). Ngày 2026-12-10. Trạng thái: **Ngừng dùng từ 2027-01-02**, sổ Insight đã gỡ khỏi code; giữ lại để tra lịch sử. Tiếp nối `02-insight-redesign.md`.
Đã chốt: **DI-1** bỏ test case từng bước. **DI-2** commit vào `docs/insights/` cho cả team thấy.
Input mới: **DI-5** QC của team lưu test case ở nhiều chỗ khác nhau (Lark, Google Sheet, GitLab, Notion, Obsidian…).
Cách làm: 3 skill. `business-analysis` lo flow, rule, AC. `creative-ideation` dùng TRIZ của Altshuller để gỡ mâu thuẫn. `engineering-craft` lo one-way door, deep module, blue team, rollout. Thêm `business-analyst` để đặt KPI.

---

## 1. Problem (work backwards, craft #1)

- **Ai:** QC của team, mỗi người một tool. Dev/agent là người viết check.
- **Cần gì:** biết ngay dev/agent đã tự kiểm gì, bằng chứng ở đâu, chỗ nào chưa kiểm, để không kiểm lại những gì đã có bằng chứng và tập trung vào chỗ trống. Ngược lại, dev/lead cần thấy kết quả QC ngay trên MR mà không phải mở tool của QC.
- **Hôm nay:** QC đọc mô tả issue/MR rồi tự viết case vào tool riêng. Kết quả báo lại bằng comment GitLab hoặc chat. Không có ID chung để biết case nào của QC ứng với AC nào.
- **Kết quả đo được:** xem KPI ở mục 8.

## 2. Mâu thuẫn cốt lõi (TRIZ)

> Muốn **một nguồn sự thật** cho trạng thái kiểm (trong repo, có version, cả team thấy), nhưng QC đang dùng **5+ tool**. Nếu Insight nối với từng tool thì số tích hợp tăng theo số tool, sync 2 chiều sẽ ghi đè nhau, và mỗi QC phải xin cấp token.

**Kết quả lý tưởng (Ideal Final Result):** kết quả của QC hiện bên cạnh check của dev mà **không ai phải build tích hợp nào** và **không QC nào phải đổi tool**.

### Ý tưởng đã loại (là 3 hướng "hiển nhiên")
1. **Sync 2 chiều với cả 5 tool.** Tốn N connector, N bộ credential. Conflict khi hai bên cùng sửa. Notion/Lark đổi API là gãy.
2. **Bắt QC dùng chung 1 tool.** Không phải quyết định của sếp, và làm vậy là đổi quy trình của team khác.
3. **Biến Insight thành tool quản lý test** (giống TestRail/Qase). Đi ngược DI-1.

### Áp nguyên tắc TRIZ → cơ chế cụ thể

| Nguyên tắc (Altshuller) | Cơ chế áp vào | Hỏng ở đâu (failure mode) |
|---|---|---|
| **24 Intermediary** (dùng vật trung gian) | **ID check ổn định** `CHK-<TOPIC>-NN` làm khoá chung. Insight xuất bảng **Markdown** (dán được vào Lark Docs, Notion, Obsidian, GitLab) và **CSV** (import vào Google Sheet, Lark Base, Excel) | QC không giữ cột ID khi copy thì mất liên kết |
| **2 Taking out** (tách phần gây nhiễu) | Insight **không lưu** test case của QC. Chỉ nhận về một **biên nhận kiểm** gồm 5 field: `check_id`, `verdict`, `by`, `at`, `url` | QC muốn ghi chi tiết thì phải để ở tool của họ, Insight chỉ link sang |
| **13 The other way round** (làm ngược lại) | Không đẩy vào tool QC. **QC trả kết quả về GitLab**, nơi team đã dùng làm nguồn sự thật (quy trình của team), bằng 1 dòng comment trên issue/MR. Insight **đọc** comment qua kết nối Work có sẵn | QC quên comment. Comment sai cú pháp thì không ai bắt được (cần BR-Q05) |
| **25 Self-service** (để hệ thống tự phục vụ) | QC nhờ agent của họ ghi biên nhận: "đánh fail CHK-EF-03, ảnh ở đây". Skill `insight-files` dạy agent đúng cú pháp | Cần QC có agent. Không có thì gõ tay vẫn được |
| **26 Copying** (dùng bản sao rẻ) | Bằng chứng lưu **link** (upload GitLab, dòng trong Lark/Sheet, trang Notion). Không copy file nhị phân vào repo | Link riêng tư (Lark/Notion) dev mở không được. Cần BR-Q07 |
| **10 Preliminary action** (làm trước) | Xuất bảng check sẵn vào mô tả MR lúc ship (quy trình ship §2a của team đã có bảng AC → evidence). QC mở MR là thấy ngay | Bảng trong MR cũ dần so với `insight.json`, nhưng biên nhận vẫn khớp theo ID |

**Lựa chọn gần IFR nhất:** ID ổn định + xuất bảng + **GitLab comment làm đường dẫn biên nhận**. Không có connector, không có token mới, QC vẫn giữ tool của mình. Connector cho từng tool để lại thành tầng tuỳ chọn, chỉ làm khi số liệu cho thấy cần.

## 3. Standard flow vs đề xuất

```mermaid
flowchart LR
  A[Agent/dev viết check<br/>insight.json, CHK-ID] --> B[Dev tự kiểm<br/>verdict + evidence link]
  B --> C[Ship MR<br/>bảng check trong mô tả]
  C --> D{QC chọn tool}
  D -->|Lark / Sheet / Notion / Obsidian| E[Copy bảng hoặc import CSV<br/>giữ cột CHK-ID]
  D -->|GitLab| F[Làm thẳng trên MR]
  E --> G[QC comment 1 dòng lên MR/issue<br/>CHK-EF-03: fail link]
  F --> G
  G --> H[Insight đọc comment<br/>hiện verdict QC cạnh verdict dev]
  H --> I{Check stale?<br/>commit mới}
  I -->|có| B
  H -. tuỳ chọn, Phase 3 .-> J[Connector pull-only<br/>Lark Base / Sheet / Notion / Obsidian]
  K[CI: JUnit / CTRF] -. check automated .-> H
```

| Bước chuẩn (ISTQB CTFL v4.0 test process: planning → design → execution → completion) | Hiện tại | Đề xuất |
|---|---|---|
| Test basis có ID truy vết | Không có ID chung giữa AC và case của QC | `CHK-ID` ổn định, mỗi AC ít nhất 1 check |
| Kiểm độc lập (ISTQB §1.5.3, independence of testing) | Không tách "dev tự kiểm" với "QC xác nhận" | **2 verdict riêng**: `self` (dev/agent) và `qc`, không cái nào ghi đè cái nào |
| Báo cáo kết quả về chỗ chung | Rải rác: chat, comment tự do | Comment GitLab theo cú pháp cố định |
| Test tự động báo vào MR | CI của app repo chưa khai `artifacts:reports:junit` (đã grep `.gitlab-ci.yml`) | `seamdeck verify --junit/--ctrf` map vào check có `automated` (`01` §5.3); app repo còn phải xuất report trong CI |

## 4. Model

### 4.1 File trong repo (DI-2)

```
docs/insights/
  <topic>/
    insight.json        # brief, checks, open_items, decisions, refs, version
    diagrams/*.mmd|svg|excalidraw
    charts/*.mmd|svg|excalidraw
```
- **Không** có `evidence/` nhị phân trong repo. `.git` của app repo đã nặng 756 MB (`du -sh .git`). Bằng chứng là URL.
- **Không** có `environments.json` chứa account trong repo. Chỉ để tên môi trường + URL. Account lấy từ nơi team đang giữ.

### 4.2 Biên nhận kiểm (VerificationReceipt)

| Field | Kiểu | Bắt buộc | Ghi chú |
|---|---|---|---|
| `check_id` | `CHK-<TOPIC>-NN` | có | khoá chung |
| `verdict` | `pass` / `fail` / `blocked` | có | `blocked` của QC được phép (khác check của dev, BR-N05), vì QC báo "không kiểm được" là thông tin hữu ích |
| `by` | GitLab username | có | lấy từ tác giả comment, không tự khai |
| `at` | ISO 8601 | có | lấy từ thời điểm comment |
| `url` | link bằng chứng hoặc dòng/trang trong tool QC | không bắt buộc với `pass` (`[PLACEHOLDER]` sếp chốt), **bắt buộc** với `fail` | |
| `source` | `gitlab-note` / `lark` / `sheet` / `notion` / `obsidian` / `ci` | có | do adapter gán |
| `commit` | sha | không | lấy head MR tại `at` nếu comment nằm trên MR |

### 4.3 Cú pháp comment (one-way door, xem mục 6)

Một dòng cho mỗi check, viết ở bất kỳ comment nào trên issue/MR có trong `refs`:
```
CHK-EF-03: fail https://gitlab.example.com/.../uploads/abc.png  Thiếu toast khi 409
CHK-EF-04: pass
CHK-EF-05: blocked  Chưa có quyền ghi trên UAT
```
QC cũng có thể **dán lại bảng Markdown** mà Insight đã xuất, sau khi điền cột `QC`. Parser đọc theo cột `ID` và `QC`. Nhờ vậy, QC làm trong Lark/Notion/Obsidian thì chỉ cần copy bảng đã điền về MR.

Alias tiếng Việt: `đạt` = pass, `lỗi`/`không đạt` = fail, `chặn` = blocked.

### 4.4 Trạng thái hiển thị của một check

| `self` (dev/agent) | `qc` | Hiển thị |
|---|---|---|
| not_verified | — | ⚪ Chưa kiểm |
| pass | — | 🟡 Dev đã kiểm, chờ QC |
| pass | pass | 🟢 Đã xác nhận |
| pass | fail | 🔴 QC bác (ưu tiên cao nhất) |
| any | blocked | 🟠 QC không kiểm được, hiện lý do |
| pass/fail | pass/fail ở commit cũ | thêm nhãn "cần kiểm lại" |

Biên nhận mới nhất của QC trên cùng check thắng. Lịch sử vẫn còn trong GitLab.

### 4.5 Kiến trúc (deep module, craft #5, #6)

```mermaid
flowchart LR
  UI[Insight UI] --> VS[VerdictSource.list refs → receipts]
  VS --> G[gitlab-notes<br/>Phase 1]
  VS --> C[ci-junit / ctrf<br/>Phase 3]
  VS --> L[lark-base]
  VS --> S[google-sheet]
  VS --> N[notion-db]
  VS --> O[obsidian-vault<br/>đọc frontmatter file .md]
  classDef p3 stroke-dasharray: 4 4
  class C,L,S,N,O p3
```
Một interface hẹp: `list(refs, checkIds) -> Receipt[]`. Mọi adapter chỉ đọc (pull-only), không bao giờ ghi vào tool QC. Thêm tool mới = thêm 1 adapter, UI và file format không đổi.

Khả năng có sẵn trên máy sếp (đã kiểm `command -v` / env): `glab` có, `NOTION_TOKEN` có trong env, `obsidian` có. Không có CLI Lark và `gws`. Có skill `lark-base-automation`, nhưng skill này đi bằng browser.

## 5. Business rules (bổ sung bộ BR-N)

- **BR-Q01** `CHK-ID` không bao giờ đổi số hay dùng lại. Check bị bỏ thì đánh `retired: true`, giữ ID. Agent sinh lại `insight.json` phải giữ ID cũ cho check cũ.
- **BR-Q02** Topic có ID ngắn duy nhất trong repo (`EF`, `PV`…). Trùng thì báo lỗi lúc đọc.
- **BR-Q03** Verdict `self` và `qc` lưu riêng, không cái nào ghi đè cái nào. Insight không bao giờ tự đổi `self` theo `qc`.
- **BR-Q04** Biên nhận chỉ được nhận từ comment trên issue/MR có trong `refs` của topic. Comment ở chỗ khác bị bỏ qua.
- **BR-Q05** Dòng có `CHK-ID` không tồn tại, hoặc verdict lạ, được liệt kê trong mục "Biên nhận không đọc được" kèm link comment. Không được im lặng bỏ qua.
- **BR-Q06** `fail` không có `url` vẫn được nhận, nhưng gắn nhãn "thiếu bằng chứng".
- **BR-Q07** Link bằng chứng không phải GitLab (Lark/Notion/Sheet) thì hiện kèm tên tool. Panel không cố tải nội dung (có thể là link riêng tư).
- **BR-Q08** Xuất bảng (Markdown/CSV) luôn có cột `ID`, `Check`, `Layer`, `How`, `Dev`, `Dev evidence`, `QC`, `QC evidence`, theo đúng thứ tự này. CSV dùng UTF-8 có BOM để Excel/Sheet đọc đúng tiếng Việt.
- **BR-Q09** Insight không ghi gì vào tool của QC và không cần token của tool đó ở Phase 1–2.
- **BR-Q10** Check có `self: pass`/`fail` ở commit X và biên nhận QC ở commit Y ≠ head MR thì hiện "cần kiểm lại" cho phía tương ứng.
- **BR-Q11** File `insight.json` ghi với key sắp xếp ổn định, mỗi check một object, để diff/merge trong MR dễ đọc.

## 6. One-way doors (craft #2)

| Quyết định | Loại | Vì sao | Cách giảm rủi ro |
|---|---|---|---|
| Format `CHK-<TOPIC>-NN` | **Type 1** | Sẽ nằm trong Sheet/Lark/Notion của QC và trong lịch sử comment GitLab, không sửa lại được | Chốt trước khi pilot. Kèm `version` trong `insight.json` |
| Cú pháp comment `CHK-…: verdict url` | **Type 1** | Nằm vĩnh viễn trong lịch sử MR | Parser chấp nhận rộng (alias, dấu `:`/`：`), còn cú pháp xuất ra thì giữ hẹp |
| Schema `insight.json` v1 trong repo dùng chung | **Type 1** nhẹ | Nhiều repo sẽ có file này | Có `version`, đọc được version cao hơn (BR-I05 cũ) |
| Connector cho từng tool | Type 2 | Đọc thôi, gỡ là xong | Quyết nhanh theo số liệu |
| UI, lens, màu | Type 2 | | |

## 7. Blue team (craft #3): kịch bản dễ làm hỏng thiết kế nhất

1. **QC không bao giờ viết `CHK-ID`.** Khi đó biên nhận không có, và Insight chỉ là thêm một chỗ dev tự ghi. *Bằng chứng quyết định:* pilot 2 tuần (mục 9), đo tỉ lệ check có biên nhận QC. Dưới ngưỡng thì dừng phần QC, giữ Insight cho dev/lead.
2. **Agent đánh số lại ID khi sinh lại file** (LLM hay viết lại toàn bộ). *Chặn bằng:* BR-Q01 + `seamdeck validate --against <git ref>` so ID cũ/mới (chạy trong skill trước khi ghi và trong CI), xoá ID thì fail.
3. **Conflict `insight.json` khi 2 nhánh cùng sửa một topic.** *Giảm bằng:* BR-Q11. Verdict QC không nằm trong file nên không gây conflict.
4. **Link bằng chứng Lark/Notion riêng tư, dev không mở được.** *Giảm bằng:* BR-Q07. Khuyến nghị QC đính ảnh fail thẳng vào comment GitLab.

## 8. KPI (skill `business-analyst`: North Star + chỉ số dẫn/chỉ số kết quả; craft #26 đo kết quả, không đo khối lượng)

| Loại | Chỉ số | Cách đo | Mục tiêu pilot `[PLACEHOLDER]` |
|---|---|---|---|
| **North Star** | % MR merge mà **mọi check** đều có verdict QC có bằng chứng hoặc lý do `blocked` | Insight đọc `refs` + biên nhận | ≥ 70% |
| Dẫn | % check có biên nhận QC trong vòng 2 ngày làm việc sau khi MR ready | `at` của biên nhận trừ thời điểm MR ready | ≥ 60% |
| Dẫn | Số biên nhận không đọc được / tổng biên nhận | BR-Q05 | ≤ 10% |
| Kết quả | Số lần QC mở lại issue vì lỗi đáng ra đã có check | label/state GitLab | giảm so với 4 tuần trước pilot |
| Kết quả | Open item không có owner | `insight.json` | 0 |
| Chống phình (craft #26) | Số check/topic | `insight.json` | ≤ 40 (BR-N02) |

**Không** đo số check đã viết hay số topic đã tạo. Đó là khối lượng, không phải kết quả.

## 9. Rollout (三板斧, craft #10)

| | Nội dung |
|---|---|
| **Cohort** | 1 topic thật (convert từ `.omp/insights`) + 1 QC tự nguyện + 2 tuần |
| **Tín hiệu theo dõi** | KPI mục 8, cùng 1 câu hỏi cho QC cuối mỗi tuần: "Tuần này bạn bỏ qua được bao nhiêu case vì dev đã có bằng chứng?" |
| **Rollback** | Insight chỉ đọc. Xoá `docs/insights/<topic>` hoặc ngừng comment là quay về như cũ. Không đụng tool của QC |
| **Mở rộng** | Đạt North Star thì thêm 2 QC. Tool nào chiếm > 1/3 số biên nhận đến từ bảng dán lại thì cân nhắc làm connector cho tool đó (Phase 3) |

## 10. Acceptance criteria

- **AC-Q01** Given topic EF có 3 check, When bấm "Xuất Markdown" rồi dán vào Lark Docs, Notion, Obsidian và comment GitLab, Then bảng hiển thị đúng 8 cột ở cả 4 nơi.
- **AC-Q02** Given xuất CSV, When import vào Google Sheet và Lark Base, Then tiếng Việt không lỗi font, cột `ID` giữ nguyên.
- **AC-Q03** Given MR có trong `refs`, QC comment `CHK-EF-03: fail <url> thiếu toast`, Then trong ≤ 1 lần refresh Insight hiện 🔴 ở CHK-EF-03, `by` là tác giả comment, link mở được.
- **AC-Q04** Given QC dán lại bảng đã điền cột QC, Then mỗi dòng có verdict hợp lệ thành một biên nhận.
- **AC-Q05** Given comment `CHK-EF-99: pass` mà không có CHK-EF-99, Then nó nằm trong "Biên nhận không đọc được" kèm link comment.
- **AC-Q06** Given comment có `CHK-EF-03: pass` trên một MR **không** có trong `refs`, Then không tạo biên nhận.
- **AC-Q07** Given `self: pass` và QC `fail`, Then hiện 🔴, còn `self` trong file vẫn là `pass`.
- **AC-Q08** Given biên nhận QC ở commit A, có push mới B, Then hiện "cần kiểm lại".
- **AC-Q09** Given agent sinh lại `insight.json` và làm mất CHK-EF-02, When chạy `seamdeck validate --against HEAD`, Then lệnh trả exit code ≠ 0 và chỉ ra ID bị mất.
- **AC-Q10** Given alias `CHK-EF-04: đạt`, Then được nhận là `pass`.
- **AC-Q11** Phase 1–2: Given quét network/config, Then không có request nào tới Lark/Notion/Google và không cần token của các tool đó.

| BR | AC | | BR | AC |
|---|---|---|---|---|
| Q01 | Q09 | | Q07 | Q03 (link ngoài) |
| Q02 | `cargo test` của validator | | Q08 | Q01, Q02 |
| Q03 | Q07 | | Q09 | Q11 |
| Q04 | Q06 | | Q10 | Q08 |
| Q05 | Q05 | | Q11 | review diff trong pilot |
| Q06 | Q03 (biến thể không url) | | Alias | Q10 |

## 11. Recommendations (sếp duyệt bảng này)

| # | Gap | Đề xuất mặc định | Căn cứ | Phương án khác + trade-off |
|---|---|---|---|---|
| Q-1 | QC dùng 5+ tool | **Không tích hợp ở Phase 1–2.** ID chung + xuất Markdown/CSV + biên nhận qua comment GitLab | TRIZ 24/13/2; team lấy GitLab làm nguồn sự thật; Qase/TestRail đều trao đổi qua file CSV/XML ([Qase import](https://docs.qase.io/general/get-started-with-the-qase-platform/test-cases/import-test-cases)) | Connector từng tool ngay: phủ rộng nhưng tốn N tích hợp + token. Bắt chung 1 tool: không thuộc quyền mình quyết |
| Q-2 | Dev và QC cùng đánh verdict | **2 verdict riêng `self`/`qc`** | ISTQB CTFL v4.0 §1.5.3 independence of testing | 1 verdict chung: gọn hơn nhưng mất thông tin "ai xác nhận" |
| Q-3 | Bằng chứng nằm ở đâu | **URL**, không đưa nhị phân vào repo | `.git` app repo 756 MB; GitLab upload đính kèm comment là sẵn có | Cho phép ảnh ≤ `[PLACEHOLDER]` 300 KB trong repo: xem offline được, nhưng repo phình theo thời gian |
| Q-4 | `pass` của QC có bắt buộc bằng chứng | **Không bắt buộc**, `fail` thì bắt buộc | Giảm ma sát cho QC; fail mới là thứ dev cần tái hiện | Bắt buộc cả hai: chặt hơn nhưng QC sẽ bỏ cuộc |
| Q-5 | Test tự động | Phase 3: thêm `artifacts:reports:junit` vào CI rồi map vào check `automated`; chấp nhận cả CTRF | [GitLab unit test reports](https://docs.gitlab.com/ci/testing/unit_test_reports/); [CTRF](https://ctrf.io) | Bỏ qua: mất phần kiểm do máy làm |
| Q-6 | Connector Phase 3 làm tool nào trước | Theo số liệu pilot (tool có nhiều bảng dán lại nhất). Dự đoán `[INFERENCE]`: Lark Base hoặc Google Sheet | Craft #26 đo trước khi build | Obsidian rẻ nhất (đọc file `.md` + frontmatter local, không cần API) nhưng chỉ chạy trên máy của QC đó |
| Q-7 | DI-3, DI-4 sếp chưa trả lời | Giữ mặc định: **1 topic = 1 đầu việc có `refs`**, **1 `insight.json`/topic** | `refs` là thứ để BR-Q04 chọn đúng comment | Topic theo tài liệu nguồn: không nối được với MR |

## Quyết định (đã chốt 2026-12-10, theo đề xuất)
- ID `CHK-<TOPIC>-NN` + cú pháp comment mục 4.3: **chốt** (one-way door).
- Q-3 bằng chứng là **URL**, không nhị phân trong repo. Q-4 QC `pass` **không bắt buộc** bằng chứng, `fail` **bắt buộc**.
- Q-1, Q-2, Q-5, Q-6, Q-7: theo đề xuất.
- Pilot: 1 topic thật, 1 QC, 2 tuần. **Tên QC chưa chọn.**

### Câu hỏi gốc
1. Format ID `CHK-<TOPIC>-NN` và cú pháp comment ở mục 4.3 (là **one-way door**).
2. Q-3 và Q-4 (bằng chứng ở đâu, `pass` có cần bằng chứng không).
3. Có QC nào chịu pilot 2 tuần không. Tên QC thì sếp chọn, tui không tự liên hệ.

## Chưa kiểm
- GitLab xử lý thế nào khi comment có dòng bắt đầu bằng `/`: tui cố ý **không** dùng cú pháp slash để khỏi đụng quick actions, nên chưa cần kiểm.
- Chưa hỏi trực tiếp QC nào. Mô tả "QC dùng 5+ tool" lấy theo lời sếp.
- KPI mục tiêu là placeholder, chưa có baseline. Baseline sẽ đo trong 4 tuần trước pilot.
