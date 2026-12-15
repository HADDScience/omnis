import { timingSafeEqual } from "node:crypto"

import { NextResponse } from "next/server"

import { collectKakaoBacklog } from "@/lib/objects/collect/kakao"

/**
 * 카톡 이식 글의 글마다 처리(dry) — 이식은 운영 DB 에 바로 써서 앱 라우트를 거치지 않으므로, 낮 동안 2시간마다 새로 들어온 이식 글을 찾아
 * 시간 순서대로 하나씩 처리한다(`vercel.json` crons). 스위치 OMNIS_COLLECT_KAKAO(기본 off) · OMNIS_COLLECT 가 off 면 바로 끝난다.
 * 동시에 돌지 않게 잠금 줄을 잡는다(lib/objects/collect/kakao.ts)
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
    const out = await collectKakaoBacklog({ deadline: Date.now() + 270_000 })
    return NextResponse.json(out)
  } catch (err) {
    console.error("[collect:kakao] 실패", err instanceof Error ? err.name : "error")
    return NextResponse.json({ error: "failed" }, { status: 500 })
  }
}
