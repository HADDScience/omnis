import { timingSafeEqual } from "node:crypto"

import { NextResponse } from "next/server"

import { collectBacklog } from "@/lib/objects/collect/backlog"

/**
 * 밀린 글 처리 — 글마다 처리를 거치지 않은 전사방 글(주로 카톡 이식으로 한꺼번에 들어온 글)을 시간 순서대로 하나씩
 * 같은 진입점(collectMessage)에 넣는다. 낮 동안 2시간마다(`vercel.json` crons). OMNIS_COLLECT 가 off 면 바로 끝난다.
 * 동시에 돌지 않게 잠금 줄을 잡는다(lib/objects/collect/backlog.ts)
 */

export const runtime = "nodejs"
export const dynamic = "force-dynamic"
export const maxDuration = 300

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
  try {
    // 함수 수명 300초 — 끝맺을 여유를 남긴다
    const out = await collectBacklog({ deadline: Date.now() + 270_000 })
    return NextResponse.json(out)
  } catch (err) {
    console.error("[collect:backlog] 실패", err instanceof Error ? err.name : "error")
    return NextResponse.json({ error: "failed" }, { status: 500 })
  }
}
