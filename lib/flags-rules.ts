// 기능 스위치 — 정의와 값 고르기(순수). 읽기 · 쓰기는 lib/flags.ts.
// 값 순서: Vercel Global Config(회사 팀 스토어 omnis-switch, 재배포 없음) → 지금 환경변수 → 기본값(지금 동작 그대로 — 대부분 off).
// 스토어 항목: flags = { 키: 값 | null } · flag_people = { 대상 키: id 배열 | null }. null 은 「저장값 없음」 이다.
// 계획: mydocs/plans/2026-12-04-remote-flags.md

/** 값 하나를 고르는 스위치. key 는 예전 환경변수 이름 그대로 — 쓰는 쪽 파서(classifyConfig · collectMode …)가 그대로 읽는다 */
export interface FlagDef {
  key: string
  label: string
  values: readonly string[]
  /** 저장값 · 환경변수가 없을 때 — 지금 동작과 같아야 한다 */
  fallback: string
  /** 값마다 짧은 이름(화면 · 도구) */
  valueLabels: Record<string, string>
  /** 환경변수 글을 고를 수 있는 값으로 바꾼다. 못 바꾸면 null(→ 기본값) */
  normalize?: (raw: string) => string | null
}

/** 사람 단위 대상 — 사람 id 목록. allowAll 이면 "*"(전원)도 된다 */
export interface PeopleDef {
  key: string
  label: string
  /** 저장값이 없을 때 읽는 환경변수(쉼표 · 공백으로 나눈 id). 없으면 아무도 없음 */
  env: string | null
  allowAll: boolean
}

const MODE3 = { off: "끔", dry: "기록만", on: "켬" }

export const FLAG_DEFS: readonly FlagDef[] = [
  { key: "OMNIS_PROACTIVE", label: "옴니스가 먼저 묻기", values: ["off", "on"], fallback: "off", valueLabels: { off: "끔", on: "켬" } },
  // 「오늘 할 일」 시트 — 아침 두 덱(오늘 할 일 · 대화 확인)과 푸시(2026-12-16). 받는 사람은 today.users
  { key: "OMNIS_TODAY", label: "오늘 할 일 시트", values: ["off", "on"], fallback: "off", valueLabels: { off: "끔", on: "켬" } },
  // AI 활용 설문의 화면 입구(마이 카드 · 맨 위 안내 띠 · 사용 안내 장면 · 관리자 › 운영 칸). 끄면 입구만 숨고 주소 · API · 응답 · 도구는 그대로다(2026-12-28)
  { key: "AI_SURVEY_ENTRY", label: "AI 활용 설문 — 화면 입구", values: ["off", "on"], fallback: "off", valueLabels: { off: "숨김", on: "보임" } },
  { key: "OMNIS_CLASSIFY", label: "새벽 분류", values: ["off", "dry", "on"], fallback: "off", valueLabels: MODE3 },
  {
    key: "OMNIS_CLASSIFY_SOURCES",
    label: "분류가 읽는 곳",
    values: ["company", "company,omnis", "company,mail", "company,omnis,mail"],
    fallback: "company",
    valueLabels: {
      company: "전사방",
      "company,omnis": "전사방 + 옴니스 1:1 본인 글",
      "company,mail": "전사방 + 메일(글마다 처리 · 대상자만)",
      "company,omnis,mail": "전사방 + 옴니스 1:1 본인 글 + 메일(글마다 처리 · 대상자만)",
    },
    // classifySources 와 같은 규칙 — 모르는 이름은 버리고 company 는 늘 넣는다. 순서는 company · omnis · mail
    normalize: (raw) => {
      const want = new Set(raw.split(",").map((s) => s.trim().toLowerCase()))
      return ["company", ...["omnis", "mail"].filter((s) => want.has(s))].join(",")
    },
  },
  { key: "OMNIS_COLLECT", label: "글마다 처리", values: ["off", "dry", "on"], fallback: "off", valueLabels: MODE3 },
  // relateSwitch 와 같은 규칙 — off · gemini 말고는 jev(기본, 2026-12-14). jev 는 실패한 건만 Gemini 로 되돌아간다
  {
    key: "OMNIS_COLLECT_RELATE",
    label: "글마다 처리 — 관계 가리기",
    values: ["jev", "gemini", "off"],
    fallback: "jev",
    valueLabels: { jev: "Jev 로 가림", gemini: "Gemini 로 가림", off: "규칙만" },
    normalize: (raw) => {
      const s = raw.trim().toLowerCase()
      return s === "off" || s === "gemini" ? s : "jev"
    },
  },
  // 글마다 처리 감시 — 하루 동안 원천(채팅 · 메일)별 실행 기록이 0건이면 collect.watch.users 에게 옴니스 알림 한 번(새벽 크론)
  { key: "OMNIS_COLLECT_WATCH", label: "글마다 처리 — 0건 감시", values: ["off", "on"], fallback: "off", valueLabels: { off: "끔", on: "켬" } },
  // 「#업무 글 → 카드 재구성」 임시 경로(lib/chat-post runTaskRebuild). 글마다 처리가 on 일 때만 끌 수 있다 — dry · off 면 값과 상관없이 돈다.
  // 기본 keep(지금 동작 그대로). 수집이 업무 연결 · 제안을 맡게 되면 off
  { key: "TASK_REBUILD_ON_COLLECT", label: "수집 on 때 #업무 카드 재구성", values: ["keep", "off"], fallback: "keep", valueLabels: { keep: "그대로 돈다", off: "끈다" } },
  // 메시지 분류 새 흐름(조각 나누기 → Jev 업무 · 지식 · 잡담 → 업무 고르기 · 지식 제안). lib/objects/classify/route.ts — 2026-12-15 설계서 §2
  { key: "OMNIS_ROUTE", label: "글 분류 새 흐름", values: ["off", "dry", "on"], fallback: "off", valueLabels: MODE3 },
  // 조각 나누기(Gemini)만 따로 끈다 — 끄면 글 전체를 한 조각으로. 읽기 실패 때 Gemini 를 안 부르는 쪽
  { key: "OMNIS_ROUTE_SPLIT", label: "글 분류 — 조각 나누기", values: ["off", "on"], fallback: "off", valueLabels: { off: "글 전체 한 조각", on: "Gemini 로 나눔" } },
  // 업무 후보에 「마지막 대화 상태」 한 줄 · 이 글쓴이에게 열린 질문이 있는 업무 강제 포함 — 라벨 비교(2026-12-15) 뒤에 켠다
  {
    key: "OMNIS_ROUTE_STATE",
    label: "글 분류 — 업무 상태 한 줄",
    values: ["off", "line", "open", "both"],
    fallback: "off",
    valueLabels: { off: "업무 이름 · 최근 글만", line: "상태 한 줄 더함", open: "열린 질문 업무 후보에 넣음", both: "둘 다" },
  },
  // 업무 색인(EmbeddingChunk TASK) 문서에 그 업무 첫 글(전사방 글만) 앞부분을 넣는다 — 저녁 사례 9-3(12/17). 켠 뒤 색인을 다시 만들어야 고르게 된다
  { key: "TASK_EMBED_FIRST", label: "업무 색인 — 첫 글 본문", values: ["off", "on"], fallback: "off", valueLabels: { off: "이름 · 상태 · 배경만", on: "첫 글 본문 더함" } },
  // 없으면 auto(채택률로 정한다) — 지금 동작. off · on 만 강제
  { key: "CARD_AUTO_APPLY", label: "카드 제안 자동 반영", values: ["auto", "on", "off"], fallback: "auto", valueLabels: { auto: "채택률로", on: "늘 자동", off: "늘 확인" } },
]

export const PEOPLE_DEFS: readonly PeopleDef[] = [
  { key: "proactive.users", label: "옴니스가 먼저 묻는 사람", env: null, allowAll: false },
  // 오늘 할 일 시트를 받는 사람 — 처음엔 정우창만. 다른 분은 정우창 님이 먼저 말씀드리고 따로 승인(2026-12-16). 전원 불가
  { key: "today.users", label: "오늘 할 일 시트를 받는 사람", env: null, allowAll: false },
  { key: "ai_survey.users", label: "AI 활용 설문 대상", env: "AI_SURVEY_ALLOW_USER_IDS", allowAll: true },
  // 메일 탭(웍스 메일) — 처음엔 정우창만(운영 env 에 그 id). 전원 공개는 "*"
  { key: "mail.users", label: "메일 탭을 쓰는 사람", env: "MAIL_ALLOW_USER_IDS", allowAll: true },
  // 글마다 처리의 메일 원천(OMNIS_CLASSIFY_SOURCES 에 mail) — 메일 주인 한 사람씩. 기본 없음, 처음엔 정우창(2026-12-15). 전원 불가
  { key: "collect.mail.users", label: "글마다 처리 — 메일을 읽을 사람", env: null, allowAll: false },
  // 글마다 처리 0건 감시(OMNIS_COLLECT_WATCH)의 알림을 받는 사람. 기본 없음, 처음엔 정우창(2026-12-15)
  { key: "collect.watch.users", label: "글마다 처리 — 0건 알림 받는 사람", env: null, allowAll: false },
  // 글 분류 새 흐름 on 을 사람(글쓴이)별로 넓힌다 — 대상 밖 글은 on 이어도 dry 처럼 기록만. 기본 없음
  { key: "route.users", label: "글 분류 새 흐름 — 반영할 글쓴이", env: null, allowAll: true },
]

/** Global Config 항목 이름(키 규칙 ^[\w-]+$) */
export const STORE_FLAGS = "flags"
export const STORE_PEOPLE = "flag_people"

/** 연결 문자열에서 스토어 id — https://global-config.vercel.com/ecfg_…?token= · edge-config:id=…&token= · 바깥 주소(시험) */
export function storeIdFromConnection(conn: string | undefined): string | null {
  if (!conn) return null
  if (conn.startsWith("edge-config:")) return new URLSearchParams(conn.slice(12)).get("id")
  try {
    const u = new URL(conn)
    return u.searchParams.get("id") ?? u.pathname.split("/").find((p) => p.startsWith("ecfg_")) ?? null
  } catch {
    return null
  }
}

/** 스토어 항목을 한 칸만 바꾼 새 값 — 다른 칸은 그대로. 객체가 아니면 빈 객체에서 시작 */
export function withEntry(item: unknown, key: string, value: unknown): Record<string, unknown> {
  const base = item && typeof item === "object" && !Array.isArray(item) ? { ...(item as Record<string, unknown>) } : {}
  base[key] = value
  return base
}
export const flagDef = (key: string) => FLAG_DEFS.find((d) => d.key === key) ?? null
export const peopleDef = (key: string) => PEOPLE_DEFS.find((d) => d.key === key) ?? null

export type FlagSource = "setting" | "env" | "default"

export interface FlagState {
  key: string
  label: string
  value: string
  source: FlagSource
  /** 저장값을 지우면 돌아갈 값(환경변수 또는 기본값) */
  envValue: string
  envSource: Exclude<FlagSource, "setting">
  values: readonly string[]
  valueLabels: Record<string, string>
}

export interface PeopleState {
  key: string
  label: string
  /** 사람 id. all 이면 비어 있을 수 있다 */
  ids: string[]
  all: boolean
  source: FlagSource
  envIds: string[]
  envAll: boolean
  allowAll: boolean
}

function fromEnv(def: FlagDef, raw: string | undefined): string | null {
  const s = (raw ?? "").trim()
  if (!s) return null
  const v = def.normalize ? def.normalize(s) : s.toLowerCase()
  return v !== null && def.values.includes(v) ? v : null
}

/** 저장값이 고를 수 있는 값이면 그것, 아니면 환경변수, 그것도 아니면 기본값 */
export function resolveFlag(def: FlagDef, stored: unknown, env: Record<string, string | undefined>): FlagState {
  const e = fromEnv(def, env[def.key])
  const envValue = e ?? def.fallback
  const envSource = e === null ? "default" : "env"
  const base = { key: def.key, label: def.label, envValue, envSource, values: def.values, valueLabels: def.valueLabels } as const
  if (typeof stored === "string" && def.values.includes(stored)) return { ...base, value: stored, source: "setting" }
  return { ...base, value: envValue, source: envSource }
}

/** "a, b *" → { all, ids } */
export function parseIdList(raw: string | undefined): { all: boolean; ids: string[] } {
  const parts = (raw ?? "").split(/[\s,]+/).filter(Boolean)
  return { all: parts.includes("*"), ids: [...new Set(parts.filter((p) => p !== "*"))] }
}

/** 저장값은 문자열 배열(전원은 "*"). 배열이 아니면 저장값 없음 → 환경변수 → 아무도 없음 */
export function resolvePeople(def: PeopleDef, stored: unknown, env: Record<string, string | undefined>): PeopleState {
  const e = def.env ? parseIdList(env[def.env]) : { all: false, ids: [] }
  const envAll = def.allowAll && e.all
  const hasEnv = envAll || e.ids.length > 0
  const base = { key: def.key, label: def.label, envIds: e.ids, envAll, allowAll: def.allowAll }
  if (Array.isArray(stored)) {
    const list = stored.filter((v): v is string => typeof v === "string" && v.length > 0)
    return { ...base, ids: [...new Set(list.filter((v) => v !== "*"))], all: def.allowAll && list.includes("*"), source: "setting" }
  }
  return { ...base, ids: e.ids, all: envAll, source: hasEnv ? "env" : "default" }
}

/** 쓰는 쪽 파서가 읽는 env 모양 — 스위치는 고른 값, 사람 대상은 환경변수 이름에 id 목록(전원은 "*") */
export function effectiveEnv(flags: FlagState[], people: PeopleState[], env: Record<string, string | undefined>): Record<string, string | undefined> {
  const out: Record<string, string | undefined> = { ...env }
  for (const f of flags) out[f.key] = f.value
  for (const p of people) {
    const def = peopleDef(p.key)
    if (def?.env) out[def.env] = p.all ? "*" : p.ids.join(",")
  }
  return out
}

export const flagValueLabel = (s: Pick<FlagState, "valueLabels">, v: string) => `${s.valueLabels[v] ?? v}(${v})`
export const SOURCE_LABEL: Record<FlagSource, string> = { setting: "Global Config", env: "환경변수", default: "기본값" }
