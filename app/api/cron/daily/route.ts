import { timingSafeEqual } from "node:crypto"

import { NextResponse } from "next/server"

import { flushVisits } from "@/lib/website-visits"
import { proposeRecordsFromChat } from "@/lib/record-proposals"
import { classifyConfig, recordClassifyDay, runClassify } from "@/lib/objects/classify"
import { flagEnv } from "@/lib/flags"
import { runDailyKpis } from "@/lib/kpi"
import { syncWorksCalendars } from "@/lib/caldav/sync"
import { purgeUiEvents } from "@/lib/ui-metrics/server"
import { largeUploadEnabled, runTransferUpkeep } from "@/lib/large-upload/server"
import { runHrUpkeep } from "@/lib/hr/upkeep"
import { runObjectUpkeep } from "@/lib/objects/consumer"
import { DEFAULT_TENANT, runForTenant } from "@/lib/tenant"
import { crawlNas } from "@/lib/nas-index"
import { IS_DEMO } from "@/lib/demo"
import { importGovgrants } from "@/lib/govgrants-sync"
import { runTaskSeries } from "@/lib/task-series-server"
import { collectWatch } from "@/lib/objects/collect/watch"

/**
 * 하루 한 번 도는 일을 모두 여기서 차례로 한다.
 * (예외: 평일 아침 `/api/cron/morning` — 옴니스가 먼저 묻는 말. 새벽에 푸시가 가지 않게 따로 둔다. OMNIS_PROACTIVE 가 off 면 DB 를 깨우지 않고 끝난다)
 *
 * **크론을 하나로 두는 것이 핵심이다.** Neon 은 마지막 질의 5분 뒤에 자고, 한 번 깨면 최소 5분이 든다.
 * 크론이 둘이면 하루 두 번 깨운다. 시각을 붙여 두어도 소용없다 — Hobby 크론은 지정한 시(hour) 안
 * 아무 때나 돌아서 둘 사이가 5분을 넘길 수 있다. 그래서 한 번 깨운 김에 다 한다.
 * (2026-10-06, 연혁 후보 크론을 따로 두려다 고쳤다 — mydocs/working/2026-09-28-neon-wake-time.md)
 *
 * 일 하나가 실패해도 다음 일은 한다. 각자 다음 날 다시 집으니 잃는 것이 없다.
 */

export const runtime = "nodejs"
export const dynamic = "force-dynamic"
// 방문 기록은 순식간이고, 연혁 후보는 하루치 대화를 300개씩 Gemini 에 보낸다(평소 한 번 · 약 10초)
export const maxDuration = 300

/** 길이가 다르면 timingSafeEqual 이 던진다 — 먼저 걸러 낸다. */
function secretMatches(given: string, expected: string): boolean {
  const a = Buffer.from(given)
  const b = Buffer.from(expected)
  return a.length === b.length && timingSafeEqual(a, b)
}

export async function GET(req: Request) {
  // Vercel 크론은 CRON_SECRET 이 있으면 Bearer 로 실어 보낸다. 비밀이 없으면 열어 두지 않는다.
  const expected = process.env.CRON_SECRET
  if (!expected) return NextResponse.json({ error: "unavailable" }, { status: 503 })

  const given = (req.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "").trim()
  if (!given || !secretMatches(given, expected)) {
    return NextResponse.json({ error: "forbidden" }, { status: 401 })
  }

  const startedAt = Date.now()
  const out: Record<string, unknown> = {}

  try {
    const { moved } = await flushVisits()
    console.log(`[cron/daily] 방문 ${moved}건을 Postgres 로 옮겼다`)
    out.visits = { ok: true, moved }
  } catch (e) {
    // 버퍼는 STAGING 에 남아 다음 날 다시 집는다
    console.error("[cron/daily] 방문 옮기기 실패 — 버퍼에 남겨 둔다", e)
    out.visits = { ok: false }
  }

  try {
    // 반복 업무 — 앞 회차 마감이 지난 회차를 만든다. 사람이 기다리는 일이라 오래 걸리는 AI 단계보다 먼저 한다.
    // 두 번 돌아도 회차마다 업무는 하나고, 하루 빠지면 다음 날 밀린 것까지 만든다(lib/task-series-server.ts)
    const r = await runTaskSeries()
    console.log(`[cron/daily] 반복 업무 — 만듦 ${r.created} · 못 만듦 ${r.blocked} · 이어서 알림 ${r.resumed} · 실패 ${r.failed}`)
    out.taskSeries = { ok: r.failed === 0, ...r }
  } catch (e) {
    console.error("[cron/daily] 반복 업무 실패", e)
    out.taskSeries = { ok: false }
  }

  // 옴니스 코어 분류(OMNIS_CLASSIFY) — on 이면 아래 옛 하루치 연혁 추출을 대신한다. off · dry 에서는 옛 추출이 그대로 돈다
  const classifyMode = classifyConfig(await flagEnv()).mode
  if (classifyMode !== "on") {
    try {
      // 26시간 — 크론이 시(hour) 안 어디서 돌든 틈이 생기지 않게 겹쳐 본다. 겹친 부분은 중복 대조가 거른다
      const until = new Date()
      const r = await proposeRecordsFromChat(new Date(until.getTime() - 26 * 3600_000), until)
      console.log(`[cron/daily] 연혁 후보 — 대화 ${r.messages}건 → 제안 ${r.created}건`, r.skipped)
      out.records = { ok: true, ...r }
    } catch (e) {
      console.error("[cron/daily] 연혁 후보 실패", e)
      out.records = { ok: false }
    }
  }
  if (classifyMode !== "off") {
    try {
      // 크론 300초 안에서 — 뒤 단계 몫으로 90초를 남긴다. 못 본 묶음은 다음 날 이어서 본다
      const r = await runClassify({ trigger: "chat_daily", deadline: startedAt + maxDuration * 1000 - 90_000 })
      console.log(`[cron/daily] 분류 ${classifyMode} — ${r.skipped ?? r.result?.messages + "건"}`, r.result?.outcomes ?? {}, r.applied ?? "")
      out.classify = { ok: true, runId: r.runId, skipped: r.skipped, outcomes: r.result?.outcomes ?? null, costKrw: r.result?.costKrw.total ?? 0, applied: r.applied }
    } catch (e) {
      console.error("[cron/daily] 분류 실패", e)
      out.classify = { ok: false }
    }
    try {
      // 어제(한국 날짜) 분류 비용 · 건수를 남긴다 — 이미 남겼으면 건너뛴다
      const d = await recordClassifyDay(new Date(Date.now() - 86_400_000))
      if (d) console.log(`[cron/daily] 분류 하루 ${d.day} — 호출 ${d.calls} · ${d.costKrw}원 · 제안 ${d.proposals}`)
    } catch (e) {
      console.error("[cron/daily] 분류 하루 기록 실패", e)
    }
  }

  try {
    // 글마다 처리 0건 감시 — 원천별 하루 기록이 0건이 되면 알림 한 번(스위치 OMNIS_COLLECT_WATCH, 기본 off)
    const w = await collectWatch()
    out.collectWatch = w
    if (!w.skipped) console.log(`[cron/daily] 글마다 처리 감시 — 0건 ${w.zero?.join(",") || "없음"} · 알림 ${w.alert?.join(",") || "없음"}`)
  } catch (e) {
    console.error("[cron/daily] 글마다 처리 감시 실패", e instanceof Error ? e.name : "error")
  }

  try {
    // 운영 KPI — 질의 몇 개라 몇 초. 따로 크론을 두지 않고 깨운 김에 한다
    const r = await runDailyKpis()
    console.log(`[cron/daily] KPI ${r.days.join(" · ")} — ${r.rows}칸`)
    out.kpi = { ok: true, ...r }
  } catch (e) {
    console.error("[cron/daily] KPI 실패", e)
    out.kpi = { ok: false }
  }

  try {
    // 웍스 캘린더 — 아무도 캘린더를 열지 않은 날에도 하루 한 번은 당겨 새 일정 알림이 나가게 한다(2026-10-29).
    // 평소엔 열람 시 갱신(60초)이 주력이다. 바뀐 캘린더가 없으면 CalDAV 요청 1건으로 끝난다
    const r = await syncWorksCalendars()
    out.calendar = r.configured && !r.skipped
      ? { ok: r.calendars.every((c) => c.status !== "error"), requests: r.requests, synced: r.calendars.filter((c) => c.status === "synced").length }
      : { ok: true, skipped: r.configured ? "recent" : "unconfigured" }
  } catch (e) {
    console.error("[cron/daily] 캘린더 동기화 실패", e)
    out.calendar = { ok: false }
  }

  try {
    // 90일 지난 사용 기록 — 지울 것이 없으면 질의 한 번이다
    out.uiEvents = { ok: true, purged: await purgeUiEvents() }
  } catch (e) {
    console.error("[cron/daily] 사용 기록 정리 실패", e)
    out.uiEvents = { ok: false }
  }

  try {
    // 채용 지원서 — 접수 안 된 것(24시간) 정리, 보관 기한(선발 종료 + 6개월 · 늦어도 접수 + 12개월) 지난 것 파기.
    // 지울 것이 없으면 질의 두 번이다. NAS 가 안 닿으면 그 건은 다음 날 다시 집는다(lib/hr/upkeep.ts)
    out.hr = { ok: true, ...(await runHrUpkeep()) }
  } catch (e) {
    console.error("[cron/daily] 채용 지원서 정리 실패", e)
    out.hr = { ok: false }
  }

  if (largeUploadEnabled()) {
    try {
      // 큰 첨부 — 멈춘 복사를 다시 시작하고, 행 없는 임시본을 지운다
      out.transfers = { ok: true, ...(await runTransferUpkeep()) }
    } catch (e) {
      console.error("[cron/daily] 큰 첨부 점검 실패", e)
      out.transfers = { ok: false }
    }
  }

  try {
    // 옴니스 코어(P4) — 세 표의 변경을 값 이력 · 색인으로 옮기고, 색인을 지금 행과 대조한다.
    // 처음 한 번은 등록 유형 행 전부를 임베딩한다(수백 행, Gemini 임베딩 몇 번). 요청 밖 진입점이라 회사 한 겹으로 감싼다
    out.objects = { ok: true, ...(await runForTenant(DEFAULT_TENANT, runObjectUpkeep)) }
  } catch (e) {
    console.error("[cron/daily] 옴니스 코어 변경 처리 실패", e)
    out.objects = { ok: false }
  }

  try {
    // 수집기(gov-grants, 2주마다 월요일 07:00 KST)가 govgrants 스키마에 남긴 새 실행을 GrantNotice 로 — 화요일 이 시각에 옮긴다.
    // 읽기 전용 역할(GOVGRANTS_READ_URL)이 없으면 건너뛴다. 실패는 lib/govgrants-sync.ts 가 기록하고 알린다
    const r = await importGovgrants()
    out.govgrants = r.configured
      ? { ok: r.runs.every((x) => x.ok), pending: r.pending, runs: r.runs.map(({ runId, ok, new: n, updated, unchanged, error }) => ({ runId, ok, new: n, updated, unchanged, error })) }
      : { ok: true, configured: false }
  } catch (e) {
    console.error("[cron/daily] 국가과제 공고 옮기기 실패", e)
    out.govgrants = { ok: false }
  }

  if (!IS_DEMO && process.env.SYNOLOGY_WEBDAV_URL) {
    try {
      // NAS 이름 색인(search_nas) — 가장 오래전에 연 폴더부터, 남은 시간 안에서 최대 90초. 앞 단계가 오래 걸린 날은 덜 훑고
      // 다음 날 이어 간다. 처음 채우기는 scripts/nas-index.ts. 하나도 못 열면(NAS 가 안 닿음) 실패로 남긴다
      const budgetMs = Math.min(90_000, maxDuration * 1000 - 30_000 - (Date.now() - startedAt))
      if (budgetMs > 5_000) {
        const r = await crawlNas({ budgetMs })
        console.log(`[cron/daily] NAS 색인 — 폴더 ${r.dirs}개 · 행 ${r.total} · 안 연 폴더 ${r.pending} · 실패 ${r.failed}`)
        out.nasIndex = { ok: r.dirs > 0 || r.failed === 0, ...r }
      } else {
        out.nasIndex = { ok: true, skipped: "no-time" }
      }
    } catch (e) {
      console.error("[cron/daily] NAS 색인 실패", e)
      out.nasIndex = { ok: false }
    }
  }

  const ok = Object.values(out).every((v) => (v as { ok: boolean }).ok)
  return NextResponse.json({ ok, ...out }, { status: ok ? 200 : 500 })
}
