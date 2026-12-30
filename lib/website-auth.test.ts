/**
 * 홈페이지 관리 API 의 인턴 문 — app/api/website 의 라우트를 전부 찾아 실제 핸들러를 부른다(2026-12-30).
 * 새 라우트가 생기면 저절로 이 시험에 들고, INTERN_WEBSITE_API 에 적지 않은 것은 인턴에게 403 이어야 한다.
 * DB 는 globalThis.prisma 의 가짜다. 실행: pnpm test:unit
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import { generateKeyPairSync } from "node:crypto"
import { readdirSync, readFileSync, statSync } from "node:fs"
import { join, relative } from "node:path"

process.env.SSO_SIGNING_KEY = JSON.stringify({
  ...generateKeyPairSync("ec", { namedCurve: "P-256" }).privateKey.export({ format: "jwk" }),
  kid: "test",
})

type FakeUser = { id: string; name: string; email: null; role: string; isActive: boolean; accessUntil: Date | null }
const user = (id: string, role: string, extra: Partial<FakeUser> = {}): FakeUser => ({ id, name: id, email: null, role, isActive: true, accessUntil: null, ...extra })
const USERS: Record<string, FakeUser> = {
  intern: user("intern", "INTERN"),
  ended: user("ended", "INTERN", { accessUntil: new Date(Date.now() - 1000) }),
  left: user("left", "MEMBER", { isActive: false }),
  staff: user("staff", "MEMBER"),
  admin: user("admin", "ADMIN"),
}
const DRAFTS = [
  { id: "mine", createdById: "intern", status: "draft", postId: "20261230-1000", keywordId: "k", title: "", summary: "", blocks: [] },
  { id: "mine-review", createdById: "intern", status: "in_review", postId: "20261230-1001", keywordId: "k", title: "", summary: "", blocks: [] },
  { id: "theirs", createdById: "staff", status: "draft", postId: "20261230-1002", keywordId: "k", title: "", summary: "", blocks: [] },
]
const writes: string[] = []
const fake = {
  user: { findUnique: async ({ where }: { where: { id: string } }) => USERS[where.id] ?? null },
  columnDraft: {
    findUnique: async ({ where }: { where: { id?: string; postId?: string } }) =>
      DRAFTS.find((d) => (where.id ? d.id === where.id : d.postId === where.postId)) ?? null,
    update: async ({ where }: { where: { id: string } }) => {
      writes.push(`update ${where.id}`)
      return DRAFTS.find((d) => d.id === where.id)
    },
    delete: async ({ where }: { where: { id: string } }) => void writes.push(`delete ${where.id}`),
    count: async () => 1,
  },
  columnKeyword: {
    findUnique: async () => ({ id: "k", status: "candidate", reservedById: null, sources: [{ url: "https://a.test/1" }, { url: "https://a.test/2" }], drafts: [] }),
    update: async () => void writes.push("keyword"),
  },
}
;(globalThis as unknown as { prisma: unknown }).prisma = fake

const API = join(process.cwd(), "app/api/website")
const METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE"] as const
type Handler = (req: unknown, ctx: { params: Promise<Record<string, string>> }) => Promise<Response>

/** requireWebsiteUser 를 부르는 핸들러 전부 — [라우트 폴더, 메서드, 핸들러] */
async function guarded(): Promise<{ dir: string; method: string; handler: Handler }[]> {
  const out: { dir: string; method: string; handler: Handler }[] = []
  const walk = async (d: string): Promise<void> => {
    for (const f of readdirSync(d)) {
      const p = join(d, f)
      if (statSync(p).isDirectory()) await walk(p)
      else if (f === "route.ts") {
        const src = readFileSync(p, "utf8")
        const mod = (await import(p)) as Record<string, Handler>
        for (const m of METHODS) {
          // 핸들러 하나의 본문만 본다 — 같은 파일의 GET 은 공개이고 PUT 만 로그인인 라우트가 있다
          const body = src.split(`export async function ${m}(`)[1]?.split("export async function ")[0]
          if (mod[m] && body?.includes("requireWebsiteUser(")) out.push({ dir: relative(API, d), method: m, handler: mod[m] })
        }
      }
    }
  }
  await walk(API)
  return out
}

const { NextRequest } = await import("next/server")
const { issueSession, resolveApp } = await import("./sso")
const { requireWebsiteUser } = await import("./website-auth")
const APP = "website-admin-com"

async function request(who: string, path: string, method: string, body?: unknown, headers: Record<string, string> = {}) {
  const { token } = await issueSession(resolveApp(APP)!, USERS[who])
  return new NextRequest(`https://omnis.haddscience.com/api/website/${path}`, {
    method,
    headers: { authorization: `Bearer ${token}`, "x-sso-app": APP, origin: "https://haddscience.com", ...headers },
    ...(body === undefined ? {} : { body: typeof body === "string" ? body : JSON.stringify(body) }),
  })
}
const asPath = (dir: string) => dir.replace(/\[[^\]]+\]/g, "x")
const params = (p: Record<string, string>) => ({ params: Promise.resolve(p) })

const OPEN = [
  "column/drafts GET",
  "column/drafts POST",
  "column/drafts/[id] DELETE",
  "column/drafts/[id] GET",
  "column/drafts/[id] PUT",
  "column/keywords GET",
  "column/keywords POST",
  "column/keywords/[id] POST",
  "media POST",
]

test("인턴 — 칼럼 라우트와 사진 올리기만 지나고, 나머지 관리 API 는 실제 핸들러가 403 을 준다", async () => {
  const all = await guarded()
  const open: string[] = []
  for (const r of all) {
    const passed = await requireWebsiteUser(await request("intern", asPath(r.dir), r.method))
    if ("user" in passed) {
      open.push(`${r.dir} ${r.method}`)
      continue
    }
    const res = await r.handler(await request("intern", asPath(r.dir), r.method), params({ id: "x", action: "review" }))
    assert.equal(res.status, 403, `${r.dir} ${r.method}`)
    assert.equal(((await res.json()) as { error: string }).error, "intern_not_allowed", `${r.dir} ${r.method}`)
  }
  assert.deepEqual(open.sort(), OPEN)
  const closed = all.map((r) => `${r.dir} ${r.method}`).filter((k) => !open.includes(k))
  for (const must of ["posts/[id] PUT", "posts/[id] DELETE", "posts/[id]/pin PUT", "posts/order PUT", "stats GET", "translate POST", "column/drafts/[id]/[action] POST"])
    assert.ok(closed.includes(must), must)
})

test("인턴 — 검토 요청 · 승인 · 게시는 본인 초안이어도 403", async () => {
  const { POST } = await import("@/app/api/website/column/drafts/[id]/[action]/route")
  for (const action of ["review", "decide", "publish"]) {
    const res = await POST(await request("intern", `column/drafts/mine/${action}`, "POST", { decision: "approve" }), params({ id: "mine", action }) as never)
    assert.equal(res.status, 403, action)
  }
})

test("직원 · 관리자 — 로그인이 필요한 라우트를 전부 그대로 지난다", async () => {
  for (const r of await guarded())
    for (const who of ["staff", "admin"]) {
      const passed = await requireWebsiteUser(await request(who, asPath(r.dir), r.method))
      assert.ok("user" in passed && passed.user.id === who && !passed.user.isIntern, `${who} ${r.dir} ${r.method}`)
    }
})

test("새 라우트 — 표에 없는 경로는 인턴에게 닫힌다", async () => {
  for (const path of ["column/new-thing", "column/drafts/x/y/z", "column", "inquiries", "brand-new"]) {
    const r = await requireWebsiteUser(await request("intern", path, "GET"))
    assert.ok("error" in r && r.error.status === 403, path)
  }
})

test("끝나는 날이 지난 인턴 · 퇴사자는 세션이 남아 있어도 막힌다", async () => {
  for (const who of ["ended", "left"]) {
    const r = await requireWebsiteUser(await request(who, "column/drafts", "GET"))
    assert.ok("error" in r && r.error.status === 403, who)
  }
})

test("초안 고치기 · 버리기 — 인턴은 본인 것만, 직원은 남의 것도", async () => {
  const { PUT, DELETE } = await import("@/app/api/website/column/drafts/[id]/route")
  const body = { title: "제목", summary: "", blocks: [] }
  const run = async (who: string, id: string) => {
    writes.length = 0
    const put = (await PUT(await request(who, `column/drafts/${id}`, "PUT", body), params({ id }) as never)).status
    const del = (await DELETE(await request(who, `column/drafts/${id}`, "DELETE"), params({ id }) as never)).status
    return { put, del, writes: [...writes] }
  }
  assert.deepEqual(await run("intern", "mine"), { put: 200, del: 200, writes: ["update mine", "delete mine"] })
  assert.deepEqual(await run("intern", "theirs"), { put: 403, del: 403, writes: [] })
  assert.deepEqual(await run("intern", "none"), { put: 404, del: 404, writes: [] })
  assert.deepEqual(await run("staff", "mine"), { put: 200, del: 200, writes: ["update mine", "delete mine"] })
})

test("키워드 — 인턴은 예약 · 예약 풀기만, 직원은 버리기 · 근거 빼기도", async () => {
  const { POST } = await import("@/app/api/website/column/keywords/[id]/route")
  const run = async (who: string, body: unknown) => (await POST(await request(who, "column/keywords/k", "POST", body), params({ id: "k" }) as never)).status
  assert.equal(await run("intern", { action: "reserve" }), 200)
  assert.equal(await run("intern", { action: "release" }), 409) // 문은 지났고, 후보 상태라 풀 것이 없다
  for (const body of [{ action: "discard" }, { action: "restore" }, { action: "removeSource", url: "https://a.test/1" }]) {
    writes.length = 0
    assert.equal(await run("intern", body), 403, body.action)
    assert.deepEqual(writes, [])
  }
  assert.equal(await run("staff", { action: "discard" }), 200)
  assert.equal(await run("staff", { action: "removeSource", url: "https://a.test/1" }), 200)
})

test("사진 — 인턴은 본인이 고치고 있는 초안의 기사 id 로만", async () => {
  const { POST } = await import("@/app/api/website/media/route")
  // 형식을 일부러 틀리게 보낸다 — 권한을 지나면 415, 막히면 403. 저장소에는 닿지 않는다
  const run = async (who: string, postId: string) =>
    (await POST(await request(who, "media", "POST", "x", { "x-post-id": postId, "content-type": "text/plain" }))).status
  assert.equal(await run("intern", "20261230-1000"), 415)
  assert.equal(await run("intern", "20261230-1001"), 403) // 검토 중
  assert.equal(await run("intern", "20261230-1002"), 403) // 남의 초안
  assert.equal(await run("intern", "20260101-0900"), 403) // 초안이 아닌 글(뉴스 등)
  assert.equal(await run("staff", "20260101-0900"), 415)
})
