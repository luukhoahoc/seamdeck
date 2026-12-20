# 05. Quyết định schema sau P0 (Accepted 2026-12-11)

Nguồn: 10 câu "chờ quyết định" của Duy ở P0 (`feat/p0-spike` @ `379ff52`), Lia đề xuất, sếp Học chốt 2026-12-11 09:00 ("chốt như bản trên").
File này thắng `01`–`04` khi mâu thuẫn. Áp dụng ở P0-fix trước khi P1 khoá schema (Type 1 sau P1).

| ID | Câu | Quyết định | Quy tắc kiểm |
|---|---|---|---|
| S5 | Field lạ, version | **Lenient khi đọc.** Field không biết: **warning** (`unknown-field`), không lỗi; giữ nguyên khi ghi lại không được (ghi canonical chỉ ghi field biết, nên `write` phải từ chối ghi đè file có field lạ trừ khi `--force`). `version` > 1: đọc phần biết + warning `newer-version`; `version` < 1 hoặc không phải số nguyên: lỗi | BR-S05 |
| S7 | `--against` | So text sau khi **chuẩn hoá khoảng trắng** (trim + gộp mọi chuỗi whitespace thành 1 space). Text khác nhưng giữ id: **warning** `check-text-changed`, không lỗi. Xoá check đã `retired`: vẫn lỗi (id giữ mãi). **Xoá cả file topic**: lỗi BR-Q01 cho từng id biến mất | BR-Q01 (mở rộng) |
| S10 | `decision.by` | Đổi thành **object giống `check.by`** `{kind, name?, harness?, session?}`; `kind` bắt buộc | BR-S02 (mở rộng) |
| S11 | Receipt / evidence | Receipt là bằng chứng đã chạy, không phải verdict: `commit`, `check`, `source`, `run_id`, `covers`, `exit`, `evidence` (http(s)), `mode`, `at`. `pass` không có `covers`/`commit` = scope unknown; `fail`/`blocked` ghi như cũ. Gate **đọc** receipt và không chạy lệnh; cùng commit có `exit == 1` với check pass → `evidence.fail`, `exit == 2` → `evidence.blocked` (full ✗, lite warning); `pass` không evidence URL → `evidence.missing` (full ✗, lite warning). Key dedupe = source/run_id/check/commit/covers/evidence/exit; import JSONL từ chối scope rỗng/field sai và không ghi khi có lỗi | BR-X05 (mở rộng) |
| S2 | `checked_at`, `decision.at` | Nhận RFC 3339 date-time **hoặc** date `YYYY-MM-DD` | — |
| S1 | `brief` | Giữ object `{goal, actors?, in_scope?, out_of_scope?, sources?}` | — |
| S3 | `evidence[]` | Chỉ http(s) URL; `commit` hex 7–40 | BR-X05 |
| S4 | Check ID | `CHK-<TOPIC>-NN`, NN ≥ 2 chữ số | — |
| S6 | Mảng | `checks`/`open_items`/`decisions`/`refs`/`status`/`evidence` bắt buộc ghi tường minh, mảng rỗng hợp lệ | — |
| S9 | `null` | **Cấm** `null` cho field tuỳ chọn trong schema và validator (bỏ key thay vì ghi null) | — |
| S8 | BR-N07 | Decision append-only kiểm bằng `--against` ở **P1** (không làm ở P0-fix) | BR-N07 |

Ghi chú: warning in ra stderr, không đổi exit code (0 nếu không có lỗi). Exit code giữ: 0 ok, 1 lỗi validate, 2 usage/môi trường.
