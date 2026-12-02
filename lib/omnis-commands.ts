// 옴니스 방 입력창의 / 명령 — 옴니스에 이미 있는 기능만 잇는다(새 기능을 만들지 않는다). 순수 모듈. 시험: lib/omnis-commands.test.ts
//   /model    모델 · 컨텍스트 · 사용량 정보 시트(GET /api/agent/status)
//   /mode     같은 시트의 권한 모드(PATCH /api/agent/permission-mode — 마이 › 일반과 같은 값)
//   /usage    같은 시트의 오늘 · 이달 AI 사용량과 예산(lib/ai-budget, ai_budget 과 같은 계산)
//   /feedback 의견 · 제안 보내기(설정의 「문의·의견 보내기」 — POST /api/feedback, 기능 요청함)
//   /bug      불편 · 오류 신고(같은 창, 종류만 오류)
//   /new      새 대화(/chat/new)
//   /delete   대화 삭제(대화 목록의 삭제와 같다 — 확인 창 뒤 chatPrefs.hide)
// 설명은 기능 이름이다(사용법 안내가 아니다).

export const OMNIS_COMMANDS = [
  { key: "model", label: "모델 · 컨텍스트 · 사용량" },
  { key: "mode", label: "권한 모드" },
  { key: "usage", label: "이달 AI 사용량 · 예산" },
  { key: "feedback", label: "의견 · 제안 보내기" },
  { key: "bug", label: "불편 · 오류 신고" },
  { key: "new", label: "새 대화" },
  { key: "delete", label: "대화 삭제" },
] as const

export type OmnisCommandKey = (typeof OMNIS_COMMANDS)[number]["key"]
export type OmnisCommand = (typeof OMNIS_COMMANDS)[number]

/**
 * 입력칸 글 → 보일 명령. 글이 「/」 로 시작하고 빈칸 · 줄바꿈이 없을 때만 연다(「/」 뒤에 쓴 말로 거른다).
 * 키 앞부분이나 이름에 든 말이 맞으면 보인다. available 에 없는 명령(예: 새 대화의 /delete)은 빼고 순서는 그대로.
 * 열 상태가 아니면 null — 맞는 것이 없으면 빈 배열(목록을 닫는다)
 */
export function matchCommands(value: string, available: ReadonlySet<OmnisCommandKey> = new Set(OMNIS_COMMANDS.map((c) => c.key))): OmnisCommand[] | null {
  if (!value.startsWith("/") || /\s/.test(value)) return null
  const q = value.slice(1).toLowerCase()
  return OMNIS_COMMANDS.filter((c) => available.has(c.key) && (c.key.startsWith(q) || c.label.toLowerCase().includes(q)))
}

/** 화살표 위 · 아래 — 끝에서 처음으로 돈다 */
export const moveActive = (active: number, delta: 1 | -1, n: number) => (n === 0 ? 0 : (active + delta + n) % n)
