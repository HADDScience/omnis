"use client"

import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { useRouter } from "next/navigation"
import { useForm } from "react-hook-form"
import { zodResolver } from "@hookform/resolvers/zod"
import { z } from "zod"
import { HugeiconsIcon } from "@hugeicons/react"
import {
  AiMagicIcon,
  Task01Icon,
  Cancel01Icon,
  CheckmarkCircle02Icon,
  PlusSignIcon,
} from "@hugeicons/core-free-icons"
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { Textarea } from "@/components/ui/textarea"
import { Button } from "@/components/ui/button"
import { Avatar, AvatarFallback } from "@/components/ui/avatar"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { Spinner } from "@/components/ui/spinner"
import { PriorityRating } from "@/components/ui/priority-rating"
import { toast } from "sonner"
import { format } from "date-fns"
import { parseSlashTask, resolveDeadline } from "./slash-command-parser"
import { PrioritySchema, type TaskAiDraft } from "@/lib/schemas/task-ai"
import { matchUserByName } from "@/lib/name-match"
import { apiUrl } from "@/lib/base-path"
import { SeriesRounds } from "@/components/tasks/series-rounds"
import { roundsProblem, SERIES_FREQ_LABEL, type SeriesPlan, type TaskPlan } from "@/lib/task-series"

interface TaskCmdModalV2Props {
  open: boolean
  rawCommand: string
  onClose: () => void
  /** 지시한 방 — 지시 글과 카드가 이 방에 올라간다. 업무 탭처럼 방이 없으면 업무방 */
  roomId?: string
  /** 그 방 참여자 — 담당자 칩에서 먼저 보인다 */
  memberIds?: string[]
  /** 「업무 지시」 폼에서 온 여러 담당 · 반복 — `/업무 …` 를 직접 쓴 것에는 없다 */
  plan?: TaskPlan
}

interface UserOption {
  id: string
  name: string
}

interface ProjectOption {
  id: string
  name: string
  product: { id: string; name: string; color: string } | null
}

interface ProductOption {
  id: string
  name: string
  color: string
}

/** 프로젝트 Select에서 "신규 프로젝트 생성"을 의미하는 sentinel 값 */
const NEW_PROJECT_VALUE = "__new__"
/** 제품 Select에서 "신규 제품 생성"을 의미하는 sentinel 값 */
const NEW_PRODUCT_VALUE = "__new_product__"

/** 폼 스키마 — TaskAiDraft 기반 + 사용자 입력 필수 필드 */
const TaskFormSchema = z
  .object({
    name: z.string().min(1, "제목을 입력하세요").max(120),
    ownerIds: z.array(z.string()).min(1, "담당자를 한 명 이상 선택하세요"),
    projectId: z.string().nullable(),
    productId: z.string().nullable(),
    priority: PrioritySchema,
    deadline: z.string().nullable(), // YYYY-MM-DD
    background: z.string(),
    checklist: z.array(z.string()),
    // 신규 프로젝트 생성 시에만 사용 (projectId === NEW_PROJECT_VALUE)
    newProjectName: z.string(),
    newProjectPurpose: z.string(),
    newProjectGoal: z.string(),
    // 신규 제품 생성 시에만 사용 (productId === NEW_PRODUCT_VALUE)
    newProductName: z.string(),
  })
  .refine(
    (v) => v.projectId !== NEW_PROJECT_VALUE || v.newProjectName.trim().length > 0,
    { message: "프로젝트명을 입력하세요", path: ["newProjectName"] },
  )
  .refine(
    (v) => v.productId !== NEW_PRODUCT_VALUE || v.newProductName.trim().length > 0,
    { message: "제품명을 입력하세요", path: ["newProductName"] },
  )
type TaskFormValues = z.infer<typeof TaskFormSchema>

const PRIORITY_LABEL: Record<z.infer<typeof PrioritySchema>, string> = {
  LOW: "낮음",
  NORMAL: "보통",
  HIGH: "높음",
}

/** /api/ai/structure-task · /api/ai/revise-task-draft 응답. 두 경로가 같은 모양을 돌려준다. */
type AiDraftResponse = TaskAiDraft & { _fallback?: boolean; message?: string }

export function TaskCmdModalV2({ open, rawCommand, onClose, roomId, memberIds, plan }: TaskCmdModalV2Props) {
  const router = useRouter()
  const parsed = useMemo(() => parseSlashTask(rawCommand), [rawCommand])

  const [users, setUsers] = useState<UserOption[]>([])
  const [projects, setProjects] = useState<ProjectOption[]>([])
  const [products, setProducts] = useState<ProductOption[]>([])
  const [aiLoading, setAiLoading] = useState(false)
  // 이번에 연 명령의 옵션 · @멘션 초기값이 폼에 들어갔는지. 모달을 다시 열면 직전 목록 · 값이 잠깐 남아 있어
  // 그 사이 누른 담당자 칩이 곧이어 들어온 초기값에 되돌려졌다(2026-09-15 시나리오 녹화에서 재현).
  const [readyCommand, setReadyCommand] = useState<string | null>(null)
  const optionsReady = open && readyCommand === rawCommand
  const close = useCallback(() => {
    setReadyCommand(null)
    onClose()
  }, [onClose])
  const [revisePrompt, setRevisePrompt] = useState("")
  const [revising, setRevising] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  // 「참여자만」 — 카드 · 업무방 대화 · 첨부를 지시자 · 담당자만 본다(Task.visibility MEMBERS). 만들 때만 고른다
  const [membersOnly, setMembersOnly] = useState(false)
  // 반복 — 담당 · 마감은 회차마다 있어 아래 두 칸 대신 회차 목록으로 고친다
  const [series, setSeries] = useState<SeriesPlan | null>(null)
  const seriesBad = series ? roundsProblem(series.rounds) : null
  const [glowFields, setGlowFields] = useState<Set<string>>(new Set())
  const glowTimer = useRef<ReturnType<typeof setTimeout> | null>(null)

  /** 자동 채워진 필드 테두리를 잠깐 빛나게 한다 */
  const flashGlow = useCallback((fields: string[]) => {
    if (fields.length === 0) return
    if (glowTimer.current) clearTimeout(glowTimer.current)
    setGlowFields(new Set(fields))
    glowTimer.current = setTimeout(() => setGlowFields(new Set()), 1700)
  }, [])

  /**
   * 프로젝트·제품 목록을 다시 가져온다.
   * 모달을 열 때 한 번만 읽으면, 열어둔 사이 남이 만든 프로젝트가 목록에 없어
   * 같은 프로젝트를 또 만들게 된다(인수인계 §5-B-3). 드롭다운을 열 때마다 갱신한다.
   */
  const refreshOptions = useCallback(async () => {
    try {
      const [projectList, productList] = await Promise.all([
        fetch(apiUrl("/api/projects")).then((r) => (r.ok ? r.json() : null)),
        fetch(apiUrl("/api/products")).then((r) => (r.ok ? r.json() : null)),
      ])
      if (projectList) setProjects(projectList)
      if (productList) setProducts(productList)
    } catch {
      // 갱신 실패는 조용히 넘긴다 — 직전 목록으로도 작업을 이어갈 수 있다
    }
  }, [])

  const form = useForm<TaskFormValues>({
    resolver: zodResolver(TaskFormSchema),
    defaultValues: {
      name: "",
      ownerIds: [],
      projectId: null,
      productId: null,
      priority: "NORMAL",
      deadline: null,
      background: "",
      checklist: [],
      newProjectName: "",
      newProjectPurpose: "",
      newProjectGoal: "",
      newProductName: "",
    },
  })
  const {
    register,
    handleSubmit,
    setValue,
    watch,
    reset,
    formState: { errors, dirtyFields },
  } = form
  const checklist = watch("checklist")
  const projectId = watch("projectId")
  const productId = watch("productId")
  const priority = watch("priority")
  const ownerIds = watch("ownerIds")

  // 모달 열림 시: 옵션 로딩 + 슬래시 파싱 결과로 초기화
  useEffect(() => {
    if (!open) return
    let cancelled = false
    Promise.all([
      fetch(apiUrl("/api/users")).then((r) => (r.ok ? r.json() : [])),
      fetch(apiUrl("/api/projects")).then((r) => (r.ok ? r.json() : [])),
      fetch(apiUrl("/api/products")).then((r) => (r.ok ? r.json() : [])),
    ])
      .then(([userList, projectList, productList]) => {
        if (cancelled) return
        setUsers(userList)
        setProjects(projectList)
        setProducts(productList)
        // 슬래시 파싱 결과로 초기화 (이름 → id 매핑)
        // "@우창" · "@우창님" 도 잡는다 — 카톡 멘션과 동작이 다르면 사용자는 멘션을 안 쓴다.
        const ownerByName = matchUserByName<UserOption>(parsed?.ownerName, userList)
        const projectByName = parsed?.projectName
          ? projectList.find((p: ProjectOption) => p.name === parsed.projectName)
          : null
        setMembersOnly(false)
        setSeries(plan?.series ?? null)
        const planOwners = (plan?.ownerIds ?? []).filter((id) => (userList as UserOption[]).some((u) => u.id === id))
        reset({
          name: plan?.title || (parsed?.title ?? ""),
          ownerIds: planOwners.length ? planOwners : ownerByName ? [ownerByName.id] : [],
          projectId: projectByName?.id ?? null,
          productId: projectByName?.product?.id ?? null,
          priority: "NORMAL",
          deadline: parsed?.deadline
            ? format(parsed.deadline, "yyyy-MM-dd")
            : null,
          background: "",
          checklist: [],
          newProjectName: "",
          newProjectPurpose: "",
          newProjectGoal: "",
          newProductName: "",
        })
        // 슬래시 명령에서 자동 추출된 필드 글로우
        const preFilled: string[] = []
        if (parsed?.title) preFilled.push("name")
        if (ownerByName) preFilled.push("ownerIds")
        if (projectByName) preFilled.push("projectId")
        if (parsed?.deadline) preFilled.push("deadline")
        flashGlow(preFilled)
        setReadyCommand(rawCommand)
      })
      .catch(() => {
        toast.error("옵션 로딩 실패")
      })
    return () => {
      cancelled = true
    }
  }, [open, parsed, plan, reset, flashGlow, rawCommand])

  // 담당자가 비어 있으면 모달의 첫 포커스를 담당자에 둔다.
  // 안내 문구도 필수 표시도 아니고, 커서가 이미 그 자리에 있는 것뿐이다.
  useEffect(() => {
    if (!open || ownerIds.length > 0 || users.length === 0) return
    const t = setTimeout(() => document.getElementById("task-owner-trigger")?.focus(), 80)
    return () => clearTimeout(t)
  }, [open, ownerIds.length, users.length])

  /**
   * AI가 준 초안을 폼에 적용한다.
   *
   * `overwrite`가 두 흐름을 가른다:
   *  - 자동완성(false): 사용자가 이미 손댄 필드는 건드리지 않는다(R11).
   *  - 말로 고치기(true): 사용자가 바로 그 값을 바꿔 달라고 한 것이므로 덮어쓴다.
   */
  const applyDraft = useCallback(
    (ai: AiDraftResponse, overwrite: boolean) => {
      const filled: string[] = []
      const may = (field: keyof TaskFormValues) => overwrite || !dirtyFields[field]

      if (may("name") && ai.name) {
        setValue("name", ai.name, { shouldDirty: false })
        filled.push("name")
      }
      if (may("background") && ai.background) {
        setValue("background", ai.background, { shouldDirty: false })
        filled.push("background")
      }
      if (may("priority") && ai.priority) {
        setValue("priority", ai.priority, { shouldDirty: false })
        filled.push("priority")
      }
      if (!series && may("ownerIds") && ai.ownerHints.length > 0) {
        // 존칭("우창님")·약칭("우창")도 흡수해 팀원과 매칭
        // 여러 명을 지목한 지시("인턴들 각자 ~")면 모두 채운다
        const found = (ai.ownerHints as string[])
          .map((hint: string) => matchUserByName(hint, users))
          .filter((u: UserOption | null | undefined): u is UserOption => !!u)
        if (found.length > 0) {
          setValue("ownerIds", found.map((u: UserOption) => u.id), { shouldDirty: false })
          filled.push("ownerIds")
        }
      }
      if (may("projectId")) {
        if (ai.newProject) {
          // AI가 신규 프로젝트 생성을 제안 → 신규 프로젝트 모드 전환 + 필드 채움
          setValue("projectId", NEW_PROJECT_VALUE, { shouldDirty: false })
          setValue("newProjectName", ai.newProject.name ?? "", { shouldDirty: false })
          setValue("newProjectPurpose", ai.newProject.purpose ?? "", { shouldDirty: false })
          setValue("newProjectGoal", ai.newProject.goal ?? "", { shouldDirty: false })
          filled.push("projectId")
        } else if (ai.projectId) {
          setValue("projectId", ai.projectId, { shouldDirty: false })
          filled.push("projectId")
        }
      }
      if (may("productId")) {
        if (ai.newProduct?.name) {
          // AI가 신규 제품 생성을 제안 → 신규 제품 모드 전환 + 제품명 채움
          setValue("productId", NEW_PRODUCT_VALUE, { shouldDirty: false })
          setValue("newProductName", ai.newProduct.name, { shouldDirty: false })
          filled.push("productId")
        } else if (ai.productId) {
          setValue("productId", ai.productId, { shouldDirty: false })
          filled.push("productId")
        } else if (ai.newProject?.productId) {
          // 신규 프로젝트가 기존 제품을 참조한 경우 그 제품을 업무 제품으로 사용
          setValue("productId", ai.newProject.productId, { shouldDirty: false })
          filled.push("productId")
        }
      }
      if (!series && may("deadline") && ai.deadlineHint) {
        // ISO(YYYY-MM-DD)면 그대로, 한국어 상대표현이면 날짜로 변환
        let ymd: string | null = null
        if (/^\d{4}-\d{2}-\d{2}$/.test(ai.deadlineHint)) {
          ymd = ai.deadlineHint
        } else {
          const resolved = resolveDeadline(ai.deadlineHint)
          if (resolved) ymd = format(resolved, "yyyy-MM-dd")
        }
        if (ymd) {
          setValue("deadline", ymd, { shouldDirty: false })
          filled.push("deadline")
        }
      }
      if (may("checklist") && Array.isArray(ai.checklist) && ai.checklist.length > 0) {
        setValue("checklist", ai.checklist, { shouldDirty: false })
        filled.push("checklist")
      }
      flashGlow(filled)
      return filled
    },
    [dirtyFields, setValue, users, flashGlow, series]
  )

  async function runAi() {
    setAiLoading(true)
    try {
      const res = await fetch(apiUrl("/api/ai/structure-task"), {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ rawMessage: rawCommand }),
      })
      if (!res.ok) throw new Error("AI 호출 실패")
      const ai: AiDraftResponse = await res.json()
      applyDraft(ai, false)
      if (ai._fallback && ai.message) toast.info(ai.message)
      else toast.success("AI 자동완성 완료")
    } catch {
      toast.error("AI 자동완성 실패")
    } finally {
      setAiLoading(false)
    }
  }

  /**
   * 말로 고치기 — "담당자는 혜린님으로, 마감 다음주"처럼 적으면 AI가 초안을 손본다.
   * 지시가 닿은 필드는 사용자가 이미 손댔더라도 덮는다. 바꿔 달라고 한 것이 그 값이기 때문이다.
   */
  async function runRevise() {
    const instruction = revisePrompt.trim()
    if (!instruction || revising) return
    setRevising(true)
    try {
      const v = form.getValues()
      const res = await fetch(apiUrl("/api/ai/revise-task-draft"), {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          source: rawCommand,
          instruction,
          // AI는 UUID를 알아볼 수 없으므로 사람이 읽는 이름으로 넘긴다
          current: {
            name: v.name ?? "",
            background: v.background ?? "",
            checklist: (v.checklist ?? []).filter((c) => c.trim() !== ""),
            ownerName: users.filter((u) => v.ownerIds.includes(u.id)).map((u) => u.name).join(", ") || null,
            deadline: v.deadline ?? null,
            projectName:
              v.projectId === NEW_PROJECT_VALUE
                ? v.newProjectName || null
                : (projects.find((p) => p.id === v.projectId)?.name ?? null),
            productName:
              v.productId === NEW_PRODUCT_VALUE
                ? v.newProductName || null
                : (products.find((p) => p.id === v.productId)?.name ?? null),
            priority: v.priority,
          },
        }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) {
        toast.error(data.error ?? "말로 고치기에 실패했습니다")
        return
      }
      const changed = applyDraft(data as AiDraftResponse, true)
      setRevisePrompt("")
      toast.success(changed.length > 0 ? `${changed.length}개 항목을 고쳤습니다` : "바뀐 항목이 없습니다")
    } catch {
      toast.error("말로 고치기에 실패했습니다")
    } finally {
      setRevising(false)
    }
  }

  async function onSubmit(values: TaskFormValues) {
    setSubmitting(true)
    try {
      const owners = users.filter((u) => values.ownerIds.includes(u.id))
      const isNewProject = values.projectId === NEW_PROJECT_VALUE
      const isNewProduct = values.productId === NEW_PRODUCT_VALUE

      // 제품·프로젝트·업무를 한 번에 보낸다.
      // 예전에는 /api/products → /api/projects → /api/tasks 를 차례로 호출해서,
      // 마지막 업무 생성이 실패하면 앞서 만든 제품·프로젝트가 주인 없이 남았다(§5-B-2).
      const res = await fetch(apiUrl("/api/tasks"), {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          name: values.name,
          ownerNames: owners.map((u) => u.name),
          deadlineLabel: values.deadline,
          projectId: isNewProject ? null : (values.projectId ?? null),
          productId: isNewProduct ? null : (values.productId ?? null),
          newProduct: isNewProduct ? { name: values.newProductName.trim() } : undefined,
          newProject: isNewProject
            ? {
                name: values.newProjectName,
                purpose: values.newProjectPurpose,
                goal: values.newProjectGoal,
              }
            : undefined,
          priority: values.priority,
          participants: [],
          instruction: values.background,
          checklist: values.checklist.filter((c) => c.trim() !== ""),
          rawCommand,
          // 규칙: #전체 게시는 v0 잔재로 폐기. 항상 채팅에 게시 (postToChat=true) — 지시한 방, 방이 없으면 업무방
          postToChat: true,
          roomId,
          series: series ?? undefined,
          visibility: membersOnly ? "MEMBERS" : "PUBLIC",
        }),
      })
      if (!res.ok) {
        const why = (await res.json().catch(() => null)) as { error?: string } | null
        toast.error(why?.error ?? "업무 생성 실패")
        return
      }

      // 서버가 실제로 만든 것만 알린다 — 같은 이름이 이미 있으면 새로 만들지 않고 이어붙인다.
      const created = (await res.json().catch(() => null)) as
        | { _postedIn?: "origin" | "task" | null; _created?: { product?: { name: string; reused: boolean } | null; project?: { name: string; reused: boolean } | null } }
        | null
      const madeNew = [
        created?._created?.project?.reused === false && "프로젝트",
        created?._created?.product?.reused === false && "제품",
      ].filter(Boolean)
      const reusedProject =
        created?._created?.project?.reused === true ? created._created.project.name : null

      if (reusedProject) {
        toast.success(`업무 생성 완료 · 기존 '${reusedProject}' 프로젝트에 연결했습니다`)
      } else if (madeNew.length > 0) {
        toast.success(`신규 ${madeNew.join("·")}와 업무 생성 완료`)
      } else {
        toast.success("업무 생성 완료")
      }
      // 「참여자만」 업무는 다른 사람이 있는 방에 올리지 않는다(lib/task-origin.ts) — 방에 카드가 없는 까닭을 알린다
      if (roomId && created?._postedIn === "task") toast.info("참여자만 보는 업무라 업무방에 올렸습니다")
      close()
      router.refresh()
    } catch {
      toast.error("업무 생성 실패")
    } finally {
      setSubmitting(false)
    }
  }

  function addChecklistItem() {
    setValue("checklist", [...(checklist ?? []), ""], { shouldDirty: true })
  }
  function updateChecklistItem(i: number, value: string) {
    setValue(
      "checklist",
      (checklist ?? []).map((v, idx) => (idx === i ? value : v)),
      { shouldDirty: true },
    )
  }
  function removeChecklistItem(i: number) {
    setValue(
      "checklist",
      (checklist ?? []).filter((_, idx) => idx !== i),
      { shouldDirty: true },
    )
  }

  const selectedProject = projects.find((p) => p.id === projectId)

  return (
    <Dialog open={open} onOpenChange={(o) => !o && close()}>
      <DialogContent className="grid max-h-[min(85vh,720px)] w-full max-w-[min(640px,calc(var(--app-vw)-2rem))] grid-rows-[auto_1fr_auto] gap-0 p-0 sm:max-w-[640px]">
        <DialogHeader className="border-b px-5 py-3.5">
          <DialogTitle className="flex items-center gap-2 text-[14px] font-semibold">
            <HugeiconsIcon icon={Task01Icon} size={14} className="text-primary" />
            업무 등록
          </DialogTitle>
          <DialogDescription className="text-[11px] text-muted-foreground">
            확인 후 채팅에 자동 게시됩니다.
          </DialogDescription>
        </DialogHeader>

        <form
          id="task-cmd-modal-v2-form"
          onSubmit={handleSubmit(onSubmit)}
          className="min-h-0 overflow-y-auto"
        >
          <div className="px-5 pt-4">
            <div className="rounded-md bg-muted px-3 py-2 font-mono text-[12px] text-muted-foreground">
              {rawCommand}
            </div>
          </div>

          {aiLoading && <AiDraftProgress />}

          <div
            aria-busy={aiLoading}
            className={`grid grid-cols-1 gap-4 px-5 py-4 transition-opacity sm:grid-cols-2 ${aiLoading ? AI_FILLING : ""}`}
          >
            {/*
              담당자가 첫 자리다(인수인계 §4-2 순서).
              실측상 지시의 68%가 담당자 미정으로 흘렀다 — 제목부터 쓰게 하면 담당자는 마지막에 밀리고,
              마지막에 밀린 항목은 비워진 채 제출된다. 첫 동작이 사람 선택이면 미정이 구조적으로 생기지 않는다.
            */}
            {series && (
              <div className="sm:col-span-2" data-task-series-plan>
                <span className="mb-1.5 block text-[11px] font-semibold text-muted-foreground">
                  {SERIES_FREQ_LABEL[series.freq]} 반복 {series.rounds.length}회
                </span>
                <SeriesRounds
                  rounds={series.rounds.map((r, i) => ({ seq: i + 1, ...r }))}
                  users={roomFirst(users, memberIds)}
                  single={series.rotate || series.rounds.every((r) => r.assigneeIds.length === 1)}
                  onChange={(seq, change) => setSeries((s) => s && { ...s, rounds: s.rounds.map((r, i) => (i === seq - 1 ? { ...r, ...change } : r)) })}
                />
                {seriesBad && <p role="alert" className="mt-1 text-[11px] text-destructive">{seriesBad}</p>}
              </div>
            )}

            <div className={series ? "hidden" : "sm:col-span-2"}>
              <label className="mb-1.5 block text-[11px] font-semibold text-muted-foreground">
                담당자 <span className="text-destructive">*</span>
              </label>
              {/* 담당자는 여러 명일 수 있다. 인원이 10명 안쪽이라 칩 토글이
                  드롭다운보다 빠르고, 지금 누가 걸려 있는지 한눈에 보인다. */}
              <div
                id="task-owner-trigger"
                role="group"
                tabIndex={-1}
                aria-label="담당자 선택"
                className={`flex flex-wrap gap-1.5 rounded-md border p-2 ${
                  errors.ownerIds ? "border-destructive" : "border-input"
                } ${glowFields.has("ownerIds") ? "ai-fill-glow" : ""}`}
              >
                {!optionsReady ? (
                  // 초기값이 들어오기 전에는 누를 수 있는 칩을 두지 않는다 — 누른 값이 되돌려지지 않게
                  [0, 1, 2, 3].map((i) => (
                    <span key={i} aria-hidden className="h-11 w-24 animate-pulse rounded-full border border-input bg-muted/60" />
                  ))
                ) : roomFirst(users, memberIds).map((u) => {
                  const on = ownerIds.includes(u.id)
                  return (
                    <button
                      key={u.id}
                      type="button"
                      aria-pressed={on}
                      onClick={() =>
                        setValue(
                          "ownerIds",
                          on ? ownerIds.filter((id) => id !== u.id) : [...ownerIds, u.id],
                          { shouldDirty: true },
                        )
                      }
                      className={`inline-flex min-h-11 items-center gap-1.5 rounded-full border px-2.5 text-[12.5px] transition-colors ${
                        on
                          ? "border-primary bg-primary text-primary-foreground"
                          : "border-input bg-background hover:bg-muted"
                      }`}
                    >
                      <Avatar className="h-5 w-5">
                        <AvatarFallback className="text-[9px]">{u.name.charAt(0)}</AvatarFallback>
                      </Avatar>
                      {u.name}
                    </button>
                  )
                })}
              </div>
              {errors.ownerIds && (
                <p className="mt-1 text-[11px] text-destructive">{errors.ownerIds.message}</p>
              )}
            </div>

            <div>
              <label htmlFor="task-name" className="mb-1.5 block text-[11px] font-semibold text-muted-foreground">
                제목 <span className="text-destructive">*</span>
              </label>
              <Input
                id="task-name"
                {...register("name")}
                placeholder="업무 한 줄 요약"
                className={`h-9 text-[13px] ${errors.name ? "border-destructive" : ""} ${glowFields.has("name") ? "ai-fill-glow" : ""}`}
                autoComplete="off"
              />
              {errors.name && (
                <p className="mt-1 text-[11px] text-destructive">{errors.name.message}</p>
              )}
            </div>

            <div className={series ? "hidden" : undefined}>
              <label htmlFor="task-deadline" className="mb-1.5 block text-[11px] font-semibold text-muted-foreground">
                마감일
              </label>
              <Input
                id="task-deadline"
                type="date"
                {...register("deadline")}
                className={`h-9 text-[13px] ${glowFields.has("deadline") ? "ai-fill-glow" : ""}`}
              />
            </div>

            <div className="sm:col-span-2">
              <label className="mb-1.5 block text-[11px] font-semibold text-muted-foreground">
                프로젝트 (제품 자동 매핑)
              </label>
              <Select
                value={projectId ?? "none"}
                onOpenChange={(isOpen) => {
                  if (isOpen) void refreshOptions()
                }}
                onValueChange={(v) => {
                  const next = !v || v === "none" ? null : v
                  setValue("projectId", next, { shouldDirty: true })
                  // 기존 프로젝트 선택 시 제품을 그 프로젝트의 제품으로 자동 매핑
                  if (next && next !== NEW_PROJECT_VALUE) {
                    const proj = projects.find((p) => p.id === next)
                    setValue("productId", proj?.product?.id ?? null, { shouldDirty: true })
                  }
                }}
              >
                <SelectTrigger className={`h-9 w-full text-[13px] ${glowFields.has("projectId") ? "ai-fill-glow" : ""}`}>
                  <SelectValue placeholder="프로젝트 없음">
                    {projectId === NEW_PROJECT_VALUE ? (
                      <span className="font-medium text-primary">+ 신규 프로젝트 생성</span>
                    ) : selectedProject ? (
                      <span>
                        {selectedProject.product ? (
                          <span className="text-muted-foreground">
                            {selectedProject.product.name} /{" "}
                          </span>
                        ) : null}
                        {selectedProject.name}
                      </span>
                    ) : (
                      "프로젝트 없음"
                    )}
                  </SelectValue>
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="none" label="프로젝트 없음" className="text-[13px]">
                    프로젝트 없음
                  </SelectItem>
                  <SelectItem
                    value={NEW_PROJECT_VALUE}
                    label="+ 신규 프로젝트 생성"
                    className="text-[13px]"
                  >
                    <span className="inline-flex items-center gap-1 font-medium text-primary">
                      <HugeiconsIcon icon={PlusSignIcon} size={12} />
                      신규 프로젝트 생성
                    </span>
                  </SelectItem>
                  {projects.map((p) => (
                    <SelectItem
                      key={p.id}
                      value={p.id}
                      label={p.product ? `${p.product.name} / ${p.name}` : p.name}
                      className="text-[13px]"
                    >
                      {p.product ? (
                        <span className="text-muted-foreground">{p.product.name} / </span>
                      ) : null}
                      {p.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>

              {projectId === NEW_PROJECT_VALUE && (
                <div className="mt-2 flex flex-col gap-2.5 rounded-md border border-dashed border-primary/40 bg-primary/[0.03] p-3">
                  <p className="text-[11px] font-semibold text-primary">신규 프로젝트 정보</p>

                  <div>
                    <label
                      htmlFor="new-project-name"
                      className="mb-1 block text-[11px] font-medium text-muted-foreground"
                    >
                      프로젝트명 <span className="text-destructive">*</span>
                    </label>
                    <Input
                      id="new-project-name"
                      {...register("newProjectName")}
                      placeholder="예: 전사 자원관리 시스템 구축"
                      className={`h-8 text-[12.5px] ${errors.newProjectName ? "border-destructive" : ""}`}
                      autoComplete="off"
                    />
                    {errors.newProjectName && (
                      <p className="mt-1 text-[11px] text-destructive">
                        {errors.newProjectName.message}
                      </p>
                    )}
                  </div>

                  <div>
                    <label
                      htmlFor="new-project-purpose"
                      className="mb-1 block text-[11px] font-medium text-muted-foreground"
                    >
                      목적
                    </label>
                    <Textarea
                      id="new-project-purpose"
                      {...register("newProjectPurpose")}
                      placeholder="이 프로젝트를 왜 하는지 (1-2문장)"
                      className="min-h-[52px] text-[12.5px] leading-relaxed"
                    />
                  </div>

                  <div>
                    <label
                      htmlFor="new-project-goal"
                      className="mb-1 block text-[11px] font-medium text-muted-foreground"
                    >
                      목표
                    </label>
                    <Input
                      id="new-project-goal"
                      {...register("newProjectGoal")}
                      placeholder="달성하려는 결과 한 줄"
                      className="h-8 text-[12.5px]"
                      autoComplete="off"
                    />
                  </div>
                </div>
              )}
            </div>

            <div>
              <label className="mb-1.5 block text-[11px] font-semibold text-muted-foreground">
                제품
              </label>
              <Select
                value={productId ?? "none"}
                onOpenChange={(isOpen) => {
                  if (isOpen) void refreshOptions()
                }}
                onValueChange={(v) =>
                  setValue("productId", !v || v === "none" ? null : v, { shouldDirty: true })
                }
              >
                <SelectTrigger className={`h-9 w-full text-[13px] ${glowFields.has("productId") ? "ai-fill-glow" : ""}`}>
                  <SelectValue placeholder="제품 없음">
                    {productId === NEW_PRODUCT_VALUE ? (
                      <span className="font-medium text-primary">+ 신규 제품 생성</span>
                    ) : productId ? (
                      products.find((p) => p.id === productId)?.name ?? "제품 없음"
                    ) : (
                      "제품 없음"
                    )}
                  </SelectValue>
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="none" label="제품 없음" className="text-[13px]">
                    제품 없음
                  </SelectItem>
                  <SelectItem
                    value={NEW_PRODUCT_VALUE}
                    label="+ 신규 제품 생성"
                    className="text-[13px]"
                  >
                    <span className="inline-flex items-center gap-1 font-medium text-primary">
                      <HugeiconsIcon icon={PlusSignIcon} size={12} />
                      신규 제품 생성
                    </span>
                  </SelectItem>
                  {products.map((p) => (
                    <SelectItem key={p.id} value={p.id} label={p.name} className="text-[13px]">
                      {p.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {productId === NEW_PRODUCT_VALUE && (
                <div className="mt-2">
                  <Input
                    {...register("newProductName")}
                    aria-label="신규 제품명"
                    placeholder="신규 제품명 (예: 비보젤)"
                    className={`h-8 text-[12.5px] ${errors.newProductName ? "border-destructive" : ""}`}
                    autoComplete="off"
                  />
                  {errors.newProductName && (
                    <p className="mt-1 text-[11px] text-destructive">
                      {errors.newProductName.message}
                    </p>
                  )}
                </div>
              )}
            </div>

            <div>
              <label className="mb-1.5 block text-[11px] font-semibold text-muted-foreground">
                우선순위
              </label>
              <div className={`flex h-9 items-center gap-2 rounded-md border bg-background px-3 ${glowFields.has("priority") ? "ai-fill-glow" : ""}`}>
                <PriorityRating
                  value={priority ?? "NORMAL"}
                  onChange={(v) => setValue("priority", v as z.infer<typeof PrioritySchema>, { shouldDirty: true })}
                  size={18}
                />
                <span className="text-[12px] text-muted-foreground">
                  {PRIORITY_LABEL[priority ?? "NORMAL"]}
                </span>
              </div>
            </div>
          </div>

          <div className="px-5 pb-3">
            <label className="flex cursor-pointer items-start gap-2 text-[12px]">
              <input
                type="checkbox"
                className="mt-0.5 h-4 w-4 accent-primary"
                checked={membersOnly}
                onChange={(e) => setMembersOnly(e.target.checked)}
                data-testid="task-members-only"
              />
              <span>
                <span className="font-semibold">참여자만</span>
                <span className="ml-1 text-muted-foreground">
                  지시자와 담당자만 업무 카드 · 업무방 대화 · 첨부 파일을 봅니다. 만든 뒤에는 바꿀 수 없어요.
                </span>
              </span>
            </label>
          </div>

          <div aria-busy={aiLoading} className={`px-5 pb-4 transition-opacity ${aiLoading ? AI_FILLING : ""}`}>
            <label htmlFor="task-background" className="mb-1.5 block text-[11px] font-semibold text-muted-foreground">
              배경 / 지시사항
            </label>
            <Textarea
              id="task-background"
              {...register("background")}
              placeholder="배경, 주의사항, 참고 문서 등을 적어주세요."
              className={`min-h-[88px] text-[12.5px] leading-relaxed ${glowFields.has("background") ? "ai-fill-glow" : ""}`}
            />
          </div>

          <div aria-busy={aiLoading} className={`px-5 pb-4 transition-opacity ${aiLoading ? AI_FILLING : ""}`}>
            <div className="mb-1.5 flex items-baseline justify-between">
              <label className="text-[11px] font-semibold text-muted-foreground">
                체크리스트 ({(checklist ?? []).filter((c) => c.trim() !== "").length}개)
              </label>
            </div>
            <div className={`flex flex-col gap-1.5 rounded-md ${glowFields.has("checklist") ? "ai-fill-glow" : ""}`}>
              {(checklist ?? []).map((item, i) => (
                <div
                  key={i}
                  className="flex items-center gap-2 rounded-md border bg-card px-2 py-1"
                >
                  <span aria-hidden className="h-3 w-3 shrink-0 rounded-sm border" />
                  <Input
                    value={item}
                    onChange={(e) => updateChecklistItem(i, e.target.value)}
                    placeholder="체크리스트 항목"
                    className="h-7 border-none bg-transparent px-1 text-[12.5px] shadow-none focus-visible:ring-0"
                  />
                  <button
                    type="button"
                    onClick={() => removeChecklistItem(i)}
                    aria-label="항목 삭제"
                    className="rounded p-1 text-muted-foreground transition-colors hover:text-destructive"
                  >
                    <HugeiconsIcon icon={Cancel01Icon} size={12} />
                  </button>
                </div>
              ))}
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={addChecklistItem}
                className="h-8 justify-start text-[12px] text-muted-foreground hover:text-foreground"
              >
                <HugeiconsIcon icon={PlusSignIcon} size={12} />
                <span className="ml-1">항목 추가</span>
              </Button>
            </div>
          </div>
        </form>

        <div className="flex flex-col gap-2 border-t bg-muted/40 px-5 py-3">
          {/*
            AI가 채운 값을 필드마다 눌러 고치는 대신 한 줄로 말하게 한다.
            "담당자는 혜린님으로, 마감 다음주" 처럼 여러 항목을 한 번에 고칠 수 있다.
          */}
          <div className="flex items-center gap-2">
            <Input
              value={revisePrompt}
              onChange={(e) => setRevisePrompt(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault()
                  runRevise()
                }
              }}
              placeholder="말로 고치기 — 예: 담당자 혜린님으로, 마감 다음주"
              aria-label="말로 고치기"
              className="h-8 flex-1 text-[12.5px]"
              disabled={revising}
            />
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={runRevise}
              disabled={revising || !revisePrompt.trim()}
              className="h-8 shrink-0 gap-1.5 text-xs"
            >
              {revising ? <Spinner className="h-3 w-3" /> : <HugeiconsIcon icon={AiMagicIcon} size={12} />}
              고치기
            </Button>
          </div>

          <div className="flex items-center gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={runAi}
            disabled={aiLoading || !optionsReady}
            className="gap-1.5 ai-rainbow-border"
          >
            {aiLoading ? <Spinner className="h-3 w-3" /> : <HugeiconsIcon icon={AiMagicIcon} size={12} />}
            AI 자동완성
          </Button>
          <div className="flex-1" />
          <Button type="button" variant="ghost" size="sm" onClick={close}>
            취소
          </Button>
          <Button
            type="submit"
            form="task-cmd-modal-v2-form"
            size="sm"
            disabled={submitting || !!seriesBad}
            className="gap-1.5"
            onClick={(e) => {
              // 빨간 에러로 막는 대신 비어 있는 첫 자리로 데려간다.
              if (ownerIds.length === 0) {
                e.preventDefault()
                document.getElementById("task-owner-trigger")?.focus()
              }
            }}
          >
            {submitting ? <Spinner className="h-3 w-3" /> : null}
            {ownerIds.length > 0 ? "업무 등록" : "담당자를 선택하세요"}
          </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  )
}

/** 이 방 참여자를 앞으로 — 나머지 차례는 그대로 */
function roomFirst(users: UserOption[], memberIds?: string[]): UserOption[] {
  if (!memberIds?.length) return users
  return [...users.filter((u) => memberIds.includes(u.id)), ...users.filter((u) => !memberIds.includes(u.id))]
}

/** AI 가 채우는 동안 칸을 옅게 두고 손대지 못하게 한다 — 채워지면 ai-fill-glow 로 어디가 바뀌었는지 보인다 */
const AI_FILLING = "pointer-events-none select-none opacity-50"

/**
 * AI 자동완성 진행 표시 — 스피너 하나 대신 지금 무엇을 하는지 단계로 보여 준다.
 * 구조화는 한 번의 호출이라 실제 단계 신호가 없다. 실측 2~4초에 맞춰 문구만 넘기고,
 * 마지막 단계는 응답이 올 때까지 머문다(끝났다고 먼저 말하지 않는다).
 */
const AI_DRAFT_STEPS = ["지시 문장을 읽고 있어요", "담당자 · 마감 · 프로젝트를 찾고 있어요", "체크리스트를 정리하고 있어요"]

function AiDraftProgress() {
  const [step, setStep] = useState(0)
  useEffect(() => {
    const timers = [setTimeout(() => setStep(1), 1200), setTimeout(() => setStep(2), 2600)]
    return () => timers.forEach(clearTimeout)
  }, [])

  return (
    <div
      role="status"
      aria-live="polite"
      className="mx-5 mt-3 overflow-hidden rounded-lg border border-primary/25 bg-primary/[0.04] px-3.5 py-3 animate-in fade-in-0 slide-in-from-top-1 duration-200 motion-reduce:animate-none"
    >
      <div className="mb-2 flex items-center gap-1.5 text-[12px] font-semibold text-primary">
        <HugeiconsIcon icon={AiMagicIcon} size={13} aria-hidden />
        AI 가 업무 초안을 만들고 있어요
      </div>
      <ol className="flex flex-col gap-1.5">
        {AI_DRAFT_STEPS.map((label, i) => {
          const state = i < step ? "done" : i === step ? "now" : "next"
          return (
            <li
              key={label}
              className={`flex items-center gap-2 text-[12px] transition-colors ${
                state === "next" ? "text-muted-foreground/60" : state === "now" ? "text-foreground" : "text-muted-foreground"
              }`}
            >
              {state === "done" ? (
                <HugeiconsIcon icon={CheckmarkCircle02Icon} size={14} className="text-primary" aria-hidden />
              ) : state === "now" ? (
                <Spinner className="h-3.5 w-3.5 text-primary" />
              ) : (
                <span aria-hidden className="mx-[3px] h-2 w-2 rounded-full border border-muted-foreground/40" />
              )}
              {label}
            </li>
          )
        })}
      </ol>
      {/* 채워질 자리를 미리 그린다 — 칸 모양의 옅은 막대 */}
      <div aria-hidden className="mt-3 grid grid-cols-3 gap-2">
        {[0, 1, 2].map((i) => (
          <div key={i} className="h-1.5 overflow-hidden rounded-full bg-primary/10">
            <div
              className="h-full w-full origin-left rounded-full bg-primary/40 transition-transform duration-700 ease-out"
              style={{ transform: `scaleX(${i < step ? 1 : i === step ? 0.55 : 0})` }}
            />
          </div>
        ))}
      </div>
    </div>
  )
}
