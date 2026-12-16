// 옴니스가 먼저 묻는 것 — 도구 실행. 정의 lib/tools/defs-prompts.ts, 본체 lib/proactive/store.ts(화면 버튼과 같은 answerPrompt).
// OMNIS_PROACTIVE 가 off 면 DB 를 읽지 않고 「꺼져 있어요」 만 돌려준다.
import type { Caller } from "@/lib/omnis-mcp"
import { prisma } from "@/lib/db"
import { myPromptKinds, promptsOn } from "@/lib/proactive/ask"
import { answerPrompt, listPrompts, promptLine, promptPrefs, setPromptPref, toView, type PromptFilter } from "@/lib/proactive/store"
import { ACTIVE_PROMPT_KINDS, ANSWERABLE_STATUSES, PROMPT_KIND_LABEL, PromptAnswerSchema, type PromptKind } from "@/lib/schemas/omnis-prompt"
import { blocked, str, type Planner } from "./planned"

export const PROACTIVE_OFF = "옴니스가 먼저 묻는 기능이 꺼져 있어요"

export async function promptsListText(args: Record<string, unknown>, caller: Caller): Promise<{ text: string } | { error: string }> {
  if (!(await promptsOn())) return { text: PROACTIVE_OFF }
  const s = str(args.status)
  const filter: PromptFilter = s === "answered" || s === "all" ? s : "open"
  const rows = await listPrompts(caller.userId, filter, Number(args.limit) || 20)
  const body = rows.length === 0 ? (filter === "open" ? "답을 기다리는 물음이 없습니다" : "옴니스가 물은 것이 없습니다") : rows.map(promptLine).join("\n")
  // 설정 화면의 스위치와 같은 값 — 받는 사람일 때만
  const kinds = await myPromptKinds(caller.userId)
  const prefs = kinds.length ? await promptPrefs(caller.userId, kinds) : []
  const prefLine = prefs.length ? `\n종류별: ${prefs.map((p) => `${PROMPT_KIND_LABEL[p.kind]}(${p.kind}) ${p.on ? "켜짐" : "꺼짐"}`).join(" · ")} — 바꾸려면 set_prompt_prefs` : ""
  return { text: body + prefLine }
}

const T = "옴니스 물음에 답하기"

/** answer_prompt — 미리보기(물음 → 답)와 실행. 앱 AI 확인 카드 · MCP confirm 이 이 계획을 본다 */
export const planAnswer: Planner = async (args, caller) => {
  const id = str(args.prompt)
  if (!(await promptsOn())) return blocked(T, id || "(물음 없음)", PROACTIVE_OFF)
  const answer = PromptAnswerSchema.safeParse(str(args.answer))
  const row = id ? await prisma.omnisPrompt.findFirst({ where: { id, userId: caller.userId } }) : null
  if (!row) return blocked(T, id || "(물음 없음)", "물음을 찾지 못했습니다 — list_prompts 의 prompt= 값을 넣으세요")
  const v = toView(row)
  if (!answer.success || !v.options.some((o) => o.key === answer.data)) return blocked(T, v.question, `답 키는 ${v.options.map((o) => o.key).join(" · ")} 중 하나입니다`)
  const label = v.options.find((o) => o.key === answer.data)!.label
  const open = (ANSWERABLE_STATUSES as readonly string[]).includes(v.status)
  return {
    title: T,
    target: v.question,
    changes: [{ label: "답", before: null, after: label }],
    risk:
      answer.data === "confirm_done"
        ? "업무가 완료로 바뀌고 지시한 사람에게 알림이 갑니다."
        : v.kind === "classify_check"
          ? "사람 정답으로만 남습니다. 글의 업무 연결은 바뀌지 않습니다."
          : "카드가 접히고, 다시 물을 때가 되면 옴니스 방에 다시 옵니다.",
    ...(open ? {} : { problem: "이미 답했거나 지나간 물음입니다" }),
    run: async () => {
      const r = await answerPrompt({ id: caller.userId, name: caller.name }, id, answer.data, "tool")
      if (!r.ok) return { ok: false, error: r.error }
      return { ok: true, id, text: `${promptLine(r.prompt)}${r.note ? ` — ${r.note}` : ""}` }
    },
  }
}

/** set_prompt_prefs — 설정 화면 스위치와 같은 setPromptPref. 받는 사람이 아니면 막는다 */
export const planPrefs: Planner = async (args, caller) => {
  const T2 = "옴니스가 먼저 묻는 것 설정"
  const kind = str(args.kind) as PromptKind
  if (!(await promptsOn())) return blocked(T2, kind || "(종류 없음)", PROACTIVE_OFF)
  if (!(ACTIVE_PROMPT_KINDS as readonly string[]).includes(kind)) return blocked(T2, kind || "(종류 없음)", `종류는 ${ACTIVE_PROMPT_KINDS.join(" · ")} 중 하나입니다`)
  if (typeof args.on !== "boolean") return blocked(T2, PROMPT_KIND_LABEL[kind], "on 은 true · false 입니다")
  if (!(await myPromptKinds(caller.userId)).includes(kind)) return blocked(T2, PROMPT_KIND_LABEL[kind], "이 종류를 받는 대상이 아닙니다")
  const on = args.on
  const cur = (await promptPrefs(caller.userId)).find((p) => p.kind === kind)?.on ?? true
  return {
    title: T2,
    target: PROMPT_KIND_LABEL[kind],
    changes: [{ label: "켜짐", before: cur ? "켜짐" : "꺼짐", after: on ? "켜짐" : "꺼짐" }],
    risk: on ? "다음 아침부터 이 종류를 다시 묻습니다." : "이 종류는 더 묻지 않고, 쌓여 있던 것도 보내지 않습니다.",
    run: async () => {
      await setPromptPref(caller.userId, kind, on)
      return { ok: true, id: kind, text: `${PROMPT_KIND_LABEL[kind]} ${on ? "켜짐" : "꺼짐"}` }
    },
  }
}

export const PROMPT_PLANNERS: Record<"answer_prompt" | "set_prompt_prefs", Planner> = { answer_prompt: planAnswer, set_prompt_prefs: planPrefs }
