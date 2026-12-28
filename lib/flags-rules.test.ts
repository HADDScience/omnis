import { test } from "node:test"
import assert from "node:assert/strict"
import { FLAG_DEFS, PEOPLE_DEFS, effectiveEnv, flagDef, peopleDef, resolveFlag, resolvePeople } from "./flags-rules"
import { classifyConfig } from "./objects/classify/config"
import { collectMode } from "./objects/collect/config"
import { relateSwitch } from "./objects/collect/relate"
import { surveyAllowed } from "./ai-survey/access"

const def = (k: string) => flagDef(k)!

test("저장값도 환경변수도 없으면 지금 동작 그대로 — 넷은 off, 읽는 곳은 company, 카드 자동 반영은 auto", () => {
  const got = Object.fromEntries(FLAG_DEFS.map((d) => [d.key, resolveFlag(d, undefined, {}).value]))
  assert.deepEqual(got, { OMNIS_PROACTIVE: "off", OMNIS_TODAY: "off", AI_SURVEY_ENTRY: "off", OMNIS_CLASSIFY: "off", OMNIS_CLASSIFY_SOURCES: "company", OMNIS_COLLECT: "off", OMNIS_COLLECT_RELATE: "jev", OMNIS_COLLECT_WATCH: "off", OMNIS_ROUTE: "off", OMNIS_ROUTE_SPLIT: "off", OMNIS_ROUTE_STATE: "off", TASK_EMBED_FIRST: "off", TASK_REBUILD_ON_COLLECT: "keep", CARD_AUTO_APPLY: "auto" })
  for (const d of FLAG_DEFS) assert.equal(resolveFlag(d, undefined, {}).source, "default")
})

test("환경변수만 있으면 그 값 — 대소문자 · 공백은 지금 파서처럼 너그럽게", () => {
  const s = resolveFlag(def("OMNIS_CLASSIFY"), undefined, { OMNIS_CLASSIFY: " DRY " })
  assert.equal(s.value, "dry")
  assert.equal(s.source, "env")
  assert.equal(resolveFlag(def("OMNIS_CLASSIFY_SOURCES"), undefined, { OMNIS_CLASSIFY_SOURCES: "omnis, company" }).value, "company,omnis")
})

test("저장값이 있으면 환경변수보다 먼저 — 끄는 쪽도", () => {
  const s = resolveFlag(def("OMNIS_COLLECT"), "off", { OMNIS_COLLECT: "on" })
  assert.equal(s.value, "off")
  assert.equal(s.source, "setting")
  assert.equal(s.envValue, "on")
  assert.equal(s.envSource, "env")
  assert.equal(resolveFlag(def("OMNIS_PROACTIVE"), "on", {}).value, "on")
})

test("거부: 고를 수 없는 저장값 · 환경변수는 무시하고 다음으로 — 「1」 은 켜짐이 아니다(지금 파서와 같음)", () => {
  assert.equal(resolveFlag(def("OMNIS_PROACTIVE"), "yes", {}).value, "off")
  assert.equal(resolveFlag(def("OMNIS_PROACTIVE"), 1, { OMNIS_PROACTIVE: "on" }).value, "on")
  assert.equal(resolveFlag(def("OMNIS_PROACTIVE"), null, { OMNIS_PROACTIVE: "1" }).source, "default")
  assert.equal(resolveFlag(def("CARD_AUTO_APPLY"), "dry", { CARD_AUTO_APPLY: "maybe" }).value, "auto")
})

test("환경변수 값마다 고른 값이 지금 파서의 결과와 같다 — 옮겨도 동작이 바뀌지 않는다", () => {
  for (const raw of [undefined, "", "on", "ON", "dry", "off", "1", "true", " on ", "jev", "Gemini"]) {
    const env = { OMNIS_CLASSIFY: raw, OMNIS_COLLECT: raw }
    const eff = effectiveEnv(FLAG_DEFS.map((d) => resolveFlag(d, undefined, env)), [], env)
    assert.equal(classifyConfig(eff).mode, classifyConfig(env).mode, `classify ${raw}`)
    assert.equal(collectMode(eff.OMNIS_COLLECT), collectMode(raw), `collect ${raw}`)
    const rEnv = { OMNIS_COLLECT_RELATE: raw }
    const rEff = effectiveEnv(FLAG_DEFS.map((d) => resolveFlag(d, undefined, rEnv)), [], rEnv)
    assert.equal(relateSwitch(rEff.OMNIS_COLLECT_RELATE), relateSwitch(raw), `relate ${raw}`)
  }
  for (const raw of [undefined, "company", "omnis", "company,omnis", "x,omnis", "zzz", "mail", "company,mail", "mail,omnis,company", "MAIL , x"]) {
    const env = { OMNIS_CLASSIFY_SOURCES: raw }
    const eff = effectiveEnv(FLAG_DEFS.map((d) => resolveFlag(d, undefined, env)), [], env)
    assert.deepEqual(classifyConfig(eff).sources, classifyConfig(env).sources, `sources ${raw}`)
  }
})

test("사람 대상: 저장값 → 환경변수 → 아무도 없음", () => {
  const survey = peopleDef("ai_survey.users")!
  assert.deepEqual(resolvePeople(survey, undefined, {}), { key: "ai_survey.users", label: survey.label, ids: [], all: false, source: "default", envIds: [], envAll: false, allowAll: true })
  const fromEnv = resolvePeople(survey, undefined, { AI_SURVEY_ALLOW_USER_IDS: "u1, u2" })
  assert.deepEqual([fromEnv.ids, fromEnv.source], [["u1", "u2"], "env"])
  const stored = resolvePeople(survey, ["u3"], { AI_SURVEY_ALLOW_USER_IDS: "*" })
  assert.deepEqual([stored.ids, stored.all, stored.source, stored.envAll], [["u3"], false, "setting", true])
  assert.equal(resolvePeople(survey, ["*"], {}).all, true)
})

test("거부: 전원을 못 고르는 대상은 「*」 를 사람으로도 전원으로도 받지 않는다 · 배열이 아니면 저장값 없음", () => {
  const pro = peopleDef("proactive.users")!
  const s = resolvePeople(pro, ["*", "u1"], {})
  assert.deepEqual([s.all, s.ids], [false, ["u1"]])
  assert.equal(resolvePeople(pro, { ids: ["u1"] }, {}).source, "default")
})

test("설문 대상은 지금 파서(surveyAllowed)로 그대로 읽힌다 — 저장값이 환경변수를 덮는다", () => {
  const env = { AI_SURVEY_ALLOW_USER_IDS: "*" }
  const people = PEOPLE_DEFS.map((d) => resolvePeople(d, d.key === "ai_survey.users" ? ["u1"] : undefined, env))
  const eff = effectiveEnv([], people, env)
  assert.equal(surveyAllowed("u1", eff), true)
  assert.equal(surveyAllowed("u2", eff), false)
  const none = effectiveEnv([], PEOPLE_DEFS.map((d) => resolvePeople(d, undefined, {})), {})
  assert.equal(surveyAllowed("u1", none), false)
})

test("연결 문자열에서 스토어 id — 운영 모양 · edge-config: 모양 · 시험용 바깥 주소, 거부: 빈 값 · 이상한 글", async () => {
  const { storeIdFromConnection } = await import("./flags-rules")
  assert.equal(storeIdFromConnection("https://global-config.vercel.com/ecfg_abc?token=t"), "ecfg_abc")
  assert.equal(storeIdFromConnection("https://edge-config.vercel.com/ecfg_abc?token=t"), "ecfg_abc")
  assert.equal(storeIdFromConnection("edge-config:id=ecfg_q&token=t"), "ecfg_q")
  assert.equal(storeIdFromConnection("http://127.0.0.1:3099/ecfg_e2e?token=x"), "ecfg_e2e")
  assert.equal(storeIdFromConnection(undefined), null)
  assert.equal(storeIdFromConnection("not a url"), null)
})

test("항목 한 칸만 바꾼다 — 다른 칸은 그대로, 객체가 아니면 빈 객체에서", async () => {
  const { withEntry } = await import("./flags-rules")
  assert.deepEqual(withEntry({ OMNIS_CLASSIFY: null, OMNIS_COLLECT: "dry" }, "OMNIS_CLASSIFY", "on"), { OMNIS_CLASSIFY: "on", OMNIS_COLLECT: "dry" })
  assert.deepEqual(withEntry(null, "OMNIS_COLLECT", null), { OMNIS_COLLECT: null })
  assert.deepEqual(withEntry(["x"], "a", 1), { a: 1 })
})

test("스토어 값 null 은 「저장값 없음」 — 운영에서 OMNIS_CLASSIFY=on 이면 그대로 on", () => {
  assert.deepEqual(resolveFlag(def("OMNIS_CLASSIFY"), null, { OMNIS_CLASSIFY: "on" }), { ...resolveFlag(def("OMNIS_CLASSIFY"), undefined, { OMNIS_CLASSIFY: "on" }) })
  assert.equal(resolveFlag(def("OMNIS_CLASSIFY"), null, { OMNIS_CLASSIFY: "on" }).value, "on")
})
