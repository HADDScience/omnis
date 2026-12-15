import "dotenv/config"
import { test, expect } from "@playwright/test"
import { execFileSync } from "node:child_process"
import { randomUUID } from "node:crypto"
import { prisma } from "../../lib/db"

/**
 * 글마다 처리의 메일 원천(2026-12-15) — 실제 코드를 로컬 DB 에서 돌리고 모델만 가짜(tests/feature/_collect-run.ts).
 * 지키는 것:
 * - 대상자의 새 메일 하나 → 실행 기록 한 줄(collect-mail-<id>), 늘 dry. 동시에 세 번 처리해도 한 번
 * - 실행 기록에 메일 제목 · 본문이 남지 않는다(id · 건수 · 판정만)
 * - 인용 원문은 모델에 넘기지 않는다(가짜 모델은 인용 속 표시를 찾지 못해 후보가 없다)
 * - 광고 · 옛 메일 · 대상 밖 · 원천 스위치 꺼짐은 실행 기록 없이 끝난다
 * - 가져오기 뒤에는 이번에 저장한 메일 중 「새 메일만 받는」 폴더의 하루 안 메일만 고른다
 */
test.describe("글마다 처리 — 메일 원천", () => {
  const tag = randomUUID().slice(0, 8)
  const quoted = randomUUID().slice(0, 8)
  const ids: Record<string, string> = {}
  let owner = ""
  let other = ""
  let started = ""

  const helper = (...args: string[]) => {
    const out = execFileSync("npx", ["tsx", "tests/feature/_collect-run.ts", ...args], { encoding: "utf8", env: process.env })
    return JSON.parse(out.trim().split("\n").at(-1)!)
  }

  test.beforeAll(async () => {
    const [a, b] = await Promise.all([
      prisma.user.findFirstOrThrow({ where: { name: "사원1" }, select: { id: true } }),
      prisma.user.findFirstOrThrow({ where: { name: "사원2" }, select: { id: true } }),
    ])
    owner = a.id
    other = b.id
    const now = Date.now()
    let uid = Math.floor(now / 1000) % 1_000_000
    const row = (userId: string, folder: string, subject: string, text: string, fromAddress: string, date = new Date(now - 10 * 60_000)) => ({
      userId,
      folder,
      uidValidity: `e2e-${tag}`,
      uid: uid++,
      subject,
      fromAddress,
      fromName: "시험 거래처",
      to: [],
      cc: [],
      date,
      text,
      attachments: [{ index: 0, filename: `첨부-${tag}.pdf`, size: 10, contentType: "application/pdf" }],
    })
    const make = async (k: string, data: ReturnType<typeof row>) => (ids[k] = (await prisma.mailMessage.create({ data, select: { id: true } })).id)
    await make("partner", row(owner, "INBOX", `Re: 시험 포럼 발표 ${tag}`, `시험 포럼에서 발표하기로 확정했습니다 ${tag}\n\n-----Original Message-----\n지난 메일 ${quoted} 비밀 원문`, "kim@new-partner-e2e.co.kr"))
    await make("quoteOnly", row(owner, "INBOX", "Re: 안내", `네 일정 확인했고 발표 자료는 금요일까지 보내 드리겠습니다\n\n2026년 12월 14일 (일) 오후 3:01, 김 <kim@x.com>님이 작성:\n> 시험 포럼 ${quoted} 일정 확정`, "kim@new-partner-e2e.co.kr"))
    await make("sent", row(owner, "SENT", `시험 기관 협약 ${tag}`, `협약서 서명본 보내 드립니다 기관 협약 체결 ${tag}`, "me@haddscience.com"))
    await make("ad", row(owner, "INBOX", `(광고) 연말 특가 ${tag}`, `특가 ${tag}`, "sales@vendor-e2e.co.kr"))
    await make("noreply", row(owner, "INBOX", `알림 ${tag}`, `새 알림 ${tag}`, "noreply@service-e2e.com"))
    await make("old", row(owner, "INBOX", `옛 메일 ${tag}`, `지난주 회의 결과 공유드립니다 ${tag}`, "kim@new-partner-e2e.co.kr", new Date(now - 5 * 86_400_000)))
    await make("otherUser", row(other, "INBOX", `다른 사람 ${tag}`, `다른 사람 메일 본문입니다 ${tag}`, "kim@new-partner-e2e.co.kr"))
    started = new Date(now - 60_000).toISOString()
  })

  test.afterAll(async () => {
    await prisma.activityLog.deleteMany({ where: { id: { in: Object.values(ids).map((id) => `collect-mail-${id}`) } } })
    await prisma.mailMessage.deleteMany({ where: { uidValidity: `e2e-${tag}` } })
    await prisma.$disconnect()
  })

  test("새 메일 하나 → 실행 기록 한 줄(dry), 기록에 제목 · 본문 · 인용이 없다", async () => {
    const r = helper("mail", "--id", ids.partner, "--tag", tag, "--owner", owner, "--times", "3") as { outs: { runId: string | null; skipped: string | null; outcomes: Record<string, number> | null }[] }
    const done = r.outs.filter((o) => o.skipped === null)
    expect(done).toHaveLength(1)
    expect(done[0].runId).toBe(`collect-mail-${ids.partner}`)
    expect(done[0].outcomes?.would_create).toBe(1)
    expect(r.outs.filter((o) => o.skipped === "이미 처리함" || o.skipped === "seen")).toHaveLength(2)

    const log = await prisma.activityLog.findUniqueOrThrow({ where: { id: `collect-mail-${ids.partner}` } })
    expect(log.userId).toBeNull()
    expect(log.entityId).toBe("dry")
    expect(log.title).toMatch(/^메일 dry · 글 1 → 후보 1 → 제안했을 것 1 · /)
    const meta = log.metadata as { source: string; mailMessageId: string; ownerId: string; seen: string[]; samples: { title: string; quotes: string[]; messageIds: string[] }[] }
    expect(meta.source).toBe("mail")
    expect(meta.mailMessageId).toBe(ids.partner)
    expect(meta.ownerId).toBe(owner)
    expect(meta.seen).toEqual([ids.partner])
    expect(meta.samples[0].messageIds).toEqual([ids.partner])
    const raw = JSON.stringify(log)
    for (const word of [tag, quoted, "시험 포럼", "비밀 원문", "new-partner-e2e", "첨부-"]) expect(raw).not.toContain(word)
    // 제안은 만들지 않는다
    expect(await prisma.evidence.count({ where: { sourceId: ids.partner } })).toBe(0)
  })

  test("OMNIS_COLLECT=on 이어도 메일은 dry", async () => {
    const r = helper("mail", "--id", ids.sent, "--tag", tag, "--owner", owner, "--mode", "on") as { outs: { skipped: string | null }[] }
    expect(r.outs[0].skipped).toBeNull()
    const log = await prisma.activityLog.findUniqueOrThrow({ where: { id: `collect-mail-${ids.sent}` } })
    expect(log.entityId).toBe("dry")
    expect((log.metadata as { folder: string; applied: unknown }).folder).toBe("SENT")
    expect((log.metadata as { applied: unknown }).applied).toBeNull()
  })

  test("인용 속 표시는 모델에 가지 않는다 — 새로 쓴 부분만", async () => {
    const r = helper("mail", "--id", ids.quoteOnly, "--tag", quoted, "--owner", owner) as { outs: { skipped: string | null; outcomes: Record<string, number> | null }[] }
    expect(r.outs[0].skipped).toBeNull()
    expect(r.outs[0].outcomes?.would_create ?? 0).toBe(0)
  })

  test("광고 · 자동 발신 · 옛 메일 · 대상 밖 · 원천 꺼짐은 실행 기록 없이", async () => {
    const one = (id: string, ...extra: string[]) => (helper("mail", "--id", id, "--tag", tag, "--owner", owner, ...extra) as { outs: { skipped: string | null }[] }).outs[0].skipped
    expect(one(ids.ad)).toBe("광고 제목")
    expect(one(ids.noreply)).toBe("자동 발신 주소")
    expect(one(ids.old)).toBe("옛 메일")
    expect(one(ids.otherUser)).toBe("대상 밖")
    expect(one(ids.partner, "--sources", "company")).toBe("원천 밖")
    expect(await prisma.activityLog.count({ where: { id: { in: [ids.ad, ids.noreply, ids.old, ids.otherUser].map((id) => `collect-mail-${id}`) } } })).toBe(0)
  })

  test("가져오기 뒤 — 이번에 저장한 메일 중 새 메일만 받는 폴더 · 하루 안 메일만", async () => {
    const inbox = helper("mail-after", "--user", owner, "--started", started, "--folders", "INBOX") as { picked: string[] }
    expect(inbox.picked).toEqual(expect.arrayContaining([ids.partner, ids.quoteOnly, ids.ad, ids.noreply]))
    expect(inbox.picked).not.toContain(ids.sent)
    expect(inbox.picked).not.toContain(ids.old)
    expect(inbox.picked).not.toContain(ids.otherUser)
    // 가져오기가 시작되기 전에 저장된 메일은 고르지 않는다
    const later = helper("mail-after", "--user", owner, "--started", new Date().toISOString(), "--folders", "INBOX,SENT") as { picked: string[] }
    expect(later.picked).toEqual([])
  })
})
