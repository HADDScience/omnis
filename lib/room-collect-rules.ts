// 방별 수집 설정 — 순수(prisma 없음). 시험: room-collect-rules.test.ts
// 수집 = 새벽 분류(lib/objects/classify) · 글마다 처리(lib/objects/collect)가 그 방 글을 읽는 것.
// ChatRoom.collect 가 null 이면 기본값 — 전사방 켬, 단톡방 · 1:1 끔(2026-12-08 전까지의 고정 원천과 같다).
// 옴니스 1:1(OMNIS_DM)은 방마다 두지 않고 스위치 OMNIS_CLASSIFY_SOURCES(본인 글만)를 따른다.
// DB 조건은 lib/objects/classify/source.ts sourceWhere 가 같은 규칙으로 쓴다(값 없는 전사방 · 켠 방).
/** 방에서 켜고 끌 수 있는 종류 */
export const COLLECT_KINDS = ["COMPANY", "GROUP", "DM"] as const
export type CollectKind = (typeof COLLECT_KINDS)[number]

export const isCollectKind = (kind: string): kind is CollectKind => (COLLECT_KINDS as readonly string[]).includes(kind)

/** 값이 없을 때 — 지금까지 읽던 방(전사방)만 켬 */
export const collectDefault = (kind: string): boolean => kind === "COMPANY"

/** 실제로 읽는가 */
export function effectiveCollect(room: { kind: string; collect: boolean | null }): boolean {
  if (!isCollectKind(room.kind)) return false
  return room.collect ?? collectDefault(room.kind)
}

/**
 * 누가 바꾸나 — 방 관리 권한과 같다. 전사방은 구성원 모두의 방이라 관리자만,
 * 단톡방 · 1:1 은 이름 바꾸기 · 초대처럼 지금 참여자 누구나(lib/chat-people.ts).
 */
export function canManageCollect(room: { kind: string }, who: { isMember: boolean; isAdmin: boolean }): boolean {
  if (room.kind === "COMPANY") return who.isAdmin
  if (room.kind === "GROUP" || room.kind === "DM") return who.isMember
  return false
}

export const collectLabel = (on: boolean) => (on ? "켬" : "끔")
