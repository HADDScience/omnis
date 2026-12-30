/**
 * 홈페이지 관리 API 의 인턴 문 — app/api/website 의 라우트를 전부 찾아 인턴 = 직원인지 본다(2026-12-30).
 * 새 라우트를 INTERN_WEBSITE_API 에 적지 않으면 「인턴 = 직원」 이 실패한다. 인턴에게 열지 그때 정한다.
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
  { id: "review", createdById: "intern", status: "in_review", postId: "20261230-1001", keywordId: "k", title: "", summary: "", blocks: [] },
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

test("인턴 = 직원 — 로그인이 필요한 라우트를 전부 똑같이 지난다", async () => {
  const all = await guarded()
  const names = all.map((r) => `${r.dir} ${r.method}`)
  for (const must of ["stats GET", "translate POST", "media POST", "posts/[id] PUT", "posts/[id] DELETE", "posts/[id]/pin PUT", "posts/order PUT", "column/drafts/[id]/[action] POST"])
    assert.ok(names.includes(must), must)
  for (const who of ["intern", "staff", "admin"]) {
    const blocked: string[] = []
    for (const r of all) {
      const passed = await requireWebsiteUser(await request(who, asPath(r.dir), r.method))
      if (!("user" in passed) || passed.user.id !== who) blocked.push(`${r.dir} ${r.method}`)
    }
    assert.deepEqual(blocked, [], `${who} — 새 라우트면 lib/access/intern-policy.ts INTERN_WEBSITE_API 를 본다`)
  }
})

test("인턴 = 직원 — 남의 초안 · 키워드 · 사진 · 검토 요청 · 게시의 응답이 같다", async () => {
  const drafts = await import("@/app/api/website/column/drafts/[id]/route")
  const action = await import("@/app/api/website/column/drafts/[id]/[action]/route")
  const keywords = await import("@/app/api/website/column/keywords/[id]/route")
  const media = await import("@/app/api/website/media/route")
  const run = async (who: string) => {
    writes.length = 0
    const act = async (id: string, a: string) =>
      (await action.POST(await request(who, `column/drafts/${id}/${a}`, "POST"), params({ id, action: a }) as never)).status
    const kw = async (body: unknown) => (await keywords.POST(await request(who, "column/keywords/k", "POST", body), params({ id: "k" }) as never)).status
    return {
      put: (await drafts.PUT(await request(who, "column/drafts/theirs", "PUT", { title: "제목", summary: "", blocks: [] }), params({ id: "theirs" }) as never)).status,
      del: (await drafts.DELETE(await request(who, "column/drafts/theirs", "DELETE"), params({ id: "theirs" }) as never)).status,
      review: await act("theirs", "review"), // 본문이 비어 400 — 문은 지났다
      publish: await act("theirs", "publish"), // 승인 전이라 409
      discard: await kw({ action: "discard" }),
      removeSource: await kw({ action: "removeSource", url: "https://a.test/1" }),
      // 형식을 일부러 틀리게 — 권한을 지나면 415. 저장소에는 닿지 않는다
      media: (await media.POST(await request(who, "media", "POST", "x", { "x-post-id": "20260101-0900", "content-type": "text/plain" }))).status,
      writes: [...writes],
    }
  }
  const intern = await run("intern")
  assert.deepEqual(intern, await run("staff"))
  assert.deepEqual(intern, { put: 200, del: 200, review: 400, publish: 409, discard: 200, removeSource: 200, media: 415, writes: ["update theirs", "delete theirs", "keyword", "keyword"] })
})

test("칼럼 승인 · 수정 요청 — 인턴도 직원도 403(검토자만)", async () => {
  const { POST } = await import("@/app/api/website/column/drafts/[id]/[action]/route")
  for (const who of ["intern", "staff", "admin"])
    for (const decision of ["approve", "request_changes"]) {
      writes.length = 0
      const res = await POST(await request(who, "column/drafts/review/decide", "POST", { decision }), params({ id: "review", action: "decide" }) as never)
      assert.equal(res.status, 403, `${who} ${decision}`)
      assert.equal(((await res.json()) as { error: string }).error, "not_reviewer")
      assert.deepEqual(writes, [])
    }
})

test("표에 없는 경로 — 인턴에게만 닫힌다", async () => {
  for (const path of ["column/new-thing", "column", "inquiries", "applications", "brand-new"]) {
    const r = await requireWebsiteUser(await request("intern", path, "GET"))
    assert.ok("error" in r && r.error.status === 403, path)
    assert.ok("user" in (await requireWebsiteUser(await request("staff", path, "GET"))), path)
  }
})

test("다른 앱 토큰 · 끝나는 날이 지난 인턴 · 퇴사자는 막힌다", async () => {
  const hub = await issueSession(resolveApp("hub-com")!, USERS.intern)
  const wrong = await requireWebsiteUser(await request("intern", "stats", "GET", undefined, { authorization: `Bearer ${hub.token}` }))
  assert.ok("error" in wrong && wrong.error.status === 401)
  for (const who of ["ended", "left"]) {
    const r = await requireWebsiteUser(await request(who, "stats", "GET"))
    assert.ok("error" in r && r.error.status === 403, who)
  }
})

test("SSO verify — 인턴은 홈페이지 관리만, 허브 세션과 기간 만료는 403", async () => {
  const { POST } = await import("@/app/api/sso/verify/route")
  const run = async (who: string, appId: string) => {
    const app = resolveApp(appId)!
    const { token } = await issueSession(app, USERS[who])
    return (await POST(new NextRequest("https://omnis.haddscience.com/api/sso/verify", { method: "POST", headers: { origin: app.origin }, body: JSON.stringify({ token, app: appId }) }))).status
  }
  assert.equal(await run("intern", "website-admin-com"), 200)
  assert.equal(await run("intern", "hub-com"), 403)
  assert.equal(await run("ended", "website-admin-com"), 403)
  assert.equal(await run("staff", "hub-com"), 200)
})
