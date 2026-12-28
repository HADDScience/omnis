// 재직 중인 구성원 — 담당자 · 지시자 · 멘션을 새로 고를 수 있는 사람.
//
// 기준은 둘 다다: 계정이 살아 있고(User.isActive) 인력 표에 퇴사로 적혀 있지 않다(StaffProfile.employment).
// 인력 표는 사람이 관리하는 재직 기록이고 계정은 로그인 여부라, 어느 한쪽만 고쳐도 후보에서 빠져야 한다.
// 인력 표에 없는 계정은 isActive 만 본다 — 프로필은 선택이다(데모 계정 · 새 구성원).
//
// 이미 담당인 퇴사자는 데이터도 화면 이름도 그대로 둔다. 막는 것은 「새로 고르기」 뿐이다.
// 브라우저에서도 불러온다 — prisma 를 import 하지 않는다.

/**
 * 권한을 판단할 때의 「재직 계정」 — 시험 계정(lib/test-accounts.ts)도 들어간다. 권한은 일반 구성원과 같아야 해서다.
 * 목록 · 후보 · 통계 · 알림에는 쓰지 않는다(그건 ACTIVE_MEMBER_WHERE).
 */
export const ACTIVE_ACCOUNT_WHERE = {
  isActive: true,
  NOT: { staffProfile: { is: { employment: "FORMER" } } },
} as const

/**
 * Prisma where 조각. 다른 조건과 펼쳐 쓴다(`OR` 을 쓰지 않아 호출자의 `OR` 과 부딪히지 않는다).
 * 사람에게 보이는 「구성원」 — 시험 계정은 뺀다(구성원 목록 · 멘션 · 담당자 고르기 · 통계 · 설문 · 알림 받는 사람)
 */
export const ACTIVE_MEMBER_WHERE = {
  ...ACTIVE_ACCOUNT_WHERE,
  isTestAccount: false,
} as const

/**
 * 전사방 사람 — 인턴은 빠진다(2026-12-28). 전사방은 참여자 행 없이 「재직 전원」 으로 셈하는 곳이 여럿이라
 * (푸시 받는 사람 · 서랍 사람 목록 · 전사방에서 부른 옴니스 세션 공유) 그 자리마다 이 조각을 더한다.
 * 인턴은 전사방을 읽지 못한다(lib/chat-rooms.ts roomAccess) — 받는 사람 · 목록도 그와 맞춘다
 */
export const COMPANY_ROOM_PEOPLE_WHERE = { role: { not: "INTERN" } } as const

/** 메모리 판정 — ACTIVE_ACCOUNT_WHERE 와 같은 기준(시험 계정 포함, 권한용) */
export function isActiveAccount(user: { isActive: boolean; staffProfile?: { employment: string } | null }): boolean {
  return user.isActive && user.staffProfile?.employment !== "FORMER"
}

/** 메모리 판정 — ACTIVE_MEMBER_WHERE 와 같은 기준. isTestAccount 를 고르지 않은 행은 시험 계정이 아닌 것으로 본다 */
export function isActiveMember(user: { isActive: boolean; isTestAccount?: boolean; staffProfile?: { employment: string } | null }): boolean {
  return isActiveAccount(user) && user.isTestAccount !== true
}

/**
 * 재직 여부를 따로 확인해야 하는 id — 이번에 새로 들어온 사람만.
 * 이미 담당인 퇴사자를 남겨 둔 채 다른 사람을 더해도 저장이 막히지 않게 한다.
 */
export function newlyChosen(next: string[], previous: string[]): string[] {
  const kept = new Set(previous)
  return [...new Set(next)].filter((id) => !kept.has(id))
}

export interface PersonOption {
  id: string
  name: string
  /** 재직자가 아닌데 이 업무에 이미 걸려 있어 목록에 남긴 사람 */
  former?: boolean
}

/**
 * 업무 편집 화면의 후보 — 재직자 + 이 업무에 이미 걸린 사람.
 * 이미 걸린 퇴사자를 빼면 칩이 사라져 다른 칸만 고쳐도 담당에서 조용히 빠진다.
 * 뒤에 표시를 달아 붙인다: 고칠 수는 있어도 새로 고르는 후보가 아니다.
 */
export function personOptions(active: { id: string; name: string }[], current: { id: string; name: string }[]): PersonOption[] {
  const activeIds = new Set(active.map((u) => u.id))
  const seen = new Set<string>()
  const former: PersonOption[] = []
  for (const u of current) {
    if (activeIds.has(u.id) || seen.has(u.id)) continue
    seen.add(u.id)
    former.push({ id: u.id, name: u.name, former: true })
  }
  return [...active, ...former]
}
