import { NextRequest, NextResponse } from "next/server"
import { createHash } from "crypto"

import { auth } from "@/lib/auth"
import { runAsActor } from "@/lib/test-accounts"
import { prisma } from "@/lib/db"
import { publicBase, publicUrl } from "@/lib/base-path"
import {
  INSTRUCTIONS,
  PROTOCOL_VERSION,
  SERVER_INFO,
  TOOLS,
  randomToken,
  resolveCaller,
  toolsFor,
  runTool,
  saveUpload,
  sha256,
  verifyDownloadLink,
  verifyUploadLink,
  MAX_UPLOAD_BYTES,
} from "@/lib/omnis-mcp"
import { openFileObject } from "@/lib/file-object"
import { findVisibleFile } from "@/lib/file-access-server"
import { Readable } from "node:stream"
import { fileResponseHeaders } from "@/lib/file-serving"
import { completeLargeViaLink, openLargeViaLink } from "@/lib/mcp-large-upload"
import { matchRedirectUri } from "@/lib/oauth-redirect"

/**
 * hadd-omnis — 원격 MCP 서버 (Streamable HTTP) + OAuth 2.1 인가 서버.
 *
 * hadd-ip 를 넓힌 것이다(2026-09-07). 주소(/api/ip-mcp)는 그대로 둔다 — issuer 와
 * resource 식별자가 주소라 바꾸면 붙어 있는 커넥터가 전부 끊긴다. 도구 목록만 넓어졌고
 * 인가는 Omnis 구성원 전원에게 열렸다(지식재산권 도구는 호출 시점에 멤버십으로 건다).
 *
 * Supabase 엣지 함수에서 옮겨 왔다. 프로토콜 처리와 OAuth 흐름은 원본 그대로이고,
 * 달라진 것은 세 가지다.
 *
 *  1. 주소가 바뀐다. `${SUPABASE_URL}/functions/v1/ip-mcp` → 여기.
 *     이미 붙여 둔 커넥터는 새 주소로 다시 연결해야 한다 — issuer 와 resource
 *     식별자가 주소 그 자체라, 옛 주소를 그대로 둘 방법이 없다.
 *  2. 승인 화면이 Omnis 안으로 들어왔다(/ip-mcp/authorize). 예전에는 정적 앱에
 *     띄우고 Supabase 세션 토큰을 헤더로 넘겨받았는데, Omnis 에는 이미 세션이
 *     있으므로 그 왕복이 통째로 사라진다.
 *  3. DB 접근이 Prisma 다. service_role 대신 DB 소유자로 붙으므로 RLS 를
 *     지나가는 것은 같고, 따라서 권한 경계도 여전히 이 코드다.
 *
 * 왜 HTTP 인가
 *  stdio 로 만들면 CLI 에서만 쓸 수 있다. HTTP 로 두면 claude.ai·ChatGPT 의
 *  커스텀 커넥터로 같은 서버를 그대로 붙일 수 있다.
 */
export const dynamic = "force-dynamic"
export const runtime = "nodejs"

const CORS: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, content-type, mcp-protocol-version",
  "Access-Control-Allow-Methods": "POST, GET, OPTIONS",
}

const ACCESS_TTL_SEC = 60 * 60 * 8

/**
 * 이 서버의 공개 주소. 발급자(issuer)이자 보호 자원(resource) 식별자다.
 *
 * 요청에서 오리진을 읽어 만든다 — 미리보기 배포와 프로덕션이 같은 코드를 쓰면서도
 * 각자 자기 주소를 발급자로 말해야 하기 때문이다. 고정해 두면 미리보기에서
 * 인가가 프로덕션으로 새어 나간다.
 */
function baseOf(req: NextRequest): string {
  // 프록시(rewrite) 뒤에서는 요청 origin 이 내부 호스트(omnis-hadd)다. issuer 는
  // 사람이 보는 주소여야 하므로 PUBLIC_URL 이 있으면 그것을 쓴다. basePath 도 붙는다.
  return `${publicBase(req.url)}/api/ip-mcp`
}

function json(body: unknown, status = 200, extra: Record<string, string> = {}) {
  return NextResponse.json(body, {
    status,
    headers: { ...CORS, ...extra, "cache-control": "no-store" },
  })
}

function reply(id: unknown, result: unknown) {
  return json({ jsonrpc: "2.0", id, result })
}

function fail(id: unknown, code: number, message: string) {
  return json({ jsonrpc: "2.0", id, error: { code, message } })
}

/** 함수 이름 뒤에 붙은 부분만 본다. */
function tailOf(req: NextRequest): string {
  const { pathname } = new URL(req.url)

  /*
   * 규격대로 찾아온 주소를 알아본다.
   *
   * issuer 에 경로가 있으면 메타데이터는 호스트와 경로 **사이**에 `.well-known`
   * 을 끼운 자리에 있어야 한다(RFC 8414 §3.1 · RFC 9728). next.config 의
   * rewrite 가 그 주소를 이 핸들러로 보내 주는데, 재작성돼도 `req.url` 은 원래
   * 주소 그대로여서 아래 정규식이 경로를 통째로 지워 버렸다 — 그 결과 규격대로
   * 찾아온 클라이언트만 엉뚱한 응답(서버 정보)을 받았다.
   */
  const spec = /^(?:\/[^/]+)?\/(\.well-known\/[^/]+)(?:\/[^/]+)?\/api\/ip-mcp\/?$/.exec(pathname)
  if (spec) return `/${spec[1]}`

  return pathname.replace(/^.*\/api\/ip-mcp/, "") || "/"
}

// ─── OAuth 메타데이터 ───────────────────────────────────────────────

/** RFC 9728 — 이 자원이 어느 인가 서버를 믿는지 */
function protectedResourceMetadata(base: string) {
  return json({
    resource: base,
    authorization_servers: [base],
    bearer_methods_supported: ["header"],
  })
}

/** RFC 8414 — 인가 서버가 무엇을 할 수 있는지 */
function authorizationServerMetadata(base: string) {
  return json({
    issuer: base,
    authorization_endpoint: `${base}/authorize`,
    token_endpoint: `${base}/token`,
    registration_endpoint: `${base}/register`,
    response_types_supported: ["code"],
    grant_types_supported: ["authorization_code", "refresh_token"],
    // 공개 클라이언트만 받는다. 비밀을 나눠 가질 상대가 아니다.
    token_endpoint_auth_methods_supported: ["none"],
    code_challenge_methods_supported: ["S256"],
    scopes_supported: ["mcp"],
  })
}

/** RFC 7591 — 클라이언트가 스스로 등록한다 */
async function registerClient(req: NextRequest) {
  let body: { client_name?: string; redirect_uris?: string[] }
  try {
    body = (await req.json()) as typeof body
  } catch {
    return json({ error: "invalid_client_metadata" }, 400)
  }

  const uris = body.redirect_uris ?? []
  if (uris.length === 0) {
    return json(
      { error: "invalid_redirect_uri", error_description: "redirect_uris 가 필요합니다." },
      400
    )
  }

  const clientId = `mcp_${randomToken(16)}`
  await prisma.$executeRaw`
    INSERT INTO ip.oauth_clients (client_id, client_name, redirect_uris)
    VALUES (${clientId}, ${body.client_name ?? ""}, ${uris})`

  return json(
    {
      client_id: clientId,
      client_name: body.client_name ?? "",
      redirect_uris: uris,
      token_endpoint_auth_method: "none",
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
    },
    201
  )
}

/** 사용자를 승인 화면으로 보낸다. 로그인 여부는 그 화면이 판단한다. */
async function authorize(req: NextRequest) {
  const url = new URL(req.url)
  const clientId = url.searchParams.get("client_id") ?? ""
  // NextRequest 가 쿼리의 127.0.0.1 을 localhost 로 바꿔 넘긴다 — 비교와 되돌릴 주소는 lib/oauth-redirect.
  const requestedRedirect = url.searchParams.get("redirect_uri") ?? ""
  const challenge = url.searchParams.get("code_challenge") ?? ""
  const method = url.searchParams.get("code_challenge_method") ?? ""
  const state = url.searchParams.get("state")

  const client = (
    await prisma.$queryRaw<{ client_id: string; redirect_uris: string[] }[]>`
      SELECT client_id, redirect_uris FROM ip.oauth_clients WHERE client_id = ${clientId}`
  )[0]

  // 클라이언트나 redirect_uri 가 수상하면 그쪽으로 되돌려 보내지 않는다.
  // 공격자가 지정한 주소로 오류를 흘리면 그것이 곧 통로가 된다.
  if (!client) return new NextResponse("알 수 없는 client_id 입니다.", { status: 400 })
  const redirectUri = matchRedirectUri(client.redirect_uris, requestedRedirect)
  if (!redirectUri) {
    return new NextResponse("등록되지 않은 redirect_uri 입니다.", { status: 400 })
  }
  if (method !== "S256" || !challenge) {
    return new NextResponse("PKCE(S256)가 필요합니다.", { status: 400 })
  }

  const row = (
    await prisma.$queryRaw<{ id: string }[]>`
      INSERT INTO ip.oauth_requests (client_id, redirect_uri, state, code_challenge, resource, scope)
      VALUES (${clientId}, ${redirectUri}, ${state}, ${challenge},
              ${url.searchParams.get("resource")}, ${url.searchParams.get("scope") ?? ""})
      RETURNING id`
  )[0]

  return NextResponse.redirect(publicUrl(`/ip-mcp/authorize?req=${row.id}`, url), {
    headers: { "cache-control": "no-store" },
  })
}

/** 인가 코드·갱신 토큰 → 액세스 토큰 */
async function issueToken(req: NextRequest) {
  const form = new URLSearchParams(await req.text())
  const grant = form.get("grant_type")

  async function mint(clientId: string, userId: string) {
    const access = randomToken(32)
    const refresh = randomToken(32)
    await prisma.$executeRaw`
      INSERT INTO ip.oauth_tokens (access_hash, refresh_hash, client_id, user_id, expires_at)
      VALUES (${sha256(access)}, ${sha256(refresh)}, ${clientId}, ${userId},
              ${new Date(Date.now() + ACCESS_TTL_SEC * 1000)})`
    return json({
      access_token: access,
      token_type: "Bearer",
      expires_in: ACCESS_TTL_SEC,
      refresh_token: refresh,
      scope: "mcp",
    })
  }

  if (grant === "authorization_code") {
    const code = form.get("code") ?? ""
    const verifier = form.get("code_verifier") ?? ""
    const row = (
      await prisma.$queryRaw<
        {
          code_hash: string
          client_id: string
          user_id: string
          redirect_uri: string
          code_challenge: string
          expires_at: Date
          used_at: Date | null
        }[]
      >`SELECT * FROM ip.oauth_codes WHERE code_hash = ${sha256(code)}`
    )[0]

    if (!row || row.used_at) return json({ error: "invalid_grant" }, 400)
    if (row.expires_at < new Date()) {
      return json(
        { error: "invalid_grant", error_description: "코드가 만료되었습니다." },
        400
      )
    }
    // 인가 때 저장한 주소(등록된 호스트 + 요청 포트)와 같은 규칙으로 맞춰 본다.
    if (!matchRedirectUri([row.redirect_uri], form.get("redirect_uri") ?? "")) {
      return json(
        { error: "invalid_grant", error_description: "redirect_uri 가 다릅니다." },
        400
      )
    }

    // PKCE — verifier 의 S256 이 등록된 challenge 와 같아야 한다.
    const computed = createHash("sha256").update(verifier).digest("base64url")
    if (computed !== row.code_challenge) {
      return json(
        { error: "invalid_grant", error_description: "PKCE 검증에 실패했습니다." },
        400
      )
    }

    // 코드는 한 번만. 재사용은 탈취 신호다.
    await prisma.$executeRaw`
      UPDATE ip.oauth_codes SET used_at = now() WHERE code_hash = ${row.code_hash}`
    return mint(row.client_id, row.user_id)
  }

  if (grant === "refresh_token") {
    const refresh = form.get("refresh_token") ?? ""
    const row = (
      await prisma.$queryRaw<{ id: string; client_id: string; user_id: string }[]>`
        SELECT id, client_id, user_id FROM ip.oauth_tokens
         WHERE refresh_hash = ${sha256(refresh)} AND revoked_at IS NULL`
    )[0]
    if (!row) return json({ error: "invalid_grant" }, 400)

    // 갱신할 때마다 옛 토큰은 죽인다(회전).
    await prisma.$executeRaw`
      UPDATE ip.oauth_tokens SET revoked_at = now() WHERE id = ${row.id}::uuid`
    return mint(row.client_id, row.user_id)
  }

  return json({ error: "unsupported_grant_type" }, 400)
}

/**
 * 승인 화면이 부른다. 사람 확인은 Omnis 세션으로 한다.
 *
 * 예전에는 정적 앱에서 Supabase 세션 토큰을 헤더로 넘겨받았다. 승인 화면이
 * Omnis 안으로 들어오면서 그 왕복이 사라졌다 — 같은 오리진이라 쿠키가 그대로
 * 실려 오고, 로그인 화면을 새로 만들 필요도 없다.
 */
async function approve(req: NextRequest) {
  const session = await auth()
  if (!session?.user?.id) return json({ error: "로그인이 필요합니다." }, 401)
  // Omnis 구성원이면 누구나 붙는다. 지식재산권 도구는 호출할 때 따로 멤버십을 본다.

  let body: { req?: string }
  try {
    body = (await req.json()) as typeof body
  } catch {
    return json({ error: "잘못된 요청입니다." }, 400)
  }

  const request = (
    await prisma.$queryRaw<
      {
        id: string
        client_id: string
        redirect_uri: string
        state: string | null
        code_challenge: string
        resource: string | null
        expires_at: Date
      }[]
    >`SELECT * FROM ip.oauth_requests WHERE id = ${body.req ?? ""}::uuid`
  )[0]
  if (!request) return json({ error: "만료되었거나 없는 요청입니다." }, 400)
  if (request.expires_at < new Date()) {
    return json({ error: "요청이 만료되었습니다. 처음부터 다시 시도하세요." }, 400)
  }

  const code = randomToken(32)
  await prisma.$executeRaw`
    INSERT INTO ip.oauth_codes
      (code_hash, client_id, user_id, redirect_uri, code_challenge, resource)
    VALUES (${sha256(code)}, ${request.client_id}, ${session.user.id},
            ${request.redirect_uri}, ${request.code_challenge}, ${request.resource})`
  await prisma.$executeRaw`DELETE FROM ip.oauth_requests WHERE id = ${request.id}::uuid`

  const target = new URL(request.redirect_uri)
  target.searchParams.set("code", code)
  if (request.state) target.searchParams.set("state", request.state)
  return json({ redirect: target.toString() })
}

/**
 * create_upload_link 가 준 링크로 들어오는 파일 (multipart, 필드 이름 file).
 * 사람은 Bearer 토큰이 아니라 링크의 서명으로 안다 — lib/omnis-mcp 의 signUploadLink.
 */
async function uploadViaLink(req: NextRequest) {
  const grant = await verifyUploadLink(new URL(req.url).searchParams.get("t") ?? "")
  if (!grant) {
    return json({ error: "링크가 만료되었거나 올바르지 않습니다. create_upload_link 로 다시 만드세요." }, 401)
  }

  let form: FormData
  try {
    form = await req.formData()
  } catch {
    return json({ error: "multipart/form-data 의 file 필드로 보내세요. 예: curl -F file=@경로 '<링크>'" }, 400)
  }
  const file = form.get("file")
  if (!file || typeof file === "string") {
    return json({ error: "file 필드가 없습니다. 예: curl -F file=@경로 '<링크>'" }, 400)
  }
  if (file.size > MAX_UPLOAD_BYTES) {
    return json({
      error: `${Math.floor(MAX_UPLOAD_BYTES / 1024 / 1024)}MB 가 넘는 파일은 이 한 줄로 올리지 못합니다. create_upload_link 응답의 「큰 파일」 절차(python3 스크립트)로 올리세요.`,
    }, 413)
  }

  const saved = await saveUpload({
    name: file.name, body: Buffer.from(await file.arrayBuffer()), mimeType: file.type, taskId: grant.taskId,
    privateToUserId: grant.isPrivate ? grant.userId : null,
  })
  if ("error" in saved) return json(saved, 400)
  return json({ ...saved, next: `post_message 의 files 에 "${saved.id}" 를 넣으면 첨부로 붙습니다.` }, 201)
}

/** 큰 파일 — 세션 열기 + 조각 서명(lib/mcp-large-upload.ts). 링크가 자격이다 */
async function openLargeUpload(req: NextRequest) {
  const grant = await verifyUploadLink(new URL(req.url).searchParams.get("t") ?? "")
  if (!grant) return json({ error: "링크가 만료되었거나 올바르지 않습니다. create_upload_link 로 다시 만드세요." }, 401)
  const r = await openLargeViaLink(grant, await req.json().catch(() => null))
  return json(r.body, r.status)
}

/** 큰 파일 — 조각을 다 올린 뒤. 세션 토큰이 자격이고, 링크가 아직 살아 있으면 업무 첨부까지 */
async function completeLargeUpload(req: NextRequest) {
  const grant = await verifyUploadLink(new URL(req.url).searchParams.get("t") ?? "")
  const r = await completeLargeViaLink(await req.json().catch(() => null), grant)
  return json(r.body, r.status)
}

/**
 * read_file 이 준 내려받기 링크. 화면의 /api/files/[id]/raw 처럼 NAS 에서 흘려보낸다 —
 * 그 라우트는 세션이 필요해 셸(curl)에서 쓸 수 없다.
 */
async function downloadViaLink(req: NextRequest) {
  const grant = await verifyDownloadLink(new URL(req.url).searchParams.get("t") ?? "")
  if (!grant) {
    return json({ error: "링크가 만료되었거나 올바르지 않습니다. read_file 로 다시 받으세요." }, 401)
  }
  // 링크를 받은 사람이 지금도 볼 수 있는 파일만 — 방을 나갔으면 링크가 남아 있어도 받지 못한다(lib/file-access.ts)
  const file = await findVisibleFile(grant.fileId, grant.userId)
  if (!file) return json({ error: "파일 없음" }, 404)

  const object = await openFileObject(file)
  return new NextResponse(Readable.toWeb(object.body) as ReadableStream, {
    headers: {
      ...CORS,
      ...fileResponseHeaders({ mimeType: file.mimeType, name: file.name, attachment: true }),
      "cache-control": "no-store",
    },
  })
}

// ─── 라우팅 ─────────────────────────────────────────────────────────

export async function OPTIONS() {
  return new NextResponse(null, { headers: CORS })
}

export async function GET(req: NextRequest) {
  const base = baseOf(req)
  const tail = tailOf(req)

  if (tail === "/.well-known/oauth-protected-resource") {
    return protectedResourceMetadata(base)
  }
  if (
    tail === "/.well-known/oauth-authorization-server" ||
    tail === "/.well-known/openid-configuration"
  ) {
    return authorizationServerMetadata(base)
  }
  if (tail === "/authorize") return authorize(req)
  if (tail === "/download") return downloadViaLink(req)

  // Streamable HTTP 클라이언트는 서버가 먼저 보낼 메시지를 받으려고 GET(Accept: text/event-stream)을 연다.
  // 이 서버는 먼저 보낼 것이 없다 — 규약대로 405 로 답해야 클라이언트가 그 스트림을 포기한다.
  // 200 JSON 으로 답하고 끊었더니 클라이언트가 곧바로 다시 열어 초당 12건, 운영 요청의 66% 가 됐다(2026-09-15 로그).
  if ((req.headers.get("accept") ?? "").includes("text/event-stream")) {
    return new NextResponse(null, {
      status: 405,
      headers: { ...CORS, Allow: "POST, OPTIONS", "cache-control": "no-store" },
    })
  }

  // 커넥터가 살아 있는지 볼 때 GET 을 던지는 클라이언트가 있다.
  return json({ ...SERVER_INFO, transport: "streamable-http" })
}

export async function POST(req: NextRequest) {
  const base = baseOf(req)
  const tail = tailOf(req)

  if (tail === "/register") return registerClient(req)
  if (tail === "/token") return issueToken(req)
  if (tail === "/approve") return approve(req)
  if (tail === "/upload") return uploadViaLink(req)
  if (tail === "/upload/large") return openLargeUpload(req)
  if (tail === "/upload/large/complete") return completeLargeUpload(req)

  let message: { id?: unknown; method?: string; params?: Record<string, unknown> }
  try {
    message = (await req.json()) as typeof message
  } catch {
    return fail(null, -32700, "본문을 JSON 으로 읽지 못했습니다.")
  }

  const { id, method, params } = message

  // 알림(notification)은 id 가 없다. 답을 기다리지 않으므로 본문 없이 끝낸다.
  if (id === undefined || id === null) {
    return new NextResponse(null, { status: 202, headers: CORS })
  }

  if (method === "initialize") {
    return reply(id, {
      protocolVersion: PROTOCOL_VERSION,
      capabilities: { tools: {} },
      serverInfo: SERVER_INFO,
      // 클라이언트가 시스템 프롬프트에 실어주는 자리. 여기까지 읽어주는 도구라면
      // 지침을 미리 알고 오고, 아니어도 쓰기 게이트에서 한 번 더 걸린다.
      instructions: INSTRUCTIONS,
    })
  }

  if (method === "ping") return reply(id, {})

  // 여기부터는 누구인지 알아야 한다.
  const caller = await resolveCaller(req.headers.get("authorization"))
  if (!caller) {
    return json(
      {
        jsonrpc: "2.0",
        id,
        error: {
          code: -32001,
          message:
            "토큰이 없거나 폐기되었습니다. AI 도구에서 연결을 다시 시작하세요(OAuth). 개인 토큰은 IP 플랫폼의 「AI 도구 설치하기」에서 발급합니다.",
        },
      },
      401,
      {
        // OAuth 를 쓰는 클라이언트는 이 헤더를 보고 스스로 등록·인가를 시작한다.
        // `.well-known` 을 호스트 루트에 둘 수 없어서 주소를 명시해 준다.
        "www-authenticate": `Bearer realm="hadd-omnis", resource_metadata="${base}/.well-known/oauth-protected-resource"`,
      }
    )
  }

  if (method === "tools/list") return reply(id, { tools: toolsFor(caller) })

  if (method === "tools/call") {
    const name = params?.name as string
    const args = (params?.arguments as Record<string, unknown>) ?? {}
    // 시험 계정이면 「시험 계정이 하는 중」 으로 — 이 안에서 만들어지는 알림은 건너뛴다(lib/test-accounts.ts)
    const result = await runAsActor(caller.userId, () => runTool(name, args, caller, { base }))

    if ("error" in result) {
      // 도구가 실패한 것은 프로토콜 오류가 아니다. isError 로 알려 모델이
      // 스스로 고쳐 다시 부르게 한다.
      return reply(id, {
        content: [{ type: "text", text: result.error }],
        isError: true,
      })
    }
    const content: Record<string, string>[] = [{ type: "text", text: result.text }]
    if ("image" in result) content.push({ type: "image", data: result.image.data, mimeType: result.image.mimeType })
    return reply(id, { content })
  }

  return fail(id, -32601, `지원하지 않는 메서드입니다: ${method}`)
}
