/** 지원자 AI 요약 — 개인정보 가리기 · 모델 출력 검사. 실행: pnpm test:unit */
import { test } from "node:test"
import assert from "node:assert/strict"
import { hasPersonalInfo, parseSummary, prepareDocs, redact, summaryPrompt, trackLabel } from "./summary"
import { parseJobTracks, FALLBACK_TRACKS } from "./job-tracks"

const TRACKS = [
  { value: "ai-bio", label: "AI 기반 바이오 연구" },
  { value: "dev", label: "사내 업무 시스템(옴니스)과 홈페이지 개발" },
]

const out = (o: Record<string, unknown>) => JSON.stringify({ summary: "세포배양·MTT 실험을 직접 해 봤고 지금 발현 데이터 분석 교육을 듣고 있음", keywords: ["세포배양", "MTT"], track: "ai-bio", trackReason: "3D 배양 데이터 분석에 참여하고 싶다고 썼음", questions: ["2D 실험을 3D 로 옮기면 무엇이 달라질까요?"], ...o })

test("가리기 — 연락처 · 이메일 · 주민번호 모양은 모델에 보내기 전에 지운다", () => {
  const s = redact("연락처 010-1234-5678 / +82 10 9876 5432 / fake.person@example.invalid / 900101-1234567 / 031-123-4567")
  assert.ok(!/\d{4}-\d{4}/.test(s), s)
  assert.ok(!s.includes("@"))
  assert.ok(s.includes("[연락처]") && s.includes("[이메일]") && s.includes("[주민번호]"))
  // 숫자가 든 평범한 글은 그대로
  const plain = "AUC 0.93, 이미지 쌍 5만여 개, 2026.11.19 발표, 학번 20230001"
  assert.equal(redact(plain), plain)
})

test("문서 — 못 읽은 것 · 빈 것은 출처에만 남고, 긴 글은 앞부분만 보낸다", () => {
  const r = prepareDocs([
    { label: "지원 동기", text: "바이오 연구를 해 보고 싶습니다." },
    { label: "이력서", text: "가".repeat(50) },
    { label: "포트폴리오", text: "   " },
    { label: "기타", text: null, note: "파일을 읽지 못함" },
  ], 20)
  assert.equal(r.blocks.length, 2)
  assert.ok(r.blocks[1].includes("앞부분만"))
  assert.deepEqual(r.sources.map((x) => [x.label, x.status, x.truncated]), [
    ["지원 동기", "read", false], ["이력서", "read", true], ["포트폴리오", "empty", false], ["기타", "missing", false],
  ])
})

test("프롬프트 — 공고 프로젝트 목록과 근거 · 개인정보 규칙이 들어간다", () => {
  const p = summaryPrompt({ jobTitle: "[시험] 인턴", tracks: TRACKS, interests: ["dev"], blocks: ["<<지원 동기>>\n시험\n<</지원 동기>>"] })
  assert.ok(p.includes("- ai-bio: AI 기반 바이오 연구") && p.includes("- dev:"))
  assert.ok(p.includes("서류에 적힌 것만"))
  assert.ok(p.includes("연락처"))
  assert.ok(p.includes("관심 분야 value: dev"))
})

test("출력 읽기 — 바른 JSON 은 요약으로, 코드 블록 표시도 벗긴다", () => {
  const r = parseSummary("```json\n" + out({}) + "\n```", TRACKS)
  assert.ok(r)
  assert.equal(r!.track, "ai-bio")
  assert.deepEqual(r!.keywords, ["세포배양", "MTT"])
  assert.equal(r!.questions.length, 1)
})

test("출력 읽기 — 공고에 없는 프로젝트를 고르면 추천을 비운다(이유도 같이)", () => {
  const r = parseSummary(out({ track: "grants" }), TRACKS)
  assert.equal(r!.track, null)
  assert.equal(r!.trackReason, "")
})

test("출력 읽기 — 연락처 · 이메일이 섞이면 저장하지 않는다, JSON 이 아니거나 요약이 비면 null", () => {
  assert.equal(parseSummary(out({ summary: "연락처는 010-1111-2222 임" }), TRACKS), null)
  assert.equal(parseSummary(out({ questions: ["fake@example.invalid 로 연락해도 되나요?"] }), TRACKS), null)
  assert.equal(parseSummary("요약을 만들 수 없습니다", TRACKS), null)
  assert.equal(parseSummary(out({ summary: "  " }), TRACKS), null)
  assert.ok(hasPersonalInfo("010 1234 5678"))
  assert.ok(!hasPersonalInfo("[연락처] 는 가렸음"))
})

test("출력 읽기 — 키워드는 겹친 것을 빼고 6개까지, 질문은 3개까지", () => {
  const r = parseSummary(out({ keywords: ["a", "a", "b", "c", "d", "e", "f", "g"], questions: ["1?", "2?", "3?", "4?"] }), TRACKS)
  assert.deepEqual(r!.keywords, ["a", "b", "c", "d", "e", "f"])
  assert.equal(r!.questions.length, 3)
})

test("공고 프로젝트 — 그 공고의 tracks 만 읽고, 라벨은 목록에서 찾는다", () => {
  const src = `jobs: [
    { slug: "intern-a", title: "A", tracks: [ { value: "ai-bio", label: "AI 기반 바이오 연구" }, { value: "dev", label: "개발 \\"옴니스\\"" } ] },
    { slug: "intern-b", title: "B", tracks: [ { value: "grants", label: "지원 서류" } ] },
  ]`
  assert.deepEqual(parseJobTracks(src, "intern-a"), [{ value: "ai-bio", label: "AI 기반 바이오 연구" }, { value: "dev", label: '개발 "옴니스"' }])
  assert.deepEqual(parseJobTracks(src, "intern-b"), [{ value: "grants", label: "지원 서류" }])
  assert.deepEqual(parseJobTracks(src, "none"), [])
  assert.equal(trackLabel("dev", TRACKS), TRACKS[1].label)
  assert.equal(trackLabel(null, TRACKS), null)
  assert.ok(FALLBACK_TRACKS.some((t) => t.value === "ai-bio"))
})
