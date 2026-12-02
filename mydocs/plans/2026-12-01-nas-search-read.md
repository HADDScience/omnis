---
kind: decision
status: active
canonical: mydocs/plans/2026-12-01-nas-search-read.md
last_verified: 2026-12-01
---

# 옴니스 AI 의 NAS 탐색 넓히기 — 이름 찾기(search_nas) · 내용 읽기(read_nas_file) (2026-12-01)

작업지시: 2026-12-01 사용자 지시(지휘 세션 전달). 이 지시가 계획 승인이다.

## 문제

- 옴니스 AI 는 NAS 폴더를 열 수만 있었다(browse_nas). 경로를 모르면 찾을 길이 없었다.
- 내용을 읽으려면 link_nas_file(쓰기 · 승인 필요)로 첨부로 이은 뒤 read_file 을 불러야 했다. 질문 경로(오른쪽 패널)에는 쓰기가 없어 여기서 멈췄다.

## 결정

1. **이름 찾기는 DB 색인으로 한다.**
   - 이 NAS 의 WebDAV 는 SEARCH 를 받지 않는다(OPTIONS Allow 에 없음, 2026-12-01 확인).
   - DSM(FileStation search · Universal Search) API 는 웹 UI 포트가 밖에 닫혀 있어 Vercel 에서 부를 수 없다.
   - 그래서 폴더 목록(PROPFIND Depth 1)을 조금씩 훑어 이름만 `NasEntry` 표에 모은다.
   - 매일 크론이 가장 오래전에 연 폴더부터 최대 90초씩 고친다. browse_nas 로 연 폴더도 그 자리에서 고친다.
   - 처음 채우기는 `scripts/nas-index.ts` 로 한다.
   - 색인이 비어 있으면 search_nas 가 그 자리에서 최대 15초 · 150폴더만 훑는다.
2. **NAS 가 안 닿을 때 색인을 지우지 않는다.** 폴더 목록을 못 얻으면 PROPFIND 상태를 다시 보고, 404 일 때만 그 폴더와 아래를 지운다.
3. **내용 읽기는 첨부로 잇지 않고 바로 읽는다.**
   - read_nas_file 은 읽기 도구다. 텍스트 · PDF(unpdf) · 엑셀(xlsx) · 워드(docx, jszip)를 읽는다.
   - 파일은 20MB 까지 열고, 한 번에 2만 자를 돌려준다. 더 있으면 from 으로 이어 읽는다.
   - 비밀 값은 자르기 전에 가린다(lib/agent/secrets).
4. 한글(hwp · hwpx)은 #297(rhwp)이 맡는다. lib/nas-read.ts 에 「hwp」 자리만 두었다.
5. 권한은 browse_nas 와 같다(HADD Science 공유폴더 안, 도구 정책 R). 질문 경로에도 연다.
6. 지시문에 규칙을 더한다(lib/agent/prompt.ts · lib/omnis-ask.ts routeSystemPrompt): 「옴니스에서 못 찾으면 search_nas → read_nas_file」.

## 되돌리기 어려운 것

마이그레이션 `20261201090000_nas_entry` 가 새 표 하나를 만든다. 다른 표는 건드리지 않는다. 운영 적용 · 첫 채우기는 승인 뒤 사람이 한다.
