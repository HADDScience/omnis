import { test } from "node:test"
import assert from "node:assert/strict"
import { canUsePip, issuerTarget, looksLikeAppPassword, parseSaved, LAST_STEP, STEPS } from "./connect-steps"

const media = (matches: boolean) => () => ({ matches })

test("안내 창 — Chrome · Edge 데스크톱(넓은 화면 · documentPictureInPicture)만", () => {
  const pip = {}
  assert.equal(canUsePip({ documentPictureInPicture: pip, isSecureContext: true, matchMedia: media(true) }), true)
  // Safari · Firefox — API 없음
  assert.equal(canUsePip({ isSecureContext: true, matchMedia: media(true) }), false)
  // 폰 · 좁은 화면
  assert.equal(canUsePip({ documentPictureInPicture: pip, isSecureContext: true, matchMedia: media(false) }), false)
  // http 운영 주소 같은 보안 컨텍스트 밖
  assert.equal(canUsePip({ documentPictureInPicture: pip, isSecureContext: false, matchMedia: media(true) }), false)
  assert.equal(canUsePip({ documentPictureInPicture: pip }), false)
})

test("웍스 화면 — 폰 · 좁은 화면은 새 탭, PC 는 오른쪽에 1000px 이상 팝업", () => {
  assert.deepEqual(issuerTarget(false, { availWidth: 1920, availHeight: 1080 }), { kind: "tab" })
  assert.deepEqual(issuerTarget(true, { availWidth: 900, availHeight: 700 }), { kind: "tab" })
  const pc = issuerTarget(true, { availWidth: 1440, availHeight: 900, availLeft: 0, availTop: 25 })
  assert.equal(pc.kind, "popup")
  const f = pc.kind === "popup" ? pc.features : ""
  const n = (k: string) => Number(new RegExp(`${k}=(\\d+)`).exec(f)?.[1])
  assert.ok(n("width") >= 1000)
  assert.equal(n("left") + n("width"), 1440) // 오른쪽 끝에 붙인다
  assert.equal(n("top"), 45)
  // 큰 화면에서도 1100 을 넘지 않는다
  const big = issuerTarget(true, { availWidth: 2560, availHeight: 1400 })
  assert.match(big.kind === "popup" ? big.features : "", /width=1100/)
  // 두 번째 모니터(availLeft) 기준
  const second = issuerTarget(true, { availWidth: 1920, availHeight: 1080, availLeft: 1440 })
  assert.match(second.kind === "popup" ? second.features : "", /left=2260/)
})

test("클립보드 값이 외부 앱 비밀번호처럼 보이는가", () => {
  for (const ok of ["Ab12Cd34Ef56", "abcdEFGHijkl", "x7#k9!qz", "A".repeat(64)]) assert.equal(looksLikeAppPassword(ok), true, ok)
  for (const no of [null, undefined, "", "옴니스", "short", "has space here", "me@haddscience.com", "https://common.worksmobile.com", "비밀번호비밀번호12", "A".repeat(65)]) {
    assert.equal(looksLikeAppPassword(no), false, String(no))
  }
  assert.equal(looksLikeAppPassword("  Ab12Cd34Ef56\n"), true) // 앞뒤 공백은 지운다
})

test("이어하기 저장값 — 범위 밖 · 깨진 값은 버린다", () => {
  assert.equal(STEPS.length, 6)
  assert.deepEqual(parseSaved(JSON.stringify({ address: "a@b.c", left: true })), { address: "a@b.c", left: true })
  assert.deepEqual(parseSaved(JSON.stringify({ left: false })), { address: "", left: false })
  // 예전 꼴 — 1단계는 아직 웍스에 안 간 것, 그 뒤는 간 것
  assert.deepEqual(parseSaved(JSON.stringify({ step: 0, address: "a@b.c", copied: true })), { address: "a@b.c", left: false })
  assert.deepEqual(parseSaved(JSON.stringify({ step: LAST_STEP })), { address: "", left: true })
  for (const bad of [null, "", "{", JSON.stringify({ step: -1 }), JSON.stringify({ step: LAST_STEP + 1 }), JSON.stringify({ step: 1.5 }), JSON.stringify({ step: "2" })]) {
    assert.equal(parseSaved(bad), null, String(bad))
  }
})

test("폰 동영상 PiP — iOS 는 webkit, 그 밖은 표준, 데스크톱 · 미지원은 화면 안 카드", async () => {
  const { videoPipMode } = await import("./connect-steps")
  const base = { wide: false, canPlayMp4: true, hasRequestPip: false, pictureInPictureEnabled: false, hasWebkitPresentation: false, webkitSupportsPip: false }
  // iOS Safari — webkitSetPresentationMode 가 있고 PiP 를 지원
  assert.equal(videoPipMode({ ...base, hasWebkitPresentation: true, webkitSupportsPip: true, hasRequestPip: true, pictureInPictureEnabled: true }), "webkit")
  // Android Chrome 등 — 표준 API
  assert.equal(videoPipMode({ ...base, hasRequestPip: true, pictureInPictureEnabled: true }), "standard")
  // API 는 있지만 꺼져 있음(pictureInPictureEnabled false) · webkit 은 있지만 PiP 미지원(일부 iPhone)
  assert.equal(videoPipMode({ ...base, hasRequestPip: true, pictureInPictureEnabled: false }), null)
  assert.equal(videoPipMode({ ...base, hasWebkitPresentation: true, webkitSupportsPip: false }), null)
  // H.264 mp4 를 못 틀면 안내 영상을 쓸 수 없다
  assert.equal(videoPipMode({ ...base, canPlayMp4: false, hasRequestPip: true, pictureInPictureEnabled: true }), null)
  // iOS 홈 화면 앱 — API 는 다 있다고 답하지만 창이 안 뜬다(WebKit 280627 · 303885). 안드로이드 홈 화면 앱은 표준 API 로 뜬다
  const ios = { ...base, hasWebkitPresentation: true, webkitSupportsPip: true, hasRequestPip: true, pictureInPictureEnabled: true }
  assert.equal(videoPipMode({ ...ios, standalone: true }), null)
  assert.equal(videoPipMode({ ...base, hasRequestPip: true, pictureInPictureEnabled: true, standalone: true }), "standard")
  // 데스크톱은 기존 Document PiP · 화면 안 카드 (아래 이어서)
  assert.equal(videoPipMode({ ...base, wide: true, hasRequestPip: true, pictureInPictureEnabled: true }), null)
})

test("안내 영상 — 로그인~복사 다섯 단계를 perStep 초씩 돌고 처음으로", async () => {
  const { videoStepAt, STEP_VIDEO, WORKS_STEPS } = await import("./connect-steps")
  const per = STEP_VIDEO.perStep
  assert.deepEqual(WORKS_STEPS.map((s) => s.id), ["login", "create", "name", "generate", "copy"])
  assert.equal(videoStepAt(0), 0)
  assert.equal(videoStepAt(per + 0.1), 1)
  assert.equal(videoStepAt(4 * per + 0.5), 4)
  assert.equal(videoStepAt(5 * per + 0.1), 0)
})

test("iOS 홈 화면 앱만 웍스를 Safari 스킴으로 — 안드로이드 홈 화면 앱 · 사파리 탭 · 데스크톱은 그대로", async () => {
  const { opensInSafari, safariUrl } = await import("./connect-steps")
  assert.equal(opensInSafari({ wide: false, standalone: true, hasWebkitPresentation: true }), true)
  // 안드로이드 홈 화면 앱(크롬) — webkit API 가 없다
  assert.equal(opensInSafari({ wide: false, standalone: true, hasWebkitPresentation: false }), false)
  // 아이폰 사파리 탭
  assert.equal(opensInSafari({ wide: false, standalone: false, hasWebkitPresentation: true }), false)
  // 아이패드 넓은 화면 · 데스크톱
  assert.equal(opensInSafari({ wide: true, standalone: true, hasWebkitPresentation: true }), false)
  assert.equal(safariUrl("https://common.worksmobile.com/security-settings/app-password"), "x-safari-https://common.worksmobile.com/security-settings/app-password")
  assert.equal(safariUrl("http://localhost:3004/x"), "http://localhost:3004/x")
})
