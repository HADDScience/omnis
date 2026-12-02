/** NAS 이름 색인 규칙 — 찾기 말 · 이름 비교(NFC/NFD · 대소문자) · 경로 관계. 실행: pnpm test:unit */
import { test } from "node:test"
import assert from "node:assert/strict"

import { hitLine, isUnder, nameKeyOf, nameMatches, parentOf, queryTerms, vanishedChildren } from "./nas-index-rules"

test("이름 키 — 맥이 만든 NFD 이름과 NFC 이름이 같다, 대소문자 무시", () => {
  const nfd = "사업계획서_PCT.pdf".normalize("NFD")
  assert.equal(nameKeyOf(nfd), nameKeyOf("사업계획서_pct.PDF"))
})

test("찾기 말 — 띄어 쓴 낱말은 모두 들어 있어야 하고, 따옴표는 한 덩어리", () => {
  assert.deepEqual(queryTerms("  뇌 오가노이드   PCT "), ["오가노이드", "pct"])
  assert.deepEqual(queryTerms('"예비 지원과제" 2026'), ["예비 지원과제", "2026"])
  assert.deepEqual(queryTerms("뇌"), ["뇌"]) // 한 글자뿐이면 남긴다
  assert.deepEqual(queryTerms("   "), [])
})

test("이름 맞추기 — 부분 일치 AND, 낱말이 없으면 안 맞는다", () => {
  const key = nameKeyOf("[2026] 뇌 오가노이드 PCT 출원서_최종.hwp")
  assert.ok(nameMatches(key, queryTerms("오가노이드 pct")))
  assert.ok(nameMatches(key, queryTerms("출원서 최종")))
  assert.ok(!nameMatches(key, queryTerms("오가노이드 상표")))
  assert.ok(!nameMatches(key, []))
})

test("경로 — 부모 · 아래인지(같은 이름으로 시작하는 옆 폴더는 아래가 아니다)", () => {
  assert.equal(parentOf("/HADD Science/a/b.pdf"), "/HADD Science/a")
  assert.equal(parentOf("/HADD Science"), "")
  assert.ok(isUnder("/HADD Science/(2026) 예비 지원과제/x.pdf", "/HADD Science/(2026) 예비 지원과제"))
  assert.ok(isUnder("/HADD Science/a", "/HADD Science/a/"))
  assert.ok(!isUnder("/HADD Science/ab/x.pdf", "/HADD Science/a"))
  assert.ok(isUnder("/HADD Science/한글/x".normalize("NFD"), "/HADD Science/한글"))
})

test("다시 연 폴더 — 없어진 자식만 지운다(NFC/NFD 모양 차이는 같은 것)", () => {
  const before = ["/H/a.pdf", "/H/b.pdf", "/H/한글.pdf".normalize("NFD")]
  const now = ["/H/a.pdf", "/H/한글.pdf"]
  assert.deepEqual(vanishedChildren(before, now), ["/H/b.pdf"])
})

test("결과 한 줄 — 폴더 표시 · 크기 · 날짜, 경로는 NFC 로", () => {
  assert.equal(hitLine({ path: "/H/보고서.pdf".normalize("NFD"), isDir: false, size: BigInt(2 * 1024 * 1024), modifiedAt: new Date("2026-11-30T03:00:00Z") }), "- /H/보고서.pdf · 2.0MB · 2026-11-30")
  assert.equal(hitLine({ path: "/H/폴더", isDir: true, size: null, modifiedAt: null }), "- 📁 /H/폴더/")
})
