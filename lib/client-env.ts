/**
 * 사용 환경 — 기능 요청 · 문의를 보낼 때 함께 남겨, 기기 · 화면에 따라 나는 오류를 개발자가 되짚게 한다.
 *
 * 남기는 것: 기기 종류 · OS · 브라우저(이름과 큰 버전) · 뷰포트와 화면 크기(CSS px) · 화소 배율 · 설치 앱(PWA) 여부 · 앱 커밋 · 보낸 곳.
 * 남기지 않는 것: IP · 위치 · 언어/시간대 · User-Agent 원문 — 사람을 짚을 수 있는 값은 받아도 버린다(sanitizeClientEnv 의 허용 목록).
 * 순수 함수(시험: client-env.test.ts). 브라우저에서 모으는 쪽은 collectClientEnv(lib/client-env-browser.ts).
 */

export type ClientSurface = "web" | "pwa" | "mcp"

export interface ClientEnv {
  /** 폰 · 태블릿 · PC */
  device?: string
  /** iOS 18.2 · Android 15 · macOS · Windows … */
  os?: string
  /** Safari 18 · Chrome 131 … */
  browser?: string
  /** CSS px "390x844" */
  viewport?: string
  /** CSS px "390x844" */
  screen?: string
  dpr?: number
  /** 홈 화면에 설치한 앱(standalone)으로 열었는가 */
  pwa?: boolean
  /** 앱 배포 커밋 7자리 */
  commit?: string
  /** 보낸 곳 — 앱 화면(web · pwa) 또는 MCP 클라이언트 */
  surface?: ClientSurface
}

const SIZE = /^\d{2,5}x\d{2,5}$/
const COMMIT = /^[0-9a-f]{7}$/
const SURFACES: readonly ClientSurface[] = ["web", "pwa", "mcp"]

/** 짧은 이름 칸 — 글자 · 숫자 · 공백 · 점 · 밑줄 · 하이픈만, 40자 */
function label(v: unknown): string | undefined {
  if (typeof v !== "string") return undefined
  const s = v.replace(/[^\p{L}\p{N} ._-]/gu, "").trim().slice(0, 40)
  return s || undefined
}

/**
 * 화면이 보낸 값을 허용 목록으로 거른다. 모르는 키(ip · location · userAgent …)는 버리고, 모양이 틀린 값도 버린다.
 * 남는 것이 없으면 null.
 */
export function sanitizeClientEnv(raw: unknown): ClientEnv | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null
  const r = raw as Record<string, unknown>
  const env: ClientEnv = {}
  const device = label(r.device)
  const os = label(r.os)
  const browser = label(r.browser)
  if (device) env.device = device
  if (os) env.os = os
  if (browser) env.browser = browser
  if (typeof r.viewport === "string" && SIZE.test(r.viewport)) env.viewport = r.viewport
  if (typeof r.screen === "string" && SIZE.test(r.screen)) env.screen = r.screen
  if (typeof r.dpr === "number" && Number.isFinite(r.dpr) && r.dpr > 0 && r.dpr <= 10) env.dpr = Math.round(r.dpr * 100) / 100
  if (typeof r.pwa === "boolean") env.pwa = r.pwa
  if (typeof r.commit === "string" && COMMIT.test(r.commit)) env.commit = r.commit
  if (typeof r.surface === "string" && (SURFACES as readonly string[]).includes(r.surface)) env.surface = r.surface as ClientSurface
  return Object.keys(env).length ? env : null
}

/** User-Agent 에서 기기 · OS · 브라우저를 읽는다. 원문은 돌려주지 않는다 */
export function describeUserAgent(ua: string, opts: { maxTouchPoints?: number } = {}): Pick<ClientEnv, "device" | "os" | "browser"> {
  const out: Pick<ClientEnv, "device" | "os" | "browser"> = {}
  const ver = (m: RegExpMatchArray | null, i = 1) => (m ? m[i].replace(/_/g, ".") : "")
  // iPadOS 13+ 사파리는 Mac 으로 자신을 밝힌다 — 터치가 있으면 아이패드
  const ipadAsMac = /Macintosh/.test(ua) && (opts.maxTouchPoints ?? 0) > 1

  if (/iPhone|iPod/.test(ua)) {
    out.device = "폰"
    out.os = `iOS ${ver(ua.match(/OS (\d+(?:_\d+)?)/))}`.trim()
  } else if (/iPad/.test(ua) || ipadAsMac) {
    out.device = "태블릿"
    out.os = `iPadOS ${ver(ua.match(/OS (\d+(?:_\d+)?)/))}`.trim()
  } else if (/Android/.test(ua)) {
    out.device = /Mobile/.test(ua) ? "폰" : "태블릿"
    out.os = `Android ${ver(ua.match(/Android (\d+(?:\.\d+)?)/))}`.trim()
  } else if (/Windows/.test(ua)) {
    out.device = "PC"
    out.os = "Windows"
  } else if (/Macintosh|Mac OS X/.test(ua)) {
    out.device = "PC"
    out.os = "macOS"
  } else if (/CrOS/.test(ua)) {
    out.device = "PC"
    out.os = "ChromeOS"
  } else if (/Linux/.test(ua)) {
    out.device = "PC"
    out.os = "Linux"
  }

  const pick: [RegExp, string][] = [
    [/KAKAOTALK\/?\s?(\d+)?/i, "카카오톡 인앱"],
    [/NAVER\(inapp/i, "네이버 인앱"],
    [/SamsungBrowser\/(\d+)/, "삼성 인터넷"],
    [/Edg(?:A|iOS)?\/(\d+)/, "Edge"],
    [/Whale\/(\d+)/, "Whale"],
    [/(?:OPR|Opera)\/(\d+)/, "Opera"],
    [/FxiOS\/(\d+)/, "Firefox"],
    [/Firefox\/(\d+)/, "Firefox"],
    [/CriOS\/(\d+)/, "Chrome"],
    [/Chrome\/(\d+)/, "Chrome"],
    [/Version\/(\d+(?:\.\d+)?).*Safari/, "Safari"],
  ]
  for (const [re, name] of pick) {
    const m = ua.match(re)
    if (m) {
      out.browser = m[1] ? `${name} ${m[1]}` : name
      break
    }
  }
  // iOS 설치 앱(standalone)은 Version/ · Safari 표식이 빠진다 — WebKit 이면 사파리 엔진
  if (!out.browser && /AppleWebKit/.test(ua) && /iPhone|iPad|iPod|Macintosh/.test(ua)) out.browser = "Safari(WebKit)"
  return out
}

/** 관리 화면 · MCP · 메일에 쓰는 한 줄 — 「폰 · iOS 18.2 · Safari 18 · 뷰포트 390x844 · 화면 390x844 @3x · 설치 앱 · 커밋 31452b8」 */
export function clientEnvLine(raw: unknown): string {
  const env = sanitizeClientEnv(raw)
  if (!env) return ""
  const parts: string[] = []
  if (env.surface === "mcp") parts.push("MCP")
  if (env.device) parts.push(env.device)
  if (env.os) parts.push(env.os)
  if (env.browser) parts.push(env.browser)
  if (env.viewport) parts.push(`뷰포트 ${env.viewport}`)
  if (env.screen) parts.push(`화면 ${env.screen}${env.dpr ? ` @${env.dpr}x` : ""}`)
  if (env.pwa !== undefined && env.surface !== "mcp") parts.push(env.pwa ? "설치 앱" : "브라우저")
  if (env.commit) parts.push(`커밋 ${env.commit}`)
  return parts.join(" · ")
}
