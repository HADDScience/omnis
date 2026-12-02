// 사실값 끝까지 찾기 · 찾은 값을 거래처(CrmOrg)에 남기기 — 한 곳에 모은다.
//
// 배경(2026-12-02 점심, 옴니스 1:1): 「에스에스엘 회사 주소 알려줘」 에 find_org 의 주소 칸이 비어 있자 「찾지 못했다」 로 끝냈다.
// 답은 사내 검색(8/4 대표님 카톡 캡처 사진 설명 — 서울사무소)과 NAS(AI바이오 최종제출 견적서 — 판교)에 있었고,
// 사용자가 두 번 더 짚어 준 뒤에야 찾았다.
//
// 여기 있는 것:
//   factLookupRule      — 앱 AI(lib/agent/prompt.ts) · 질문 경로(lib/omnis-ask.ts) 지시문에 들어가는 규칙
//   isFactQuestion      — 사실값을 묻는 질문인가(질문 경로 「핵심 + 검색」 에서 이 흐름의 도구를 늘 싣는다)
//   FACT_LOOKUP_TOOLS   — 그 도구들
//   orgEmptyFieldsHint  — find_org 결과에 빈 칸을 드러내는 줄
//   orgFactNote         — update_org 의 note_add · evidence 를 기존 비고 뒤에 덧붙인 새 비고
// 새 표 · 마이그레이션은 없다. 옴니스 코어 P7(Proposal 통합)이 오면 orgFactNote 와 update_org 의 note_add · evidence 를
// 그대로 제안(Proposal) 하나로 옮기면 된다.
//
// 이 파일은 데이터 · 순수 함수만 둔다(prisma 를 들이지 않는다) — 시험 · 지시문 어디서든 읽을 수 있게.

/** 사실값 질문에서 차례로 볼 도구 — 거래처 칸 → 사내 검색(사진 설명 포함) → 세금계산서 → NAS → 남기기 제안 */
export const FACT_LOOKUP_TOOLS = ["find_org", "search_knowledge", "list_tax_invoices", "search_nas", "read_nas_file", "update_org"] as const

/** 사실값(주소 · 연락처 · 담당자 · 사업자번호 · 계좌)을 묻는 말. 「발송」 「택배」 「우편」 은 받는 주소를 묻는 말로 본다 */
const FACT_WORDS =
  /주소|소재지|위치|어디\s*(에\s*)?있|오시는\s*길|사무소|사무실|연락처|전화|팩스|이메일|메일\s*주소|담당자|사업자|법인\s*번호|계좌|입금\s*계좌|은행|택배|우편|발송|보낼\s*곳|배송/

export function isFactQuestion(question: string): boolean {
  return FACT_WORDS.test(question)
}

/**
 * 지시문 규칙. 앱 AI 는 update_org 가 확인 카드(권한 모드를 따른다), 질문 경로는 미리보기다.
 * 두 경로가 같은 순서 · 같은 남기기 규칙을 쓴다.
 */
export function factLookupRule(path: "agent" | "ask"): string {
  const propose =
    path === "agent"
      ? "먼저 답(값 · 근거)을 다 쓴 다음, 맨 마지막에 update_org 를 불러 채우기를 제안하세요 — 확인 카드가 뜨고 사용자가 확인해야 바뀝니다(권한 모드를 따릅니다). 카드 뒤에는 「카드에서 확인해 주세요」 라고만 덧붙이세요."
      : "update_org 를 불러 미리보기를 답 끝에 붙이세요 — 이 경로에서는 기록하지 않습니다. 기록하려면 옴니스 대화방에서 「채워 줘」 라고 하면 확인 카드가 뜬다고 알려 주세요."
  return `사실값 질문(주소 · 연락처 · 담당자 · 사업자번호 · 계좌 — 「어디로 보내?」「택배 주소」「연락처 알려 줘」):
- 한 곳이 비었다고 바로 「없다」「찾지 못했다」 고 답하지 마세요. 거래처(find_org)의 칸이 비어 있으면(「비어 있는 칸」 줄) 이어서 차례로 보세요.
  1) search_knowledge — 기관 이름(줄임말 · 영문 · 법인 표기 뺀 이름도)과 찾는 값(「주소」「연락처」 등)을 query 에 함께. 사진 설명(명함 · 카톡 캡처 · 견적서 사진)도 함께 찾도록 sources 는 비우세요
  2) list_tax_invoices(org) — 상대의 정식 상호 · 사업자번호. 결과에 상대 주소 칸이 있으면 주소도
  3) search_nas → read_nas_file — 기관 이름으로 견적서 · 계약서 · 제출 서류를 찾아 읽으세요(파일 이름에 기관 이름이 없으면 「견적」「계약」 같은 말과 함께)
  주소는 한 곳에서 찾았어도 2) · 3) 을 마저 보세요 — 회사는 본사 · 사무소 · 연구소처럼 주소가 여럿인 일이 많고, 다른 주소가 있는지 봐야 받는 곳을 고를 수 있습니다.
  셋을 다 본 뒤에도 없을 때만 「찾지 못했습니다」 라고 하고, 어디까지 봤는지(거래처 · 사내 검색 · 세금계산서 · NAS 검색어)를 한 줄로 적으세요.
- 택배 · 우편 · 발송 · 「보낼 주소」 라는 말이 있으면 실제로 물건을 받는 사무소(서울사무소 · 연구소 · 실험실)를 먼저 쓰세요. 등기 · 본사 주소는 그다음입니다.
- 주소가 여럿 나오면 하나만 고르지 말고 전부, 주소마다 근거(사진 설명 번호 · NAS 파일 경로 · 글 날짜)와 어떤 주소인지(서울사무소 · 본사 · 연구소)를 함께 보이세요. 어느 쪽이 받는 곳인지 근거가 없으면 그렇다고 밝히세요.
- 거래처(find_org)에서 비어 있던 칸을 다른 곳에서 찾았으면, 답 끝에서 그 칸을 채우자고 제안하세요. ${propose}
  - 주소는 address 에. 주소가 여럿이면 address 에는 물건을 받는 곳을, 나머지는 note_add 에 「본사: 주소」 처럼 이름을 붙여 넣으세요.
  - 사업자번호 · 계좌 · 대표 연락처처럼 기관에 칸이 없는 값은 note_add 에. 사람 담당자는 create_contact 가 맞습니다.
  - evidence 에는 근거를 적으세요 — 사진(글 날짜 · 보낸 사람) · NAS 파일 경로 · 글 바로가기. 기존 비고는 지워지지 않고 그 뒤에 붙습니다. note 칸은 쓰지 마세요(비고 전체가 바뀝니다).
  - 기관이 거래처에 없으면 채우기를 제안하지 말고 값만 답하세요. 사용자가 묻기만 했어도 이 제안은 합니다 — 실제 기록은 사용자가 확인해야 일어납니다.`
}

type OrgFields = { address?: string | null; note?: string | null; bizRegNo?: string | null }

/** find_org 결과에 붙이는 「비어 있는 칸」 줄 — 모델이 빈 칸을 「없음」 으로 읽지 않고 다른 곳을 찾게 한다. 빈 칸이 없으면 "" */
export function orgEmptyFieldsHint(o: OrgFields, contactCount: number): string {
  const empty: string[] = []
  if (!o.address?.trim()) empty.push("주소")
  if (!o.bizRegNo?.trim()) empty.push("사업자번호")
  if (contactCount === 0) empty.push("담당자")
  if (empty.length === 0) return ""
  return `비어 있는 칸: ${empty.join(" · ")} — 거래처에 없다는 뜻일 뿐입니다. 물은 값이면 search_knowledge(사진 설명 포함) · list_tax_invoices · search_nas 로 이어서 찾으세요.`
}

/**
 * update_org 의 note_add(칸이 없는 값) · evidence(근거)를 기존 비고 뒤에 덧붙인 새 비고. 덧붙일 것이 없으면 null(비고를 건드리지 않는다).
 * filled 는 이번에 바뀌는 칸 이름(「주소」 등) — 근거 줄에 무엇의 근거인지 적는다.
 */
export function orgFactNote(
  existing: string | null | undefined,
  p: { add?: string; evidence?: string; filled?: readonly string[]; today: string },
  max = 2000
): string | null {
  const add = (p.add ?? "").trim()
  const evidence = (p.evidence ?? "").trim()
  if (!add && !evidence) return null
  const lines: string[] = []
  if (add) lines.push(...add.split(/\n+/).map((l) => l.trim()).filter(Boolean))
  if (evidence) {
    const what = [...(p.filled ?? []), ...(add ? ["비고 추가"] : [])]
    lines.push(`근거(${what.length ? what.join(" · ") : "값"}, ${p.today} 옴니스가 찾음): ${evidence}`)
  }
  const head = (existing ?? "").trim()
  // 같은 줄을 두 번 붙이지 않는다(같은 제안을 다시 확인한 경우)
  const fresh = lines.filter((l) => !head.split("\n").some((h) => h.trim() === l))
  if (fresh.length === 0) return null
  const out = head ? `${head}\n${fresh.join("\n")}` : fresh.join("\n")
  return out.slice(0, max)
}
