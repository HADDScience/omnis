/**
 * 옴니스 코어 일반 쓰기(P10) — run_action 이 기존 도구와 같은 행을 만들고, confirm 없이는 쓰지 않는다.
 * propose_object 는 제안만 만들고, 못 보는 방 글을 근거로 쓰지 못한다. 이름은 모두 지어낸 것이다.
 */
import { createHash, randomBytes } from "node:crypto"
import { expect, test, type APIRequestContext } from "@playwright/test"
import { PrismaClient } from "../../generated/prisma/client"
import type { DemoUser } from "./_setup"

const stamp = Date.now()
const MEMBER: DemoUser = "사원1"
const TOKEN_NAME = `시험 동작 ${stamp}`
const MARK = `시험동작${stamp}`

test.describe("MCP 옴니스 코어 일반 쓰기", () => {
  const prisma = new PrismaClient()
  let token = ""
  let userId = ""
  let roomId = ""

  async function call(request: APIRequestContext, name: string, args: Record<string, unknown>) {
    const res = await request.post("/api/ip-mcp", {
      headers: { authorization: `Bearer ${token}` },
      data: { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } },
    })
    expect(res.ok(), "MCP 응답").toBe(true)
    const body = (await res.json()) as { result?: { content?: { text: string }[]; isError?: boolean } }
    return { text: body.result?.content?.map((c) => c.text).join("\n") ?? "", isError: body.result?.isError ?? false }
  }

  /** 두 행을 견준다 — 만들 때마다 다른 칸과 시험이 다르게 준 이름만 뺀다 */
  const bare = (row: object, drop: string[]) =>
    JSON.parse(JSON.stringify(Object.fromEntries(Object.entries(row).filter(([k]) => !["id", "createdAt", "updatedAt", ...drop].includes(k))), (_k, v) => (typeof v === "bigint" ? String(v) : v)))

  test.beforeAll(async () => {
    userId = (await prisma.user.findFirstOrThrow({ where: { name: MEMBER }, select: { id: true } })).id
    const other = await prisma.user.findFirstOrThrow({ where: { name: { not: MEMBER }, isActive: true }, select: { id: true } })
    roomId = (await prisma.chatRoom.create({ data: { name: MARK, kind: "GROUP", members: { create: [{ userId: other.id }] } } })).id
    token = `hadd_${randomBytes(24).toString("hex")}`
    const hash = createHash("sha256").update(token).digest("hex")
    await prisma.$executeRaw`INSERT INTO ip.mcp_tokens (user_id, name, token_hash, prefix) VALUES (${userId}, ${TOKEN_NAME}, ${hash}, ${token.slice(0, 12)})`
  })

  test.afterAll(async () => {
    const records = await prisma.companyRecord.findMany({ where: { title: { contains: MARK } }, select: { id: true } })
    const orgs = await prisma.crmOrg.findMany({ where: { name: { contains: MARK } }, select: { id: true } })
    const props = await prisma.proposal.findMany({ where: { title: { contains: MARK } }, select: { id: true } })
    await prisma.evidence.deleteMany({ where: { proposalId: { in: props.map((p) => p.id) } } })
    await prisma.proposal.deleteMany({ where: { id: { in: props.map((p) => p.id) } } })
    await prisma.activityLog.deleteMany({ where: { entityId: { in: [...records, ...orgs].map((x) => x.id) } } })
    await prisma.companyRecord.deleteMany({ where: { id: { in: records.map((r) => r.id) } } })
    await prisma.crmOrg.deleteMany({ where: { id: { in: orgs.map((o) => o.id) } } })
    await prisma.chatMessage.deleteMany({ where: { content: { contains: MARK } } })
    await prisma.chatRoomMember.deleteMany({ where: { roomId } })
    await prisma.chatRoom.deleteMany({ where: { id: roomId } })
    await prisma.$executeRaw`DELETE FROM ip.mcp_tokens WHERE name = ${TOKEN_NAME}`
    await prisma.$disconnect()
  })

  test("연혁 — confirm 이 없으면 쓰지 않고, 있으면 save_company_record 와 같은 행", async ({ request }) => {
    const a = `${MARK} 가 수상`
    const b = `${MARK} 나 수상`
    const input = [
      { field: "title", value: b }, { field: "kind", value: "award" }, { field: "organizer", value: "시험기관" },
      { field: "starts_on", value: "2031-02-03" }, { field: "funding", value: "1000000" }, { field: "visibility", value: "internal" },
    ]
    const preview = await call(request, "run_action", { type: "record", action: "save", input })
    expect(preview.text).toContain("아직 쓰지 않았습니다")
    expect(await prisma.companyRecord.count({ where: { title: b } })).toBe(0)

    const old = await call(request, "save_company_record", { title: a, kind: "AWARD", organizer: "시험기관", starts_on: "2031-02-03", funding_krw: "1000000", visibility: "INTERNAL" })
    expect(old.isError, old.text).toBe(false)
    const done = await call(request, "run_action", { type: "record", action: "save", input, confirm: true })
    expect(done.isError, done.text).toBe(false)
    const [ra, rb] = await Promise.all([a, b].map((title) => prisma.companyRecord.findFirstOrThrow({ where: { title } })))
    expect(bare(rb, ["title", "dedupeKey"])).toEqual(bare(ra, ["title", "dedupeKey"]))

    // 고치기 — 보낸 칸만 바뀐다
    await call(request, "save_company_record", { record_id: ra.id, note: "메모" })
    await call(request, "run_action", { type: "record", action: "save", input: [{ field: "id", value: rb.id }, { field: "note", value: "메모" }], confirm: true })
    const [ua, ub] = await Promise.all([ra.id, rb.id].map((id) => prisma.companyRecord.findUniqueOrThrow({ where: { id } })))
    expect(ub.note).toBe("메모")
    expect(bare(ub, ["title", "dedupeKey"])).toEqual(bare(ua, ["title", "dedupeKey"]))

    // 지우기
    const del = await call(request, "run_action", { type: "record", action: "delete", input: [{ field: "id", value: rb.id }] })
    expect(del.text).toContain("아직 쓰지 않았습니다")
    expect(await prisma.companyRecord.count({ where: { id: rb.id } })).toBe(1)
    await call(request, "run_action", { type: "record", action: "delete", input: [{ field: "id", value: rb.id }], confirm: true })
    expect(await prisma.companyRecord.count({ where: { id: rb.id } })).toBe(0)
  })

  test("기관 — create_org · update_org 와 같은 행(미리보기 글도 같다)", async ({ request }) => {
    const a = `${MARK} 가대학`
    const b = `${MARK} 나대학`
    const oldPreview = await call(request, "create_org", { name: b, org_type: "UNIVERSITY", address: "시험 주소" })
    const newPreview = await call(request, "run_action", { type: "org", action: "create", input: { name: b, type: "university", address: "시험 주소" } })
    expect(newPreview.text).toBe(oldPreview.text)
    expect(await prisma.crmOrg.count({ where: { name: b } })).toBe(0)

    await call(request, "create_org", { name: a, org_type: "UNIVERSITY", address: "시험 주소", confirm: true })
    await call(request, "run_action", { type: "org", action: "create", input: { name: b, type: "university", address: "시험 주소" }, confirm: true })
    const [oa, ob] = await Promise.all([a, b].map((name) => prisma.crmOrg.findFirstOrThrow({ where: { name } })))
    expect(bare(ob, ["name", "code"])).toEqual(bare(oa, ["name", "code"]))

    await call(request, "update_org", { org: oa.code, note: "메모", confirm: true })
    const up = await call(request, "run_action", { type: "org", action: "update", input: { id: ob.id, note: "메모" }, confirm: true })
    expect(up.isError, up.text).toBe(false)
    const [ua, ub] = await Promise.all([oa.id, ob.id].map((id) => prisma.crmOrg.findUniqueOrThrow({ where: { id } })))
    expect(ub.note).toBe("메모")
    expect(bare(ub, ["name", "code"])).toEqual(bare(ua, ["name", "code"]))
  })

  test("제안 — 확인 대기로만 생기고, 연혁은 늘지 않는다. 못 보는 방 글은 근거가 못 된다", async ({ request }) => {
    const company = await prisma.chatRoom.findFirstOrThrow({ where: { kind: "COMPANY" }, select: { id: true } })
    const msg = await prisma.chatMessage.create({ data: { roomId: company.id, authorId: userId, content: `${MARK} 다 기관에서 대상을\n받았습니다` } })
    const hidden = await prisma.chatMessage.create({ data: { roomId, authorId: userId, content: `${MARK} 라 기관에서 금상을 받았습니다` } })
    const args = (sourceId: string, quote: string, title: string) => ({
      type: "record", op: "create", fields: [{ field: "title", value: title }, { field: "kind", value: "award" }, { field: "starts_on", value: "2032-05-06" }],
      evidence: [{ sourceKind: "chat_message", sourceId, quote }], confirm: true,
    })
    const title = `${MARK} 다 기관 대상 수상`
    expect((await call(request, "propose_object", args(msg.id, "대상을 못 받았습니다", title))).isError).toBe(true)
    const deniedHit = await call(request, "propose_object", args(hidden.id, "금상을 받았습니다", `${MARK} 라 금상`))
    const deniedMiss = await call(request, "propose_object", args(hidden.id, "아무 말이나 적음", `${MARK} 라 금상`))
    expect(deniedHit.isError).toBe(true)
    expect(deniedHit.text).toBe(deniedMiss.text)
    expect(await prisma.proposal.count({ where: { title: { contains: MARK } } })).toBe(0)

    const ok = await call(request, "propose_object", args(msg.id, "대상을 받았습니다", title))
    expect(ok.isError, ok.text).toBe(false)
    const p = await prisma.proposal.findFirstOrThrow({ where: { title }, include: { evidence: true } })
    expect(p.status).toBe("pending")
    expect(p.evidence).toHaveLength(1)
    expect(msg.content.slice(p.evidence[0].spanStart!, p.evidence[0].spanEnd!)).toBe("대상을\n받았습니다")
    expect(await prisma.companyRecord.count({ where: { title } })).toBe(0)
  })
})
