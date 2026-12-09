// 옴니스 코어 권한 — 「이 사람이 이 대상을 볼 수 있나」 를 한 곳에서 정한다(canSee).
// 일반 읽기 도구(describe_type · list_objects · get_object)와 그 이웃 · 이력 · 근거가 모두 여기를 지난다.
// 계획: mydocs/plans/2026-11-27-ontology-phase1.md §2-4. 시험: lib/objects/access.test.ts · lib/objects/read.test.ts
//
// 공개 범위 = 「모두 만족해야 볼 수 있는 조건」 토큰 배열. 빈 배열은 재직 구성원 누구나 · 외부 자료에도 쓴다.
// 보는 사람의 토큰은 요청마다 한 번 계산한다(재직 여부 · 역할 · IP 구성원 · 채용 담당 · 참여 방).
// 1단계는 애플리케이션에서 집행한다(DB RLS 를 쓰지 않는다).
//
// 이 파일은 prisma 를 들이지 않는다 — 보는 사람의 DB 조회는 lib/objects/viewer.ts.
import type { TypeDef } from "./define"
import { canSeeTokens, mergeVisibility } from "./records"
import { visibilityOf } from "./change"

export interface Viewer {
  /** 누구인가(기록 · 시험용). 외부 자료 생성 경로는 null */
  userId: string | null
  /** false 면 아무것도 보지 않는다 — 퇴사 · 비활성 계정 */
  active: boolean
  tokens: ReadonlySet<string>
}

/** 보는 사람의 토큰 재료 — viewer.ts 가 DB 에서 채운다 */
export interface ViewerFacts {
  userId: string
  /** 재직 구성원(User.isActive 이고 인력 표에 퇴사가 아니다) */
  active: boolean
  admin: boolean
  /** 지식재산권 구성원(getIpAccess 가 null 이 아니다) */
  ip: boolean
  /** 채용 담당(isHrReviewer) */
  hr: boolean
  /** 지금 참여자인 방(전사방 제외 — 전사방은 토큰을 붙이지 않는다) */
  roomIds: readonly string[]
}

/** 토큰 계산 — 재직 구성원은 internal 을 가진다. 퇴사자는 토큰이 없고 active 도 false 다 */
export function viewerFrom(f: ViewerFacts): Viewer {
  if (!f.active) return { userId: f.userId, active: false, tokens: new Set() }
  const t = new Set<string>(["internal"])
  if (f.admin) t.add("group:admin")
  if (f.ip) t.add("group:ip")
  if (f.hr) t.add("group:hr")
  for (const id of f.roomIds) t.add(`room:${id}`)
  return { userId: f.userId, active: true, tokens: t }
}

/**
 * 외부 자료 생성 경로(기업현황카드 · IR · 홈페이지)가 쓰는 보는 사람 — 토큰이 없다.
 * 빈 배열(외부 공개 가능)인 대상만 본다. internal(대외비)은 보지 않는다.
 */
export const EXTERNAL_VIEWER: Viewer = Object.freeze({ userId: null, active: true, tokens: new Set<string>() })

/**
 * 여러 사람이 함께 보는 자리(질문 경로의 답 — OmnisQuery 로 남고 여러 사람 앞에 붙는다)의 보는 사람 —
 * 그 자리를 볼 수 있는 사람 모두의 교집합(작업지시자 결정 2026-12-02). 모두가 가진 토큰만 남는다.
 * 재직 구성원이 한 명도 없으면 아무것도 못 본다.
 */
export function intersectViewers(viewers: readonly Viewer[]): Viewer {
  const live = viewers.filter((v) => v.active)
  if (!live.length) return { userId: null, active: false, tokens: new Set() }
  const tokens = new Set([...live[0].tokens].filter((t) => live.every((v) => v.tokens.has(t))))
  return { userId: null, active: true, tokens }
}

/** 볼 수 있나 — 재직 구성원(또는 외부 경로)이고, 대상 토큰 ⊆ 보는 사람 토큰 */
export function canSee(viewer: Viewer, tokens: readonly string[]): boolean {
  return viewer.active && canSeeTokens(tokens, viewer.tokens)
}

/** 유형 자체의 공개 범위 — fixed 유형만 토큰이 있다(예: 지식재산권 유형 [group:ip]). 못 보면 describe_type 에도 없다 */
export const typeTokens = (def: TypeDef): string[] => (def.visibilityPolicy === "fixed" ? mergeVisibility(def.visibilityFixed ?? []) : [])

export const canSeeType = (viewer: Viewer, def: TypeDef) => canSee(viewer, typeTokens(def))

/** 한 행의 공개 범위 — 유형 범위 + 행 범위(column 유형의 visibility 칸) */
export const rowTokens = (def: TypeDef, row: Record<string, unknown>): string[] => mergeVisibility(typeTokens(def), visibilityOf(def, row))

export const canSeeRow = (viewer: Viewer, def: TypeDef, row: Record<string, unknown>) => canSee(viewer, rowTokens(def, row))

/**
 * 값 이력 · 근거는 늘 internal 이상으로 본다 — 지난 값 · 원문 조각은 그 행이 대외비였던 때의 것일 수 있어
 * 외부 자료 경로에 내보내지 않는다. 근거는 원천의 범위(room:* 등)를 더한다.
 */
export const historyTokens = (def: TypeDef, row: Record<string, unknown>, extra: readonly string[] = []) =>
  mergeVisibility(rowTokens(def, row), ["internal"], extra)

/** 공개 범위 선택지 키 → 토큰(public 은 빈 배열) */
const optionTokens = (key: string) => (key === "public" ? [] : [key])

/**
 * column 유형에서 이 사람이 볼 수 있는 visibility 칼럼 값(기존 값). 목록 조회를 DB 에서 미리 거르는 데 쓴다.
 * null 이면 거르지 않는다(column 유형이 아니다). 빈 배열이면 아무것도 못 본다.
 * 미리 거른 뒤에도 행마다 canSeeRow 를 다시 지난다 — 이 함수가 틀려도 새지 않게.
 */
export function visibleColumnValues(
  def: TypeDef,
  viewer: Viewer,
  options: readonly { key: string; legacyValue?: string }[]
): { column: string; values: string[] } | null {
  if (def.visibilityPolicy !== "column") return null
  const f = def.fields.find((x) => x.frame === "visibility")
  // 토큰 글자 칸(meeting)은 선택지가 없다 — DB 에서 미리 거르지 않고 행마다 canSeeRow 로만 거른다
  if (!f?.column || f.dataType !== "option") return null
  const values = options.filter((o) => o.legacyValue !== undefined && canSee(viewer, optionTokens(o.key))).map((o) => o.legacyValue!)
  return { column: f.column, values }
}
