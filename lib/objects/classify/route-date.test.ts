import { test } from "node:test"
import assert from "node:assert/strict"
import { dateLine, kstDate, kstStamp, resolveRelative } from "./route-date"

// 12/15(화) 10:43 KST = 01:43 UTC — 저녁 사례 ② 글 시각
const TUE = new Date("2026-12-15T01:43:00Z")

// 지키는 것: 글 시각은 KST 로, 자정 넘긴 UTC 도 KST 날짜로
test("글 시각 — KST 날짜 · 요일 · 시각", () => {
  assert.equal(kstStamp(TUE), "2026-12-15(화) 10:43")
  assert.equal(kstStamp(new Date("2026-12-15T16:30:00Z")), "2026-12-16(수) 01:30")
  assert.equal(kstDate(new Date("2026-12-15T16:30:00Z")), "2026-12-16")
})

// 지키는 것: 저녁 사례 — 12/15 글의 「내일 저녁」 은 12/16(수)
test("하루 말 — 오늘 · 내일 · 모레 · 어제", () => {
  assert.deepEqual(resolveRelative("내일 저녁 시간 장소가 어떻게 되나요?", TUE), ["내일 = 12/16(수)"])
  assert.deepEqual(resolveRelative("오늘 말고 모레요", TUE), ["오늘 = 12/15(화)", "모레 = 12/17(목)"])
  assert.deepEqual(resolveRelative("어제 보낸 거", TUE), ["어제 = 12/14(월)"])
})

// 지키는 것: 주는 월요일에 시작 — 「다음 주 금요일」 은 다음 주 월~일 안의 금요일, 요일만이면 다가오는 그 요일
test("주 · 요일", () => {
  assert.deepEqual(resolveRelative("다음 주 금요일까지", TUE), ["다음 주 금요일 = 12/25(금)"])
  assert.deepEqual(resolveRelative("이번주 수욜에", TUE), ["이번주 수욜 = 12/16(수)"])
  assert.deepEqual(resolveRelative("금요일에 봬요", TUE), ["금요일 = 12/18(금)"])
  assert.deepEqual(resolveRelative("월요일에", TUE), ["월요일 = 12/21(월)"])
  assert.deepEqual(resolveRelative("화요일에", TUE), ["화요일 = 12/15(화)"])
  assert.deepEqual(resolveRelative("다음 주에 보죠", TUE), ["다음 주 = 12/21(월)~12/27(일)"])
  assert.deepEqual(resolveRelative("이번 주말에", TUE), ["이번 주말 = 12/19(토)~12/20(일)"])
  assert.deepEqual(resolveRelative("지난주 화요일", TUE), ["지난주 화요일 = 12/8(화)"])
  // 일요일 글의 「다음 주」 는 바로 이튿날 월요일부터
  assert.deepEqual(resolveRelative("다음 주 월요일", new Date("2026-12-13T03:00:00Z")), ["다음 주 월요일 = 12/14(월)"])
})

// 지키는 것: 상대 날짜가 없으면 글 시각만, 숫자 날짜는 풀지 않는다
test("한 줄", () => {
  assert.equal(dateLine(TUE, "12/16 저녁 7시"), "2026-12-15(화) 10:43 KST")
  assert.equal(dateLine(TUE, "내일 7시 · 다음 주 금요일 보고"), "2026-12-15(화) 10:43 KST · 내일 = 12/16(수) · 다음 주 금요일 = 12/25(금)")
})
