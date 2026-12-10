// 확인 카드를 글로 정하기 · 쓰겠다고만 하고 쓰지 않은 답 잡기 — 순수 함수(prisma 없음). 시험: lib/agent/chat-approval.test.ts
//
// 2026-11-10 김아리 박사 1:1: 「출원번호에 맞춰서 출원일 입력해놔」 → correct_ip 제안 카드 9건 → 카드를 누르지 않고 다음 글을 보냄 →
// 새 글이 앞 제안을 버렸고(EXPIRED), 이어진 답은 「직접 검수하면서 적겠습니다」 라고 하면서 쓰기 도구를 한 번도 부르지 않았다.
//
//  1. 확인을 기다리는 중에 「네, 진행해 줘」「그거 해」 처럼 짧게 확정하는 글은 [확인] 을 누른 것과 같이, 「아니」「취소」「하지 마」 는
//     [취소] 와 같이 본다. 실제 결정은 버튼과 같은 길(decideAgentStep — 요청자 · planHash · PENDING 조건부 갱신 · 비밀 차단)을 탄다.
//     규칙은 글 전체가 정해 둔 꼴과 맞을 때만이다. 조금이라도 다른 말이 섞이면(「응 근데 3번은 빼고」) null — 잘못 승인하는 쪽이 더 위험하다.
//  2. 답이 「적겠습니다 · 넣겠습니다 · 반영하겠습니다」 처럼 쓰겠다고 하는데 그 실행에서 쓰기 도구를 하나도 부르지 않았으면 잡는다.

export type ChatDecision = "approve" | "reject"

/** 맨 앞에 올 수 있는 대답 — 혼자서는 승인이 아니다(「네」 는 「카드 볼게요」 일 수도 있다). 뒤에 동작이 와야 한다 */
const YES = ["네", "넵", "넹", "예", "응", "웅", "어", "ㅇㅇ", "ㅇㅋ", "오케이", "ok", "okay", "좋아", "좋아요", "좋습니다", "그래", "그래요", "맞아", "맞아요", "알겠어", "알겠어요", "알겠습니다"]
/** 동작 앞에 붙는 말 */
const WHAT = ["그거", "그걸", "그것", "이거", "이걸", "그렇게", "그대로", "전부", "모두", "다"]
/** 승인 동작 — 이것이 하나는 있어야 승인이다 */
const GO = [
  "진행", "진행해", "진행해줘", "진행해요", "진행해주세요", "진행하세요", "진행합시다", "진행하자", "진행시켜", "진행시켜줘", "진행시켜주세요",
  "해", "해줘", "해요", "해주세요", "하세요", "하자",
  "실행", "실행해", "실행해줘", "실행해주세요",
  "승인", "승인해", "승인할게", "승인할게요", "승인합니다",
  "반영해", "반영해줘", "반영해주세요",
  "ㄱㄱ", "고고",
  "부탁해", "부탁해요", "부탁드려요", "부탁드립니다",
]
/** 맨 앞의 부정 — 혼자서도 거절이다(제안에 「아니」 로 답했다) */
const NO = ["아니", "아니요", "아니오", "아뇨", "ㄴㄴ", "노", "no"]
/** 거절 동작 */
const STOP = [
  "취소", "취소해", "취소해줘", "취소해주세요", "취소할게", "취소할게요", "취소합니다",
  "하지마", "하지마요", "하지마세요", "하지말아줘", "하지말아주세요", "하지말자",
  "안해도돼", "안해도돼요", "안해도됩니다", "그만", "그만해",
]

const alt = (xs: string[]) => [...xs].sort((a, b) => b.length - a.length).join("|")
const APPROVE_RE = new RegExp(`^(?:${alt(YES)})?(?:${alt(WHAT)})?(?:${alt(GO)})(?:${alt(GO)})?$`)
const REJECT_RE = new RegExp(`^(?:(?:${alt(NO)})(?:(?:${alt(WHAT)})?(?:${alt(STOP)}))?|(?:${alt(WHAT)})?(?:${alt(STOP)}))$`)

/** 이보다 길면 짧은 확정이 아니다 — 판정하지 않는다 */
const MAX_LEN = 24

/**
 * 확인을 기다리는 중에 온 글이 승인 · 거절인가. 애매하면 null(지금처럼 새 질문으로 간다).
 * 띄어쓰기 · 쉼표 · 마침표 · 느낌표 · 물결 · 끝의 ㅎㅎ/^^ 는 본다. 물음표가 있으면 묻는 말이라 판정하지 않는다
 */
export function chatDecision(text: string): ChatDecision | null {
  if (text.includes("?") || text.includes("？")) return null
  const s = text
    .toLowerCase()
    .replace(/[ㅎㅋ^]+$/u, "")
    .replace(/[\s.,!~…·'"]+/gu, "")
  if (!s || s.length > MAX_LEN) return null
  if (REJECT_RE.test(s)) return "reject"
  if (APPROVE_RE.test(s)) return "approve"
  return null
}

// ─── 쓰겠다고만 한 답 ───────────────────────────────────────────────

/** 쓰는 동작의 어간 — 읽기(「확인하겠습니다」「찾아보겠습니다」)는 넣지 않는다 */
const WRITE_STEMS = [
  "적", "넣", "고치", "바꾸", "남기", "지우", "만들", "올리", "옮기",
  "반영하", "수정하", "입력하", "기록하", "등록하", "추가하", "작성하", "변경하", "삭제하", "업데이트하", "저장하", "정정하",
]
/** 「~어 두다 · ~어 놓다」 도 같다(「넣어 두겠습니다」「적어 놓을게요」) */
const AUX = "(?:\\s*[어아]?\\s*(?:두|놓))?"
const PROMISE_RE = new RegExp(`(?:${alt(WRITE_STEMS)})${AUX}\\s*(?:겠습니다|겠어요|을게요|을게)`, "u")
/** 「반영해 두겠습니다」 — 하다 동사가 ~해 두다 로 붙은 꼴 */
const PROMISE_HAE_RE = /(?:반영|수정|입력|기록|등록|추가|작성|변경|삭제|업데이트|저장|정정)해\s*(?:두|놓)겠/u
/** 받침 없는 어간 + ㄹ게요 는 글자가 합쳐진다(만들 → 만들게요, 고치 → 고칠게요, 바꾸 → 바꿀게요, 반영하 → 반영할게요) */
const PROMISE_JOINED_RE = /(?:고칠|바꿀|남길|지울|만들|올릴|옮길|둘|놓을|반영할|수정할|입력할|기록할|등록할|추가할|작성할|변경할|삭제할|업데이트할|저장할|정정할|적을|넣을)\s*게요?/u

/** 답 안의 「쓰겠다」 는 말. 없으면 null */
export function writePromise(answer: string): string | null {
  const m = answer.match(PROMISE_RE) ?? answer.match(PROMISE_HAE_RE) ?? answer.match(PROMISE_JOINED_RE)
  return m ? m[0].trim() : null
}

type Part = { type: string; [k: string]: unknown }

/** 이 실행의 대화에서 쓰기 도구를 한 번이라도 불렀나(확인 카드로 멈췄든 · 실행했든 · 거절됐든) */
export function calledWriteTool(messages: { role: string; content: unknown }[], isWrite: (toolName: string) => boolean): boolean {
  for (const m of messages) {
    if (m.role !== "assistant" || !Array.isArray(m.content)) continue
    for (const p of m.content as Part[]) if (p.type === "tool-call" && isWrite(String(p.toolName))) return true
  }
  return false
}

/** 한 번 더 돌릴 때 대화에 붙이는 점검 글. 이 머리로 이미 한 번 돌렸는지 안다 */
export const WRITE_PROMISE_CHECK = "[옴니스 점검]"

export function writePromiseNudge(promise: string): { role: "user"; content: string } {
  return {
    role: "user",
    content:
      `${WRITE_PROMISE_CHECK} 방금 답에 「${promise}」 라고 썼지만, 이번 요청에서 쓰기 도구를 한 번도 부르지 않았습니다 — 아직 아무것도 바뀌지 않았습니다.\n` +
      `사용자가 분명히 하라고 한 쓰기라면 지금 그 쓰기 도구를 부르세요(확인 카드가 뜹니다). 대상이 모호하면 되물으세요.\n` +
      `부를 도구가 없거나 하라고 한 일이 아니면, 「하겠다」 고 하지 말고 아직 바뀐 것이 없다고 답을 다시 쓰세요. 이 점검 글은 사용자에게 언급하지 마세요.`,
  }
}

export function alreadyNudged(messages: { role: string; content: unknown }[]): boolean {
  return messages.some((m) => m.role === "user" && typeof m.content === "string" && m.content.startsWith(WRITE_PROMISE_CHECK))
}

/** 다시 돌려도 쓰지 않았을 때 답 끝에 붙이는 사실 한 줄 */
export const NOTHING_WRITTEN_NOTE = "_이 답을 쓰는 동안 옴니스가 기록하거나 고친 것은 없습니다._"

// ─── 개발자에게 전달한다고만 한 답(2026-12-10 노혜린 요청 8f15fec6) ─────────────────
//
// 「개발자에게 전달하겠습니다 · 전달할까요?」 라고 하면서 request_feature · send_feedback 을 부르지 않았다 — 요청이 어디에도 남지 않았다.
// 쓰겠다고만 한 답과 같이 한 번 더 돌려 도구를 부르게 하고, 그래도 부르지 않았으면 「전달된 요청은 없습니다」 를 붙인다.
// 도구를 불러 전달됐으면 결과의 요청 번호가 답에 있어야 한다 — 빠졌으면 서버가 붙인다.

/** 개발자에게 넘기는 도구 */
export const FORWARD_TOOLS: readonly string[] = ["request_feature", "send_feedback"]

/** 받는 사람 — 개발자 · 개발팀 · 개발 담당 */
const DEV = "개발(?:자|팀|\\s*담당(?:자)?)(?:분들?|님)?\\s*(?:에게|께|한테|쪽에|쪽으로)?"
/** 넘기는 동작 — 하겠다 · 할게요 · 할까요 · 했습니다 · 드릴게요 … */
const PASS = "(?:전달|요청|보고|건의|공유|접수|문의)\\s*(?:해\\s*)?(?:드리|하|해|드|했|드렸|할|드릴)"
const FORWARD_RE = new RegExp(`${DEV}\\s*(?:[^\\n.。!?]{0,20}?)${PASS}`, "u")
/** 「기능 요청을 남기겠습니다 · 올려 둘게요」 */
const FEATURE_RE = /기능\s*요청(?:을|으로)?\s*(?:남기|남겨|남겼|올리|올려|올렸|넣|접수|보내|보냈|전달)/u

/** 답 안의 「개발자에게 전달」 하는 말. 없으면 null */
export function forwardPromise(answer: string): string | null {
  const m = answer.match(FORWARD_RE) ?? answer.match(FEATURE_RE)
  return m ? m[0].trim() : null
}

const NO_RE = /요청 번호 ([0-9a-f]{8})/g

/** 이 실행의 도구 결과에 온 요청 번호들(전달된 것만) */
export function forwardedNumbers(messages: { role: string; content: unknown }[]): string[] {
  const out = new Set<string>()
  for (const m of messages) {
    if (m.role !== "tool") continue
    for (const hit of JSON.stringify(m.content).matchAll(NO_RE)) out.add(hit[1])
  }
  return [...out]
}

/** 답에 빠진 요청 번호를 붙일 줄. 다 있으면 빈 글 */
export function missingNumbersLine(answer: string, numbers: readonly string[]): string {
  const missing = numbers.filter((n) => !answer.includes(n))
  return missing.length ? `요청 번호: ${missing.join(", ")}` : ""
}

export function forwardPromiseNudge(promise: string): { role: "user"; content: string } {
  return {
    role: "user",
    content:
      `${WRITE_PROMISE_CHECK} 방금 답에 「${promise}」 라고 썼지만, 이번 요청에서 request_feature · send_feedback 을 부르지 않았습니다 — 개발자에게 간 것이 없습니다.\n` +
      `개발자에게 넘길 일이면 지금 request_feature(없는 기능) 또는 send_feedback(문의 · 오류 · 의견)을 부르세요(확인 카드가 뜹니다). 「전달할까요?」 를 글로 묻지 마세요 — 카드가 그 물음입니다.\n` +
      `넘길 일이 아니면 전달한다는 말을 빼고 답을 다시 쓰세요. 이 점검 글은 사용자에게 언급하지 마세요.`,
  }
}

/** 다시 돌려도 부르지 않았을 때 답 끝에 붙이는 사실 한 줄 */
export const NOTHING_FORWARDED_NOTE = "_이 답을 쓰는 동안 개발자에게 전달된 요청은 없습니다. 전달하려면 「개발자에게 요청해 줘」 라고 다시 말씀해 주세요._"
