---
kind: snapshot
status: active
canonical: mydocs/plans/2026-12-01-nas-search-read.md
last_verified: 2026-12-01
---

# NAS 이름 찾기 · 내용 읽기 — 검증 (2026-12-01)

워크트리 `~/work/omnis-nas-search`(origin/main 3cac400 기준). e2e · dev 서버는 지시에 따라 돌리지 않았다. 운영 DB 에는 쓰지 않았다.

| 게이트 | 결과 |
|---|---|
| `pnpm run typecheck` | 통과 |
| `pnpm run lint` | 오류 0. 경고 39 는 main 에 있던 것이다. 바꾼 파일만 돌리면 경고 0 이다 |
| `pnpm run test:unit` | tests 1168 · pass 1168 · fail 0 |
| 새 시험 | `lib/nas-index-rules.test.ts` 6건(NFC/NFD · 찾기 말 · 경로 · 없어진 자식 · 결과 줄), `lib/nas-read-text.test.ts` 5건(형식 · docx · 자르기 · 이어 읽기 · 비밀 가리기). `lib/tools/registry.test.ts` 노출 목록에 두 도구를 더했다 |
| `pnpm run build` | 통과(Compiled with warnings) |
| NAS 확인 | WebDAV OPTIONS 한 번: `Allow: OPTIONS,GET,HEAD,POST,DELETE,TRACE,PROPFIND,PROPPATCH,COPY,MOVE,PUT,LOCK,UNLOCK` 에 SEARCH 가 없다 |

시험하지 못한 것:
- 실제 NAS 를 훑는 일(crawlNas · searchNasLive · readNasFileText). 운영 · 로컬 DB 에 쓰지 않으려고 돌리지 않았다.
- 크론 경로의 시간 예산.
