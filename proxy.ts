import { NextResponse, type NextFetchEvent, type NextMiddleware, type NextRequest } from "next/server"
import { authProxy } from "@/lib/auth"
import { INTERN_HOME, internPageGated } from "@/lib/access/intern-policy"
import { maintenancePageHtml } from "@/lib/maintenance/page"
import { BYPASS_COOKIE, BYPASS_FLAG_COOKIE, BYPASS_MAX_AGE, BYPASS_QUERY, RETRY_AFTER_SECONDS, decide } from "@/lib/maintenance/rules"
import { SIMULATE_COOKIE, readMaintenanceState, simulatedState } from "@/lib/maintenance/state"
import { RETURN_HEADER, hasSessionCookie, loginPath, needsLogin } from "@/lib/login-return"

/**
 * 점검이 아닐 때의 화면 요청 — 로그인해야 보이는 화면인데 세션 쿠키가 없으면 로그인 화면으로 307,
 * 원래 주소를 callbackUrl 에 싣는다(2026-11-12 핫픽스, lib/login-return.ts). 서버 컴포넌트는 요청 경로를 모르므로
 * 원래 주소를 요청 헤더에도 실어 넘긴다 — 쿠키는 있는데 세션이 끝난 경우 layout · page 가 그 주소로 보낸다.
 */
function passOrLogin(request: NextRequest, event: NextFetchEvent): NextResponse | Promise<NextResponse> {
  const url = request.nextUrl
  const back = `${url.basePath}${url.pathname}${url.search}`
  if (needsLogin(url.pathname) && !hasSessionCookie(request.cookies.getAll().map((c) => c.name))) {
    const [path, query] = loginPath(back).split("?")
    const login = url.clone()
    login.pathname = path
    login.search = query ? `?${query}` : ""
    const res = NextResponse.redirect(login, 307)
    res.headers.set("Cache-Control", "no-store")
    return res
  }
  const headers = new Headers(request.headers)
  headers.set(RETURN_HEADER, back)
  const pass = () => NextResponse.next({ request: { headers } })
  // 인턴에게 닫힌 화면 — 세션을 읽어 인턴이면 그리기 전에 채팅으로. page 는 DB 를 읽지 않는다(2026-12-14 점검)
  if (internPageGated(url.pathname)) return internGate(request, event, pass)
  return pass()
}

/**
 * 감싸개로 역할만 읽고, 감싸개가 만든 응답은 쓰지 않는다.
 * 감싸개는 응답에 세션 쿠키를 다시 써 준다(만료 연장 · 못 푸는 쿠키 지우기). 닫힌 화면의 미리 받기(/omnis · /tasks/projects)는
 * 화면을 쓰는 동안 계속 나가는데, 쿠키가 바뀌기 전에 떠난 요청의 답이 예전 쿠키를 다시 심어 로그아웃 · 세션 만료를 되돌렸다
 * (2026-12-14 session-expired.spec 이 CI 에서 흔들림 — 끝난 세션이 되살아나 「로그인이 만료됐습니다」 가 안 떴다).
 * 세션 쿠키는 /api/auth 가 맡는다. 여기서는 응답을 새로 만든다.
 */
async function internGate(request: NextRequest, event: NextFetchEvent, pass: () => NextResponse): Promise<NextResponse> {
  let intern = false
  const run = authProxy((req) => {
    intern = (req.auth?.user as { role?: string } | undefined)?.role === "INTERN"
    return NextResponse.next()
  }) as unknown as NextMiddleware // 감싸개는 미들웨어 · 라우트 양쪽 모양이라 타입이 라우트 쪽으로 잡힌다
  await run(request, event)
  if (!intern) return pass()
  // 감싸개가 넘기는 req 는 AUTH_URL 기준으로 다시 만든 것이라 basePath 를 모른다 — 원래 요청의 주소로 만든다
  const home = request.nextUrl.clone()
  home.pathname = INTERN_HOME
  home.search = ""
  const res = NextResponse.redirect(home, 307)
  res.headers.set("Cache-Control", "no-store")
  return res
}

/**
 * 점검 스위치(lib/maintenance) — mode 가 maintenance 일 때만 일한다. 그 밖에는 그대로 넘긴다.
 * 스위치 값은 인스턴스마다 30초 메모리 캐시라, 이 함수가 요청마다 스토어를 읽지는 않는다.
 * 화면 요청만 받는다(API 는 matcher 밖 — 이유는 lib/maintenance/rules.ts).
 * 켜고 끄는 법: mydocs/manual/maintenance-switch.md
 */
export async function proxy(request: NextRequest, event: NextFetchEvent) {
  const state =
    simulatedState(request.cookies.get(SIMULATE_COOKIE)?.value) ?? (await readMaintenanceState())
  if (state.mode !== "maintenance") return passOrLogin(request, event)

  const url = request.nextUrl
  const decision = decide({
    pathname: url.pathname,
    bypassCookie: request.cookies.get(BYPASS_COOKIE)?.value,
    bypassQuery: url.searchParams.get(BYPASS_QUERY),
    bypassToken: process.env.MAINTENANCE_BYPASS_TOKEN,
  })

  switch (decision.action) {
    case "pass":
      return passOrLogin(request, event)
    case "grant-bypass": {
      const clean = url.clone()
      clean.searchParams.delete(BYPASS_QUERY)
      const res = NextResponse.redirect(clean)
      res.cookies.set(BYPASS_COOKIE, process.env.MAINTENANCE_BYPASS_TOKEN!, {
        httpOnly: true,
        secure: url.protocol === "https:",
        sameSite: "lax",
        path: "/",
        maxAge: BYPASS_MAX_AGE,
      })
      res.cookies.set(BYPASS_FLAG_COOKIE, "1", { sameSite: "lax", path: "/", maxAge: BYPASS_MAX_AGE })
      res.headers.set("Cache-Control", "no-store")
      return res
    }
    case "page":
      return new NextResponse(
        maintenancePageHtml({ message: state.message, updatedAt: state.updatedAt, retryAfterSeconds: RETRY_AFTER_SECONDS }),
        {
          status: 503,
          headers: {
            "Content-Type": "text/html; charset=utf-8",
            "Retry-After": String(RETRY_AFTER_SECONDS),
            "Cache-Control": "no-store",
            "X-Robots-Tag": "noindex",
          },
        },
      )
  }
}

export const config = {
  /*
   * API · Workflow · Next 의 정적 자원 · 이미지 최적화 · 확장자가 있는 파일(아이콘 · sw.js · 영상)은
   * 아예 들르지 않는다. 화면(페이지 · RSC) 요청만 proxy 함수 호출이 하나씩 늘어난다.
   */
  matcher: ["/((?!api/|api$|\\.well-known/|_next/static|_next/image|.*\\.[A-Za-z0-9]+$).*)"],
}
