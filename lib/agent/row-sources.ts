// 회사 기록 목록 도구(연혁 · 국가과제 결정)의 줄마다 근거 번호를 단다 — 묻지 않아도 답의 표 행 · 항목마다 원래 글로 가는 번호가 붙게(2026-12-10, 시연 전).
// 번호는 search_knowledge 와 같은 목록(AskSource)에 이어 붙는다. 화면은 번호를 눌러 그 글(또는 그 기록 상세)로 간다.
//
// 번호가 가리키는 곳
//   1) 그 기록의 근거(Evidence) 중 보는 사람이 볼 수 있는 채팅 글이 있으면 그 글 — 「원래 글」
//   2) 없으면 그 기록 자체(OBJECT "<유형>:<id>") — 화면은 회사 정보 탭의 상세로 연다(권한은 그 화면이 다시 본다)
// 엑셀 · 노션에서 옮긴 기록은 채팅 글이 없어서 대부분 2) 이다.
import type { AskSource } from "@/lib/omnis-ask"

/** 줄마다 번호를 다는 도구 — 줄 끝 「· id <id>」 를 읽는다(도구가 이미 고칠 때 쓰라고 함께 준다) */
export const ROW_SOURCE_TOOLS: Record<string, { typeKey: string; label: string }> = {
  list_company_records: { typeKey: "record", label: "연혁·실적" },
  list_grant_decisions: { typeKey: "grant_decision", label: "국가과제 결정" },
}

const ROW_ID = /^(\s*-\s.*?)\s·\sid\s([A-Za-z0-9_-]{6,})\s*$/

export interface RowEvidence {
  /** 그 기록의 원래 채팅 글(볼 수 있는 것 중 가장 이른 것). 없으면 null */
  messageId: string | null
  title: string
}

/** 줄에서 기록 id 와 제목 조각 — 순수 함수(시험) */
export function rowIdsOf(text: string): string[] {
  const ids: string[] = []
  for (const line of text.split("\n")) {
    const m = ROW_ID.exec(line)
    if (m && !ids.includes(m[2])) ids.push(m[2])
  }
  return ids
}

/**
 * 도구 글의 줄마다 「[n]」 을 단다. id 는 그대로 남긴다(고치기 도구가 쓴다).
 * lookup 이 못 준 id(지워짐 등)는 번호를 달지 않는다. 같은 대상이 이미 목록에 있으면 그 번호를 다시 쓴다
 */
export function attachRowSources(
  tool: string,
  text: string,
  sources: AskSource[],
  found: ReadonlyMap<string, RowEvidence>
): { text: string; sources: AskSource[] } {
  const spec = ROW_SOURCE_TOOLS[tool]
  if (!spec) return { text, sources }
  const next = [...sources]
  const numbered = text
    .split("\n")
    .map((line) => {
      const m = ROW_ID.exec(line)
      if (!m) return line
      const ev = found.get(m[2])
      if (!ev) return line
      const src: AskSource = ev.messageId
        ? { id: `row:${spec.typeKey}:${m[2]}`, source: "CHAT_MESSAGE", sourceId: ev.messageId, title: ev.title, sourceLabel: "채팅", similarity: 100 }
        : { id: `row:${spec.typeKey}:${m[2]}`, source: "OBJECT", sourceId: `${spec.typeKey}:${m[2]}`, title: ev.title, sourceLabel: spec.label, similarity: 100 }
      let n = next.findIndex((s) => s.id === src.id) + 1
      if (n === 0) {
        next.push(src)
        n = next.length
      }
      return `${m[1]} [${n}] · id ${m[2]}`
    })
    .join("\n")
  return { text: numbered, sources: next }
}

/** 근거 번호 안내 — 줄마다 번호를 단 도구 결과 맨 위에 붙는다 */
export const ROW_SOURCE_NOTE = "줄마다 붙은 [n] 은 그 항목의 근거 번호입니다. 답에 그 항목을 쓰면 묻지 않아도 그 번호를 그 항목 · 표 행에 다세요."
