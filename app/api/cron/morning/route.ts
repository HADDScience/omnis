import { timingSafeEqual } from "node:crypto"

import { NextResponse } from "next/server"

import { promptsOn } from "@/lib/proactive/ask"
import { runMorning } from "@/lib/proactive/morning"

/**
 * 아침 묶음 — 평일 08:30(한국 시각, vercel.json 「30 23 * * 0-4」 UTC). 옴니스가 먼저 묻는 말을 사람마다 한 번 묶어 보낸다.
 * OMNIS_PROACTIVE · OMNIS_ASK 가 둘 다 on 이 아니면 DB 를 읽지 않고 바로 끝난다 — Neon 을 깨우지 않는다.
 * 계획: mydocs/plans/2026-12-04-omnis-proactive-pr3.md
 */
export const runtime = "nodejs"
export const dynamic = "force-dynamic"
export const maxDuration = 120

function secretMatches(given: string, expected: string): boolean {
  const a = Buffer.from(given)
  const b = Buffer.from(expected)
  return a.length === b.length && timingSafeEqual(a, b)
}

export async function GET(req: Request) {
  const expected = process.env.CRON_SECRET
  if (!expected) return NextResponse.json({ error: "unavailable" }, { status: 503 })
  const given = (req.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "").trim()
  if (!given || !secretMatches(given, expected)) return NextResponse.json({ error: "forbidden" }, { status: 401 })

  if (!(await promptsOn())) return NextResponse.json({ ok: true, skipped: "off" })
  const r = await runMorning()
  console.log(`[cron/morning] 넣음 ${r.queued} · 분류 확인 ${r.asked} · 무시 ${r.ignored} · 다시 ${r.resumed} · 거둠 ${r.dropped} · 보냄 ${r.sent.map((s) => s.count).join("+") || 0}`, r.errors)
  return NextResponse.json({ ok: r.errors.length === 0, ...r, sent: r.sent.length })
}
