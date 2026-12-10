/**
 * 인턴 사용 안내 — 인턴이 못 여는 화면으로 옮겨 가는 장면이 없어야 한다. 실행: pnpm test:unit
 * 그런 장면이 있으면 서버가 인턴을 로그인 안 된 사람으로 보고 로그인 화면으로 보냈다(2026-12-10 운영 시험 계정)
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import { TOUR_STOPS, tourStopsFor } from "@/components/onboarding/tour-stops"
import { internPageAllowed } from "@/lib/access/intern-policy"

test("인턴 안내는 인턴에게 연 화면으로만 옮겨 간다", () => {
  for (const survey of [true, false]) {
    const stops = tourStopsFor({ survey, intern: true })
    for (const s of stops) if (s.route) assert.ok(internPageAllowed(s.route), `${s.id} → ${s.route}`)
    const ids = stops.map((s) => s.id)
    assert.ok(!ids.includes("calendar") && !ids.includes("archive"))
    assert.ok(ids.includes("tasks") && ids.includes("create-task"))
  }
})

test("직원 안내는 그대로다", () => {
  assert.equal(tourStopsFor({ survey: true }).length, TOUR_STOPS.length)
  assert.equal(tourStopsFor({ survey: true, intern: false }).length, TOUR_STOPS.length)
  assert.equal(tourStopsFor({ survey: false }).length, TOUR_STOPS.filter((s) => !s.surveyOnly).length)
})
