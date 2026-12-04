// 옴니스 코어 일반 쓰기 실행(P10) — 정의 lib/tools/defs-object-write.ts. 계획을 먼저 세우는 쓰기(planned.ts)라
// MCP 는 confirm=true, 앱 AI 는 확인 카드, 질문 경로는 미리보기만이다.
//
// run_action 은 직접 쓰지 않는다. 감싼 도구의 계획 · 미리보기를 그대로 보이고, 확인되면 runTool 로 그 도구를 부른다 —
// 권한 · 확인 코드 · 활동 기록이 전용 도구를 부른 것과 같다.
import { prisma } from "@/lib/db"
import type { Caller } from "@/lib/omnis-mcp"
import { canSeeRow, canSeeType, type Viewer } from "@/lib/objects/access"
import { argsOf, entriesOf, toToolArgs, type ArgSchema } from "@/lib/objects/action-map"
import type { TypeDef } from "@/lib/objects/define"
import { OBJECT_TYPES } from "@/lib/objects/index"
import { cardInput, checkEvidence, recordPayload, type LoadMessages } from "@/lib/objects/propose"
import { createProposal, type NewProposal } from "@/lib/objects/proposal-store"
import { needsWidenOf, evidenceVisibility } from "@/lib/objects/evidence"
import { PROPOSE_TRIGGER } from "@/lib/objects/records"
import type { ObjectStore } from "@/lib/objects/read"
import { prismaObjectStore } from "@/lib/objects/store"
import { viewerForCaller } from "@/lib/objects/viewer"
import { confidentialFromSignals, existingNearby, isSameEvent, knownProposals, secretSignals, type Msg } from "@/lib/record-proposals"
import { fieldsOf } from "@/lib/record-payload"
import { SYSTEM_USER_ID } from "@/lib/system-user"
import { blocked, clip, str, type Planner, type PlanChange, type WritePlan } from "./planned"
import { toolPolicy } from "./registry"

type Result = { text: string } | { error: string }

/** 시험이 갈아 끼우는 자리 — 운영은 아래 LIVE */
export interface ActionDeps {
  types: readonly TypeDef[]
  store: Pick<ObjectStore, "get">
  viewer: (caller: Caller) => Promise<Viewer>
  schema: (tool: string) => Promise<Readonly<Record<string, ArgSchema>>>
  preview: (tool: string, args: Record<string, unknown>, caller: Caller) => Promise<WritePlan>
  run: (tool: string, args: Record<string, unknown>, caller: Caller) => Promise<Result>
}

const LIVE: ActionDeps = {
  types: OBJECT_TYPES,
  store: prismaObjectStore,
  viewer: viewerForCaller,
  async schema(tool) {
    const { TOOLS } = await import("@/lib/omnis-mcp")
    return (TOOLS.find((t) => t.name === tool)?.inputSchema.properties ?? {}) as Record<string, ArgSchema>
  },
  async preview(tool, args, caller) {
    // 계획 함수가 있으면 받은 caller 로 부른다 — 카드 미리보기(buildPreview)는 caller 를 새로 만들어 질문 경로의 좁힌 권한을 잃는다
    const { plannerFor } = await import("./planned-index")
    const planner = plannerFor(tool)
    if (planner) return planner(args, caller)
    const { buildPreview } = await import("@/lib/agent/tools")
    return buildPreview(tool, args, { userId: caller.userId, roomId: "" })
  },
  async run(tool, args, caller) {
    const { runTool } = await import("@/lib/omnis-mcp")
    return runTool(tool, args, caller)
  },
}

/** 질문 경로(여러 사람이 보는 답)에서 미리 볼 수 있나 — 감싼 도구가 거기 미리보기로 열려 있고 지우기가 아닐 때만 */
const askable = (tool: string, risk: string) => toolPolicy(tool)?.ask === "preview" && risk !== "destructive"

export const planRunAction =
  (deps: ActionDeps = LIVE): Planner =>
  async (args, caller) => {
    const T = "동작 실행"
    const ask = caller.audience === "members"
    const viewer = await deps.viewer(caller)
    const def = deps.types.find((t) => t.key === str(args.type))
    // 못 보는 유형은 없는 유형과 같은 말로
    if (!viewer.active || !def || !canSeeType(viewer, def)) return blocked(T, str(args.type), "없는 유형입니다 — describe_type 으로 확인하세요")
    const open = def.actions.filter((a) => argsOf(def.key, a.key) && (!ask || askable(a.tool, a.risk)))
    const action = open.find((a) => a.key === str(args.action))
    const target = `${def.label} · ${str(args.action)}`
    if (!action) return blocked(T, target, `쓸 수 없는 동작입니다 — ${open.map((a) => a.key).join(" · ") || "이 유형에는 없습니다"}`)
    const input = entriesOf(args.input)
    if ("error" in input) return blocked(T, target, input.error)

    const id = str(input.find(([k]) => k === "id")?.[1])
    if (id) {
      const row = await deps.store.get(def, id)
      if (!row || !canSeeRow(viewer, def, row)) return blocked(T, target, "대상을 찾지 못했습니다 — list_objects 의 [ ] 안 id 를 넣으세요")
    }
    const r = await toToolArgs(def, action, input, await deps.schema(action.tool), async (typeKey, refId, column) => {
      const to = deps.types.find((t) => t.key === typeKey)
      const row = to ? await deps.store.get(to, refId) : null
      return to && row && canSeeRow(viewer, to, row) && row[column] ? String(row[column]) : undefined
    })
    if ("error" in r) return blocked(T, target, r.error)

    const plan = await deps.preview(action.tool, r.args, caller)
    const toolArgs = toolPolicy(action.tool)?.confirm === "param" ? { ...r.args, confirm: true } : r.args
    return {
      title: plan.title,
      target: plan.target,
      changes: plan.changes,
      risk: plan.risk,
      ...(plan.warning ? { warning: plan.warning } : {}),
      ...(plan.problem ? { problem: plan.problem } : {}),
      ...(plan.confirmLabel ? { confirmLabel: plan.confirmLabel } : action.risk === "destructive" ? { confirmLabel: "지우기" } : {}),
      run: async () => {
        // 질문 경로는 confirm 이 와도 쓰지 않는다(그 경로가 confirm 을 지우는 것과 별개로 한 번 더)
        if (ask) return { ok: false, error: "질문 경로에서는 미리보기만 합니다" }
        const done = await deps.run(action.tool, toolArgs, caller)
        // 감싼 도구의 글을 그대로 — 바뀐 것은 그 글에 이미 있다
        return "error" in done ? { ok: false, error: done.error } : { ok: true, text: done.text, bare: true }
      },
    }
  }

// ─── propose_object ─────────────────────────────────────────────

const loadMessages: LoadMessages = async (ids) =>
  (
    await prisma.chatMessage.findMany({
      where: { id: { in: ids } },
      select: {
        id: true, content: true, createdAt: true, kind: true, deletedAt: true, authorId: true, externalSpeakerId: true,
        author: { select: { name: true } }, room: { select: { id: true, kind: true } }, task: { select: { name: true } },
      },
    })
  ).map((m) => ({
    id: m.id,
    content: m.content,
    createdAt: m.createdAt,
    // 카톡에서 옮긴 바깥 사람 글도 작성자는 시스템 계정이다 — 그 글은 사람 글로 본다
    usable: m.kind === "NORMAL" && !m.deletedAt && (m.authorId !== SYSTEM_USER_ID || !!m.externalSpeakerId),
    room: m.room,
    author: m.author.name,
    task: m.task?.name ?? null,
  }))

export interface ProposeDeps {
  types: readonly TypeDef[]
  viewer: (caller: Caller) => Promise<Viewer>
  load: LoadMessages
  /** 같은 사건이 이미 있나 · 근처의 비밀 표시 */
  recordContext: (msgs: Msg[]) => Promise<{ known: { title: string; date: Date | null; kind?: string | null; proxy?: Date | null }[]; secrets: { text: string; task: string | null }[] }>
  category: (name: string) => Promise<{ id: string; name: string } | null>
  create: (p: NewProposal) => Promise<{ id: string }>
}

const LIVE_PROPOSE: ProposeDeps = {
  types: OBJECT_TYPES,
  viewer: viewerForCaller,
  load: loadMessages,
  async recordContext(msgs) {
    const [records, proposals, secrets] = await Promise.all([existingNearby(msgs), knownProposals(), secretSignals(msgs)])
    return { known: [...records, ...proposals], secrets }
  },
  category: (name) => prisma.omnisCategory.findUnique({ where: { name }, select: { id: true, name: true } }),
  create: createProposal,
}

export const planPropose =
  (deps: ProposeDeps = LIVE_PROPOSE): Planner =>
  async (args, caller) => {
    const T = "AI 제안 올리기"
    const viewer = await deps.viewer(caller)
    const def = deps.types.find((t) => t.key === str(args.type))
    if (!viewer.active || !def || !canSeeType(viewer, def)) return blocked(T, str(args.type), "없는 유형입니다 — describe_type 으로 확인하세요")
    if (def.key !== "record" && def.key !== "card") return blocked(T, def.label, "제안을 받지 않는 유형입니다 — record · card 만 됩니다")
    if (str(args.op) !== "create") return blocked(T, def.label, "지금은 새로 만들기(create) 제안만 받습니다 — 있는 것을 고치려면 run_action 으로 사람이 확인해 고치세요")
    const entries = entriesOf(args.fields)
    if ("error" in entries) return blocked(T, def.label, entries.error)
    const ev = await checkEvidence(args.evidence, viewer, deps.load)
    if ("error" in ev) return blocked(T, def.label, ev.error)
    const dayOf = (d: Date) => d.toISOString().slice(0, 10)
    const firstAt = ev.messages.map((m) => m.createdAt).sort((a, b) => a.getTime() - b.getTime())[0]

    let title: string
    let payload: Record<string, unknown>
    const changes: PlanChange[] = []
    if (def.key === "record") {
      const p = recordPayload(entries)
      if ("error" in p) return blocked(T, def.label, p.error)
      const f = fieldsOf(p.payload)
      const msgs: Msg[] = ev.messages.map((m) => ({ id: m.id, at: m.createdAt, author: m.author, content: m.content, task: m.task, room: m.room }))
      const { known, secrets } = await deps.recordContext(msgs.sort((a, b) => a.at.getTime() - b.at.getTime()))
      const me = { title: f.title, date: f.occurredOn, kind: f.kind, proxy: new Date(`${dayOf(firstAt)}T00:00:00Z`) }
      if (known.some((k) => isSameEvent(me, k))) return blocked(T, f.title, "같은 사건의 연혁이나 제안이 이미 있습니다")
      // 모델이 놓쳐도 비밀 표시가 이 사건을 가리키면 대외비로 — 좁히기만 한다
      const secret = !f.confidential && confidentialFromSignals({ title: f.title, organizer: f.organizer, tasks: msgs.flatMap((m) => (m.task ? [m.task] : [])) }, secrets)
      const rec = secret ? { ...p.payload, confidential: true } : p.payload
      title = f.title
      payload = { ...rec }
      for (const [k, v] of Object.entries(rec)) {
        if (v !== null && k !== "title") changes.push({ label: def.fields.find((x) => x.key === k)?.label ?? def.proposalFields?.find((x) => x.key === k)?.label ?? k, before: null, after: String(v) })
      }
    } else {
      const c = cardInput(entries)
      if ("error" in c) return blocked(T, def.label, c.error)
      const cat = await deps.category(c.category)
      if (!cat) return blocked(T, c.title, `'${c.category}' 분류가 없습니다 — list_omnis_cards 의 [대괄호] 이름을 쓰세요`)
      title = c.title
      payload = {
        title,
        category: cat.id,
        content: { sections: [{ id: crypto.randomUUID(), type: "text", title: "", body: c.body }] },
        source_refs: ev.messages.map((m) => ({ kind: "message", id: m.id, label: `${m.author} ${dayOf(m.createdAt)}`, at: dayOf(m.createdAt) })),
      }
      changes.push({ label: "분류", before: null, after: cat.name }, { label: "본문", before: null, after: clip(c.body, 400) })
    }
    for (const d of ev.drafts) changes.push({ label: "근거", before: null, after: clip(d.quote ?? "", 120) })
    const narrow = needsWidenOf(evidenceVisibility(ev.drafts), def.visibilityPolicy === "fixed" ? (def.visibilityFixed ?? []) : [])
    return {
      title: T,
      target: `${def.label} · ${title}`,
      changes,
      risk: "제안만 올립니다. 사람이 채택해야 반영됩니다.",
      ...(narrow ? { warning: "근거가 일부 구성원만 보는 방에서 나왔습니다 — 그 방 사람에게만 제안이 보입니다" } : {}),
      run: async () => {
        // 자동 승인을 부르지 않는다 — 채택은 사람만
        const row = await deps.create({
          typeKey: def.key, op: "create", title, reason: clip(str(args.reason) || `${caller.name} 님이 올린 제안`, 260),
          payload, trigger: PROPOSE_TRIGGER, triggerRef: `user:${caller.userId}`, evidence: ev.drafts,
        })
        return { ok: true, id: row.id, text: `제안을 올렸습니다 — 확인 대기 · proposal=${row.id}` }
      },
    }
  }

export const OBJECT_WRITE_PLANNERS: Record<"propose_object" | "run_action", Planner> = { propose_object: planPropose(), run_action: planRunAction() }
