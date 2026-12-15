---
kind: snapshot
status: active
canonical: mydocs/tech/calendar.md
last_verified: 2026-12-15
---

# 캘린더 일정 상세 — 실측

정본은 [`../tech/calendar.md`](../tech/calendar.md) 4c. 브랜치 `feat/calendar-event-detail`.

## 무엇을 바꿨나

| 파일 | 내용 |
|---|---|
| `lib/calendar/types.ts` | `CalendarItem.organizer` · `attendees`, `WORKS_CALENDAR_URL`(에이전트 프롬프트와 같이 쓴다) |
| `lib/calendar/works.ts` | `parseAttendees` · `peopleOf` · `isCalendarAddress` — 저장된 Json 을 읽고 주관을 사람으로 바꾼다 |
| `lib/calendar/items.ts` | `organizer` · `attendees` 를 읽고, 주관 메일로 옴니스 사용자 이름을 찾는다(쿼리 1건, 주관이 있을 때만) |
| `lib/calendar/grid.ts` | `whenLabel` — 상세의 일시 한 줄 |
| `app/(main)/calendar/event-detail.tsx` | 상세. PC 오른쪽 패널 · 폰 아래 서랍, 바깥 판은 `.glass`, 속은 불투명 |
| `calendar-view.tsx` · `day-agenda.tsx` · `long-spans.tsx` | 웍스 일정을 누르면 상세. 달력 칸은 「날 고르기 단추를 뒤에 깔고 웍스 칩만 위에서 눌리는」 구조로 바꿨다(단추 안에 단추를 넣지 않으려고) |

마이그레이션 없음.

## 로컬 데이터에서 본 것 (2026-12-15, 로컬 운영 스냅샷)

- 웍스 일정 866건 중 주관이 있는 것 16건 — 도메인이 전부 `kr1-groups.calendar.worksmobile.com`(공유 캘린더 자신)
- 참석자가 있는 것 15건

## 시험

단위 — `pnpm test:unit`: 1713건 통과. 새 시험은 `items.test.ts`(참석자 Json · 주관 · 공유 캘린더 주소), `grid.test.ts`(`whenLabel`).

e2e — `tests/feature/calendar-event-detail.spec.ts`(PC 1건, `@mobile` 1건). 결과는 PR 에 붙인다.

화면 캡처 — `~/work/omnis-reports/calendar-refs-261215/omnis/detail-pc.png` · `detail-phone.png`.
