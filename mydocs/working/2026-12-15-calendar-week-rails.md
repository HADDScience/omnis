---
title: 캘린더 — 기간은 칸 바닥 선 · 알약, 폰은 한 주 + 이어지는 목록
status: done
updated: 2026-12-15
owner: 정우창
---

# 캘린더 — 기간은 칸 바닥 선 · 알약, 폰은 한 주 + 이어지는 목록

정우창이 보고서 3장에서 B + C 를 골랐다. 설계 요약은 [`../tech/calendar.md`](../tech/calendar.md) 4d.

## 바뀐 파일

- `lib/calendar/periods.ts` — `isPeriod` · `splitMonth` · `weekRails` · `dayAgenda` (+ 단위 시험)
- `lib/calendar/grid.ts` — `shortTime` · `addDayKey` 추가, `isLongSpan` 삭제
- `app/(main)/calendar/` — `month-grid.tsx` · `period-pill.tsx` · `agenda-list.tsx` 새로, `day-agenda.tsx` · `long-spans.tsx` 삭제
- e2e `tests/feature/calendar-periods.spec.ts` (PC 1 · 폰 1)

## 확인

- 로컬 캡처: `omnis-reports/calendar-refs-261215/impl/` (11월 · 12월, PC · 폰, 알약 · 펼침 · 상세)
- 좁은 화면 검사(`scripts/narrow-audit.mjs`) — 넘침 0. 240px 이하에서 목록의 장소 · 캘린더 이름이 말줄임으로 잘린다(의도한 truncate)
- 손잡이를 끌어서 펴는 동작은 e2e 에서 누르기로만 시험했다
