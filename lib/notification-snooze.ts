// 「아직이요」로 미룬 알림 — 언제 다시 묻는가, 지금 응답을 기다리는 알림은 어느 것인가.
// 다시 묻게 하는 크론은 없다. 시각이 지나면 아래 조건에 저절로 다시 걸린다.
import { SEOUL, addDays, fromWall, toWall, weekday } from "@/lib/calendar/time"

/** 지금 응답을 기다리는 알림 — 화면의 isPendingAction(lib/schemas/notification)과 같은 판정 */
export function pendingActionWhere(now = new Date()) {
  return { actionType: { not: null }, resolvedAt: null, OR: [{ snoozedUntil: null }, { snoozedUntil: { lte: now } }] }
}

/** 그 순간의 서울 날짜에서 days 일 뒤 08:30. 토 · 일이면 다음 월요일(공휴일은 보지 않는다) */
function weekdayMorning(from: Date, days: number): Date {
  let w = addDays({ ...toWall(from, SEOUL), hour: 8, minute: 30, second: 0 }, days)
  while (weekday(w) === 0 || weekday(w) === 6) w = addDays(w, 1)
  return fromWall(w, SEOUL)
}

/** 마감이 앞날이면 마감 다음 평일 아침, 아니면 이틀 뒤 평일 아침 */
export function snoozeUntil(deadline: Date | null, now = new Date()): Date {
  return deadline && deadline > now ? weekdayMorning(deadline, 1) : weekdayMorning(now, 2)
}
