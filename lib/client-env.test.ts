import { test } from "node:test"
import assert from "node:assert/strict"
import { clientEnvLine, describeUserAgent, sanitizeClientEnv } from "./client-env"

const IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.2 Mobile/15E148 Safari/604.1"
const IPHONE_PWA = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148"
const IPAD_AS_MAC = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15"
const GALAXY = "Mozilla/5.0 (Linux; Android 14; SM-S928N) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/26.0 Chrome/122.0.0.0 Mobile Safari/537.36"
const MAC_CHROME = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
const WIN_EDGE = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0"
const KAKAO = "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 KAKAOTALK 10.8.5"

test("UA → 기기 · OS · 브라우저", () => {
  assert.deepEqual(describeUserAgent(IPHONE), { device: "폰", os: "iOS 18.2", browser: "Safari 18.2" })
  assert.deepEqual(describeUserAgent(IPHONE_PWA), { device: "폰", os: "iOS 18.2", browser: "Safari(WebKit)" })
  assert.deepEqual(describeUserAgent(IPAD_AS_MAC, { maxTouchPoints: 5 }), { device: "태블릿", os: "iPadOS", browser: "Safari 18.1" })
  assert.deepEqual(describeUserAgent(IPAD_AS_MAC), { device: "PC", os: "macOS", browser: "Safari 18.1" })
  assert.deepEqual(describeUserAgent(GALAXY), { device: "폰", os: "Android 14", browser: "삼성 인터넷 26" })
  assert.deepEqual(describeUserAgent(MAC_CHROME), { device: "PC", os: "macOS", browser: "Chrome 131" })
  assert.deepEqual(describeUserAgent(WIN_EDGE), { device: "PC", os: "Windows", browser: "Edge 131" })
  assert.equal(describeUserAgent(KAKAO).browser, "카카오톡 인앱 10")
  assert.deepEqual(describeUserAgent(""), {})
})

test("허용 목록 밖(IP · 위치 · UA 원문 · 언어)은 버리고, 모양이 틀린 값도 버린다", () => {
  const env = sanitizeClientEnv({
    device: "폰", os: "iOS 18.2", browser: "Safari 18.2", viewport: "390x844", screen: "390x844", dpr: 3, pwa: true, commit: "31452b8", surface: "pwa",
    ip: "203.0.113.7", location: { lat: 37.2, lng: 127.0 }, userAgent: IPHONE, language: "ko-KR", timezone: "Asia/Seoul",
  })
  assert.deepEqual(env, { device: "폰", os: "iOS 18.2", browser: "Safari 18.2", viewport: "390x844", screen: "390x844", dpr: 3, pwa: true, commit: "31452b8", surface: "pwa" })
  assert.deepEqual(sanitizeClientEnv({ viewport: "390*844", screen: "wide", dpr: -1, commit: "dev", surface: "desktop", pwa: "yes", os: "<script>" }), { os: "script" })
  assert.equal(sanitizeClientEnv({ ip: "1.2.3.4" }), null)
  assert.equal(sanitizeClientEnv(null), null)
  assert.equal(sanitizeClientEnv([1]), null)
  assert.equal(sanitizeClientEnv("폰"), null)
  assert.equal(sanitizeClientEnv({ device: "x".repeat(200) })?.device?.length, 40)
})

test("한 줄 — 관리 화면 · MCP · 메일", () => {
  assert.equal(
    clientEnvLine({ device: "폰", os: "iOS 18.2", browser: "Safari 18.2", viewport: "390x664", screen: "390x844", dpr: 3, pwa: true, commit: "31452b8", ip: "1.2.3.4" }),
    "폰 · iOS 18.2 · Safari 18.2 · 뷰포트 390x664 · 화면 390x844 @3x · 설치 앱 · 커밋 31452b8",
  )
  assert.equal(clientEnvLine({ device: "PC", os: "macOS", browser: "Chrome 131", viewport: "1440x900", pwa: false }), "PC · macOS · Chrome 131 · 뷰포트 1440x900 · 브라우저")
  assert.equal(clientEnvLine({ surface: "mcp" }), "MCP")
  assert.equal(clientEnvLine(null), "")
  assert.equal(clientEnvLine({ ip: "1.2.3.4" }), "")
})
