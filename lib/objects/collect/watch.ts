// 글마다 처리 0건 감시(2026-12-15, 지휘 세션 제안 · 작게) — 새벽 크론에서 하루 한 번.
// 켜져 있는 원천(채팅 · 메일 · 카톡)별로 지난 24시간 실행 기록을 세어, 0건이 된 원천이 있으면 collect.watch.users 에게 옴니스 알림 한 번.
// 0건이 이어지는 동안은 다시 알리지 않는다. 스위치 OMNIS_COLLECT_WATCH(기본 off). 알림에 글 · 메일 내용은 없다
import { prisma } from "@/lib/db"
import { kstDayKey } from "@/lib/ai-budget-rules"
import { flagEnv, people } from "@/lib/flags"
import { createNotification } from "@/lib/notifications"
import { classifyConfig } from "../classify/config"
import { CLASSIFY_RUN_ACTION } from "../classify/source"
import { collectMode } from "./config"
import { kakaoMode } from "./kakao-rules"
import { MAIL_PEOPLE_KEY } from "./mail"
import { SOURCE_NAME, sourceOfRunId, watchAlert, type CollectSource } from "./watch-rules"

export const WATCH_PEOPLE_KEY = "collect.watch.users"
const ENTITY = "collect"

export async function collectWatch(now = new Date()): Promise<{ skipped: string | null; zero?: CollectSource[]; alert?: CollectSource[] }> {
  const env = await flagEnv()
  if ((env.OMNIS_COLLECT_WATCH ?? "").trim().toLowerCase() !== "on") return { skipped: "off" }
  if (collectMode(env.OMNIS_COLLECT) === "off") return { skipped: "글마다 처리 꺼짐" }
  const id = `collect.watch.${kstDayKey(now)}`
  if (await prisma.activityLog.findUnique({ where: { id }, select: { id: true } })) return { skipped: "오늘 이미 봄" }

  const mailPeople = await people(MAIL_PEOPLE_KEY)
  const active: CollectSource[] = ["chat"]
  if (classifyConfig(env).sources.includes("mail") && mailPeople.ids.length) active.push("mail")
  if (kakaoMode(env.OMNIS_COLLECT_KAKAO) === "dry") active.push("kakao")

  const rows = await prisma.activityLog.findMany({
    where: { action: CLASSIFY_RUN_ACTION, id: { startsWith: "collect-" }, createdAt: { gte: new Date(now.getTime() - 86_400_000) } },
    select: { id: true },
  })
  const counts: Partial<Record<CollectSource, number>> = {}
  for (const r of rows) {
    const s = sourceOfRunId(r.id)
    if (s) counts[s] = (counts[s] ?? 0) + 1
  }
  const prev = await prisma.activityLog.findFirst({ where: { action: "collect.watch", entity: ENTITY }, orderBy: { createdAt: "desc" }, select: { metadata: true } })
  const prevZero = ((prev?.metadata as { zero?: CollectSource[] } | null)?.zero ?? []) as CollectSource[]
  const { zero, alert } = watchAlert(counts, active, prevZero)

  await prisma.activityLog.create({
    data: { id, userId: null, action: "collect.watch", entity: ENTITY, title: `글마다 처리 감시 · ${active.map((s) => `${SOURCE_NAME[s]} ${counts[s] ?? 0}`).join(" · ")}`, metadata: { counts, active, zero, alert } },
  })
  if (alert.length) {
    const to = await people(WATCH_PEOPLE_KEY)
    const names = alert.map((s) => SOURCE_NAME[s]).join(" · ")
    for (const uid of to.ids) {
      await createNotification(uid, "collect_watch", `글마다 처리 — ${names} 기록이 하루 동안 0건`, `지난 24시간 실행 기록: ${active.map((s) => `${SOURCE_NAME[s]} ${counts[s] ?? 0}건`).join(" · ")}. 스위치(관리자 › 스위치)와 로그를 확인해 주세요.`, id).catch((err) =>
        console.error("[collect:watch] 알림 실패", err instanceof Error ? err.name : "error")
      )
    }
  }
  return { skipped: null, zero, alert }
}
