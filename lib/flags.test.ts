// lib/flags.ts 읽기 — 읽기 함수를 주입한다(Global Config 를 부르지 않는다). 쓰기는 e2e(admin-flags)가 가짜 REST 로 본다.
import { test, afterEach } from "node:test"
import assert from "node:assert/strict"
import { flag, flagEnv, flagsWritable, loadFlags, people, setFlag, setFlagsReader } from "./flags"
import { classifyConfig } from "./objects/classify/config"
import { collectAfterPost } from "./objects/collect"

const saved = { ...process.env }
afterEach(() => {
  setFlagsReader(null)
  for (const k of ["OMNIS_CLASSIFY", "OMNIS_COLLECT", "AI_SURVEY_ALLOW_USER_IDS", "GLOBAL_CONFIG", "EDGE_CONFIG", "VERCEL_FLAGS_TOKEN"]) {
    if (saved[k] === undefined) delete process.env[k]
    else process.env[k] = saved[k]
  }
})

test("스토어 값이 환경변수보다 먼저 — 쓰는 쪽 파서(classifyConfig)가 그 값을 읽는다", async () => {
  process.env.OMNIS_CLASSIFY = "on"
  setFlagsReader(async () => ({ flags: { OMNIS_CLASSIFY: "dry" } }))
  assert.equal(await flag("OMNIS_CLASSIFY"), "dry")
  assert.equal(classifyConfig(await flagEnv()).mode, "dry")
})

test("스토어 값이 null(저장값 없음)이면 환경변수 — 운영의 OMNIS_CLASSIFY=on 이 그대로", async () => {
  process.env.OMNIS_CLASSIFY = "on"
  setFlagsReader(async () => ({ flags: { OMNIS_CLASSIFY: null, OMNIS_COLLECT: null }, people: { "ai_survey.users": null } }))
  assert.equal(await flag("OMNIS_CLASSIFY"), "on")
  assert.equal(await flag("OMNIS_COLLECT"), "off")
})

test("거부: 스토어를 못 읽으면(오류 · 시간 초과) 환경변수 · 기본값 — 스위치 때문에 멈추지 않는다", async () => {
  process.env.OMNIS_CLASSIFY = "dry"
  setFlagsReader(async () => {
    throw new Error("store down")
  })
  assert.equal(await flag("OMNIS_CLASSIFY"), "dry")
  assert.equal((await loadFlags()).storeOk, false)
  setFlagsReader(() => new Promise(() => {}))
  const t0 = Date.now()
  assert.equal(await flag("OMNIS_COLLECT"), "off")
  assert.ok(Date.now() - t0 < 3_000)
})

test("30초 캐시 — 다시 읽지 않는다", async () => {
  let reads = 0
  setFlagsReader(async () => (reads++, { flags: { OMNIS_COLLECT: "on" } }))
  for (let i = 0; i < 5; i++) assert.equal(await flag("OMNIS_COLLECT"), "on")
  assert.equal(reads, 1)
})

test("사람 대상 — 스토어 id 목록, 전원 「*」 는 설문만", async () => {
  setFlagsReader(async () => ({ people: { "ai_survey.users": ["*"], "proactive.users": ["*", "u1"] } }))
  assert.equal((await people("ai_survey.users")).all, true)
  assert.deepEqual((await people("proactive.users")).ids, ["u1"])
  assert.equal((await people("proactive.users")).all, false)
})

test("거부: 토큰이 없으면 쓰기 불가 — 저장도 활동 기록도 하지 않는다", async () => {
  process.env.GLOBAL_CONFIG = "https://global-config.vercel.com/ecfg_x?token=t"
  delete process.env.VERCEL_FLAGS_TOKEN
  setFlagsReader(async () => ({}))
  assert.equal(flagsWritable(), false)
  assert.equal((await loadFlags()).writable, false)
  const r = await setFlag("OMNIS_COLLECT", "on", "nobody")
  assert.equal(r.ok, false)
  process.env.VERCEL_FLAGS_TOKEN = "x"
  delete process.env.GLOBAL_CONFIG
  assert.equal(flagsWritable(), false)
})

// 글마다 처리 — 운영은 OMNIS_COLLECT 를 Global Config 에만 dry 로 두고 환경변수에는 없다(12/4~12/15 한 번도 안 돈 일)
test("글마다 처리 — Global Config 의 dry 만 있어도 글 쓰기 뒤 처리가 돈다(환경변수 없음)", async () => {
  delete process.env.OMNIS_COLLECT
  setFlagsReader(async () => ({ flags: { OMNIS_COLLECT: "dry" } }))
  const ran: string[] = []
  await collectAfterPost("m1", async (id) => ran.push(id))
  assert.deepEqual(ran, ["m1"])
})

test("글마다 처리 — Global Config 가 off 면 환경변수가 dry 여도 돌지 않는다. 저장값이 없으면 환경변수", async () => {
  process.env.OMNIS_COLLECT = "dry"
  setFlagsReader(async () => ({ flags: { OMNIS_COLLECT: "off" } }))
  const ran: string[] = []
  await collectAfterPost("m1", async (id) => ran.push(id))
  assert.equal(ran.length, 0)
  setFlagsReader(async () => ({ flags: { OMNIS_COLLECT: null } }))
  await collectAfterPost("m2", async (id) => ran.push(id))
  assert.deepEqual(ran, ["m2"])
})

test("글마다 처리 — 둘 다 없으면 기본 off, 처리 오류는 던지지 않는다", async () => {
  delete process.env.OMNIS_COLLECT
  setFlagsReader(async () => ({}))
  const ran: string[] = []
  await collectAfterPost("m1", async (id) => ran.push(id))
  assert.equal(ran.length, 0)
  setFlagsReader(async () => ({ flags: { OMNIS_COLLECT: "on" } }))
  await collectAfterPost("m2", async () => {
    throw new Error("boom")
  })
})
