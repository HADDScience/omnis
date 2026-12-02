// 인증 · 국가과제 도구 실행(defs-grants.ts) — 화면 API 와 같은 서버 함수(lib/grants.ts)를 부른다.
import { prisma } from "@/lib/db"
import { normalizeNasPath } from "@/lib/nas"
import type { Caller } from "@/lib/omnis-mcp"
import {
  createDecisionFromNotice,
  decidedNoticeKeys,
  decisionsForNotices,
  isImportedDecision,
  parseWon,
  removeGrantDecision,
  addCertificationCandidate,
  updateCertification,
  updateGrantDecision,
} from "@/lib/grants"
import { findCertification } from "@/lib/company-tools"
import { readChecklist, readEvidence } from "@/lib/certs"
import type { NoticeAttachment } from "@/lib/grants-import"
import {
  CERT_STAGE_LABEL,
  asCertStage,
  isCertStage,
  parseSeoulMinute,
  seoulMinute,
  GRANT_STAGE_LABEL,
  REGION_GROUPS,
  seoulYmd,
  stageLabel,
  GRANT_STAGES,
  GRANT_STAGE_FIELD_LABEL,
  GRANT_START_STAGE,
  won,
} from "@/lib/grants-labels"
import {
  NOTICE_ORDER,
  noticeWhere,
  readNoticeFilter,
  readStage,
} from "@/lib/grants-query"
import { bonusMatchText, readBonusItems, totalsLabel } from "@/lib/grant-bonus"
import { searchDecisionIds, searchNoticeIds, searchTerms } from "@/lib/grants-search"
import { attLine, attView, bonusEmptyReason } from "@/lib/grant-attachments"
import {
  BONUS_NOTICE_SELECT,
  bonusMatchOf,
  loadOurCerts,
  pickDecisionNotice,
} from "@/lib/grant-bonus-view"
import { blocked, clip, has, str, type Planner } from "./planned"
import type { GrantReadName, GrantWriteName } from "./defs-grants"

const DAY = 86_400_000

const kb = (n: number | null) =>
  n === null
    ? null
    : n >= 1_048_576
      ? `${(n / 1_048_576).toFixed(1)}MB`
      : `${Math.max(1, Math.round(n / 1024))}KB`

/** 첨부 한 줄 — 이름 · 형식 · 크기 · 받는 곳(기업마당은 새 토큰이 필요해 공고 페이지) */
function attachmentText(a: NoticeAttachment): string {
  const meta = [a.type, kb(a.size)].filter(Boolean).join(" · ")
  return `${a.name}${meta ? ` (${meta})` : ""} — ${a.page ?? a.url}`
}

function attachmentsOf(
  links: { export_key?: string }[],
  byKey: Map<string, NoticeAttachment[]>
): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const l of links) {
    for (const a of (l.export_key && byKey.get(l.export_key)) || []) {
      if (seen.has(a.name)) continue
      seen.add(a.name)
      out.push(attachmentText(a))
    }
  }
  return out.slice(0, 8)
}

/** 상태별 칸 — 값이 있는 것만 「 · 선정 통보일 2026-12-01」 처럼 */
function stageFieldsText(r: {
  selectedOn: Date | null
  awardedAmount: bigint | null
  agreementOn: Date | null
  startsOn: Date | null
  endsOn: Date | null
  completedOn: Date | null
}): string {
  const parts: string[] = []
  for (const key of ["selectedOn", "agreementOn", "startsOn", "endsOn", "completedOn"] as const)
    if (r[key]) parts.push(`${GRANT_STAGE_FIELD_LABEL[key]} ${seoulYmd(r[key])}`)
  if (r.awardedAmount !== null) parts.push(`확정 지원금 ${won(r.awardedAmount)}`)
  return parts.map((p) => ` · ${p}`).join("")
}

export async function runGrantRead(
  name: GrantReadName,
  args: Record<string, unknown>
): Promise<{ text: string } | { error: string }> {
  switch (name) {
    case "list_grant_decisions": {
      const stage = readStage(args.stage)
      // 찾는 말 — 화면 검색(lib/grants-search.ts)과 같은 규칙. query 는 옛 이름
      const terms = searchTerms(str(args.q) || str(args.query))
      const found = terms.length ? await searchDecisionIds(terms) : null
      const owner = str(args.owner)
      const days = Number(args.due_within_days)
      const now = new Date()
      const rows = await prisma.grantDecision.findMany({
        where: {
          ...(stage ? { stage } : {}),
          ...(found ? { id: { in: found } } : {}),
          ...(owner ? { owners: { some: { user: { name: owner } } } } : {}),
          ...(Number.isInteger(days) && days > 0
            ? {
                deadline: {
                  gte: now,
                  lt: new Date(now.getTime() + days * DAY),
                },
              }
            : {}),
        },
        orderBy: [
          { deadline: { sort: "asc", nulls: "last" } },
          { title: "asc" },
        ],
        include: {
          owners: { include: { user: { select: { name: true } } } },
          task: { select: { slug: true, name: true } },
          project: { select: { name: true } },
        },
      })
      if (!rows.length) return { text: "조건에 맞는 과제 결정이 없습니다." }
      // 같은 사업 · 다른 회차로 이어진 공고의 첨부를 결정 아래에 같이 보인다
      const linkKeys = rows.flatMap((r) =>
        (
          (Array.isArray(r.noticeLinks) ? r.noticeLinks : []) as {
            relation?: string
            export_key?: string
          }[]
        )
          .filter((l) => l.relation !== "related" && l.export_key)
          .map((l) => l.export_key!)
      )
      const noticeByKey = new Map(
        (
          await prisma.grantNotice.findMany({
            where: {
              externalKey: {
                in: [
                  ...new Set([...linkKeys, ...rows.map((r) => r.externalKey)]),
                ],
              },
            },
            select: { externalKey: true, attachments: true },
          })
        ).map((n) => [
          n.externalKey,
          (Array.isArray(n.attachments)
            ? n.attachments
            : []) as unknown as NoticeAttachment[],
        ])
      )
      const out = [`국가과제 결정 ${rows.length}건`]
      for (const s of GRANT_STAGES) {
        const list = rows.filter((r) => r.stage === s)
        if (!list.length) continue
        out.push("", `# ${GRANT_STAGE_LABEL[s]} ${list.length}`)
        for (const r of list) {
          const links = (Array.isArray(r.noticeLinks) ? r.noticeLinks : []) as {
            relation?: string
            title?: string
            date?: string | null
            export_key?: string
          }[]
          out.push(
            `- ${r.title}` +
              `${r.deadline ? ` · 마감 ${seoulYmd(r.deadline)}` : ""}` +
              `${r.owners.length ? ` · 담당 ${r.owners.map((o) => o.user.name).join("·")}` : ""}` +
              `${r.stageReason ? ` · ${r.stageReason}` : ""}` +
              stageFieldsText(r) +
              `${r.task ? ` · 업무 #${r.task.slug}` : ""}${r.project ? ` · 프로젝트 ${r.project.name}` : ""}` +
              ` · id ${r.id}`
          )
          if (r.note) out.push(`  - 메모: ${clip(r.note, 200)}`)
          if (r.nasFolder)
            out.push(`  - NAS 폴더: ${r.nasFolder} (안의 파일은 browse_nas)`)
          for (const a of attachmentsOf(
            [
              { export_key: r.externalKey },
              ...links.filter((l) => l.relation !== "related"),
            ],
            noticeByKey
          ))
            out.push(`  - 공고 첨부: ${a}`)
          for (const l of links.slice(0, 3))
            out.push(
              `  - 공고(${l.relation ?? "연결"}): ${l.title ?? ""}${l.date ? ` · ${l.date}` : ""}`
            )
        }
      }
      return { text: out.join("\n") }
    }
    case "search_grant_notices": {
      const f = readNoticeFilter({ ...args, query: str(args.q) || str(args.query) })
      const terms = searchTerms(f.query)
      const found = terms.length ? await searchNoticeIds(terms) : null
      const limit = Math.min(Math.max(Number(args.limit) || 30, 1), 100)
      const where = noticeWhere(f, new Date(), found)
      const [total, rows] = await Promise.all([
        prisma.grantNotice.count({ where }),
        prisma.grantNotice.findMany({
          where,
          orderBy: NOTICE_ORDER,
          take: limit,
        }),
      ])
      if (!rows.length) return { text: "조건에 맞는 공고가 없습니다." }
      const decided = await decisionsForNotices(rows.map((r) => r.externalKey))
      const verdictOf = (r: (typeof rows)[number]) =>
        f.profile === "corp" ? r.verdictCorp : r.verdictSole
      const reasonsOf = (r: (typeof rows)[number]) =>
        ((f.profile === "corp" ? r.reasonsCorp : r.reasonsSole) ?? []) as {
          claim?: string
        }[]
      const out = [
        `공고 ${total}건 중 ${rows.length}건 — 판정 ${f.verdicts.join("·")}(${f.profile === "corp" ? "법인" : "지금 사업자"} 기준)` +
          `${f.region ? ` · ${REGION_GROUPS[f.region].label}` : ""} · 마감 가까운 순`,
      ]
      for (const r of rows) {
        out.push(
          `- [${verdictOf(r) ?? "불명"}] ${r.title}` +
            `${r.agency || r.ministry ? ` · ${[r.ministry, r.agency].filter(Boolean).join(" / ")}` : ""}` +
            ` · 마감 ${r.deadlineAt ? seoulYmd(r.deadlineAt) : (r.deadlineRaw ?? "미정")}` +
            `${r.regionDetail.length ? ` · ${r.regionDetail.join("·")}` : ""}` +
            `${decided.has(r.externalKey) ? ` · 우리 결정에 있음(${decided.get(r.externalKey)!.title})` : ""}` +
            ` · id ${r.id}`
        )
        const why = reasonsOf(r)[0]?.claim
        if (why) out.push(`  - 판정 근거: ${clip(why, 160)}`)
        if (r.url) out.push(`  - ${r.url}`)
        for (const a of (
          (Array.isArray(r.attachments)
            ? r.attachments
            : []) as unknown as NoticeAttachment[]
        ).slice(0, 6))
          out.push(`  - 첨부: ${attachmentText(a)}`)
        const folder = decided.get(r.externalKey)?.nasFolder
        if (folder) out.push(`  - NAS 폴더: ${folder} (안의 파일은 browse_nas)`)
      }
      return { text: out.join("\n") }
    }
    case "grant_bonus_match":
      return grantBonusMatch(args)
  }
}

/** grant_bonus_match — 공고 하나 · 결정 하나의 표, 또는 예상 가점 높은 접수 중 공고 목록 */
async function grantBonusMatch(
  args: Record<string, unknown>
): Promise<{ text: string } | { error: string }> {
  const certs = await loadOurCerts()
  const noticeRef = str(args.notice)
  const decisionRef = str(args.decision)
  if (noticeRef) {
    const n = await prisma.grantNotice.findFirst({
      where: { OR: [{ id: noticeRef }, { externalKey: noticeRef }] },
      select: BONUS_NOTICE_SELECT,
    })
    if (!n) return { error: "없는 공고입니다 — search_grant_notices 의 id 를 씁니다" }
    return { text: noticeBonusText(n, certs) }
  }
  if (decisionRef) {
    const d = await findDecision(decisionRef)
    if (d === "many") return { error: "과제명이 여러 줄에 맞습니다 — list_grant_decisions 의 id 를 주세요" }
    if (!d) return { error: "없는 과제 결정입니다 — list_grant_decisions 로 확인하세요" }
    const links = (Array.isArray(d.noticeLinks) ? d.noticeLinks : []) as { export_key?: string }[]
    const keys = [d.externalKey, ...links.map((l) => l.export_key).filter((k): k is string => !!k)]
    const notices = await prisma.grantNotice.findMany({
      where: { externalKey: { in: keys } },
      select: BONUS_NOTICE_SELECT,
    })
    const n = pickDecisionNotice(d, new Map(notices.map((x) => [x.externalKey, x])))
    if (!n) {
      // 가점이 있는 공고가 없으면 올린 공고(없으면 이어진 첫 공고)로 까닭을 보인다 — 첨부 없음 · 못 읽음 · 가점 없음
      const first = keys.map((k) => notices.find((x) => x.externalKey === k)).find((x) => !!x)
      return { text: first ? noticeBonusText(first, certs, `${d.title} (공고: ${first.title})`) : `${d.title} — 이어진 공고가 없습니다.` }
    }
    return { text: noticeBonusText(n, certs, n.title !== d.title ? `${d.title} (공고: ${n.title})` : d.title) }
  }
  const limit = Math.min(Math.max(Number(args.limit) || 15, 1), 50)
  const today = new Date(`${seoulYmd(new Date())}T00:00:00+09:00`)
  const rows = await prisma.grantNotice.findMany({
    where: { bonusStatus: "ok", OR: [{ deadlineAt: null }, { deadlineAt: { gte: today } }] },
    select: BONUS_NOTICE_SELECT,
  })
  const ranked = rows
    .map((n) => ({ n, m: bonusMatchOf(n, certs) }))
    .filter((x): x is { n: (typeof rows)[number]; m: NonNullable<typeof x.m> } => !!x.m)
    // 점 단위 예상이 먼저, 같으면 다른 단위(%p · %)의 예상이 있는 쪽 — 단위끼리 더하지 않는다
    .sort((a, b) => {
      const other = (m: NonNullable<ReturnType<typeof bonusMatchOf>>) => m.totals.filter((t) => t.unit !== "점").reduce((s, t) => s + t.expected, 0)
      return b.m.expected - a.m.expected || other(b.m) - other(a.m) || a.m.possible - b.m.possible
    })
  if (!ranked.length) return { text: "가점 항목을 뽑아 둔 접수 중 공고가 없습니다." }
  const out = [`가점 항목이 있는 접수 중 공고 ${ranked.length}건 — 예상 가점 높은 순 · 공고마다 grant_bonus_match(notice=id)로 표를 본다`]
  for (const { n, m } of ranked.slice(0, limit)) {
    const got = m.rows.filter((r) => r.counted).map((r) => r.label)
    out.push(
      `- ${totalsLabel(m.totals)} · ${n.title} · 마감 ${n.deadlineAt ? seoulYmd(n.deadlineAt) : "미정"} · id ${n.id}` +
        (got.length ? `\n  - 받는 항목: ${clip(got.join(" · "), 200)}` : "")
    )
  }
  return { text: out.join("\n") }
}

function noticeBonusText(
  n: Parameters<typeof bonusMatchOf>[0] & { id: string },
  certs: Awaited<ReturnType<typeof loadOurCerts>>,
  title = n.title
): string {
  const att = attView(n)
  const attText = attLine(att)
  const tail = `${attText ? `\n${attText}` : ""}\n기준일 ${n.deadlineAt ? `공고 마감 ${seoulYmd(n.deadlineAt)}` : "오늘"} · 공고 id ${n.id}`
  if (n.bonusStatus === null) return `${title} — 아직 가점 항목을 뽑지 않은 공고입니다.${attText ? `\n${attText}` : ""}`
  const m = bonusMatchOf(n, certs)
  // 표가 비면 그 까닭 — 가점이 없는지, 첨부가 없거나 못 읽어 모르는지
  if (!m) return `${title} — ${bonusEmptyReason(n.bonusStatus, readBonusItems(n.bonusItems).length, att) ?? "인증 · 자격 가점 항목이 없습니다."}${tail}`
  return `${bonusMatchText(title, m)}${tail}`
}

// ─── 찾기 도우미 ───

const findCert = findCertification

async function findDecision(ref: string) {
  if (!ref) return null
  const inc = {
    owners: { include: { user: { select: { id: true, name: true } } } },
  } as const
  const byId = await prisma.grantDecision.findUnique({
    where: { id: ref },
    include: inc,
  })
  if (byId) return byId
  const list = await prisma.grantDecision.findMany({
    where: { title: { contains: ref, mode: "insensitive" } },
    include: inc,
    take: 3,
  })
  return list.length === 1
    ? list[0]
    : list.length > 1
      ? ("many" as const)
      : null
}

const ymdArg = (args: Record<string, unknown>, k: string) =>
  has(args, k) ? str(args[k]) : undefined

const planUpdateCert: Planner = async (args, caller: Caller) => {
  const T = "인증 고치기"
  const c = await findCert(str(args.certification))
  if (c === "many")
    return blocked(T, str(args.certification), "이름이 여러 인증에 맞습니다 — list_certifications 의 id 를 주세요")
  if (!c) return blocked(T, str(args.certification), "없는 인증입니다 — list_certifications 로 확인하세요")

  // 옛 이름(NOT_ELIGIBLE)은 중단으로 읽는다
  const rawStage = has(args, "status") ? str(args.status) : undefined
  const status = rawStage === "NOT_ELIGIBLE" ? "STOPPED" : rawStage
  if (status !== undefined && !isCertStage(status))
    return blocked(T, c.name, "단계가 올바르지 않습니다 — CANDIDATE · PREPARING · APPLIED · REVIEWING · HELD · RENEWAL_DUE · EXPIRED · STOPPED")

  let ownerId: string | null | undefined
  let ownerName: string | null = null
  if (has(args, "owner")) {
    const name = str(args.owner)
    if (!name) ownerId = null
    else {
      const users = await prisma.user.findMany({ where: { name, id: { not: "system" }, isTestAccount: false }, select: { id: true, name: true } })
      if (users.length !== 1) return blocked(T, c.name, users.length ? "같은 이름이 여럿입니다" : `${name} — 구성원 정식 이름(list_members)으로 주세요`)
      ownerId = users[0].id
      ownerName = users[0].name
    }
  }
  const deadline = has(args, "deadline") ? str(args.deadline) : undefined
  if (deadline !== undefined && parseSeoulMinute(deadline) === undefined)
    return blocked(T, c.name, "접수 마감은 YYYY-MM-DD HH:mm(서울)로 줍니다")

  // 준비물 — 더하기 · 끝냄 표시(글 일부로 찾는다)
  const list = readChecklist(c.checklist)
  const adds = (Array.isArray(args.checklist_add) ? args.checklist_add : []).map(String).map((x) => x.trim()).filter(Boolean)
  const dones = (Array.isArray(args.checklist_done) ? args.checklist_done : []).map(String).map((x) => x.trim()).filter(Boolean)
  const missing = dones.filter((d) => !list.some((x) => x.text.includes(d)))
  if (missing.length) return blocked(T, c.name, `준비물에 없는 줄: ${missing.join(", ")} — get_certification 으로 확인하세요`)
  const checklist =
    adds.length || dones.length
      ? [
          ...list.map((x) => (dones.some((d) => x.text.includes(d)) ? { ...x, done: true } : x)),
          ...adds.filter((t) => !list.some((x) => x.text === t)).map((text, i) => ({ id: `a${Date.now().toString(36)}${i}`, text, done: false })),
        ]
      : undefined
  const url = has(args, "evidence_url") ? str(args.evidence_url) : ""
  const evidence = url ? [...readEvidence(c.evidence), { kind: "url" as const, ref: url, label: "", at: new Date().toISOString() }] : undefined

  const patch = {
    status,
    stageReason: has(args, "stage_reason") ? str(args.stage_reason) : undefined,
    issuer: has(args, "issuer") ? str(args.issuer) : undefined,
    deadline,
    ownerId,
    checklist,
    evidence,
    note: has(args, "note") ? str(args.note) : undefined,
    acquiredOn: ymdArg(args, "acquired_on"),
    validUntil: ymdArg(args, "valid_until"),
  }
  const textChange = (label: string, before: string | null, after: string | undefined) =>
    after !== undefined && (after || null) !== before ? { label, before: before ?? "(없음)", after: after || "(지움)" } : null
  const changes = [
    status !== undefined && status !== c.status
      ? { label: "단계", before: CERT_STAGE_LABEL[asCertStage(c.status)], after: CERT_STAGE_LABEL[status] }
      : null,
    textChange("사유", c.stageReason, patch.stageReason),
    textChange("발급 기관", c.issuer, patch.issuer),
    deadline !== undefined && seoulMinute(parseSeoulMinute(deadline) ?? null) !== seoulMinute(c.deadline)
      ? { label: "접수 마감", before: seoulMinute(c.deadline) ?? "(없음)", after: seoulMinute(parseSeoulMinute(deadline) ?? null) ?? "(지움)" }
      : null,
    ownerId !== undefined && ownerId !== c.ownerId
      ? { label: "담당", before: c.owner?.name ?? "(없음)", after: ownerName ?? "(없음)" }
      : null,
    checklist ? { label: "준비물", before: `${list.length}줄`, after: [...adds.map((x) => `+ ${x}`), ...dones.map((x) => `끝냄 ${x}`)].join(" · ") } : null,
    evidence ? { label: "근거", before: `${readEvidence(c.evidence).length}개`, after: `+ ${url}` } : null,
    textChange("메모", c.note, patch.note),
    patch.acquiredOn !== undefined && (patch.acquiredOn || null) !== seoulYmd(c.acquiredOn)
      ? { label: "취득일", before: seoulYmd(c.acquiredOn) ?? "(없음)", after: patch.acquiredOn || "(지움)" }
      : null,
    patch.validUntil !== undefined && (patch.validUntil || null) !== seoulYmd(c.validUntil)
      ? { label: "유효기간", before: seoulYmd(c.validUntil) ?? "(없음)", after: patch.validUntil || "(지움)" }
      : null,
  ].filter((x): x is NonNullable<typeof x> => x !== null)
  return {
    title: T,
    target: c.name,
    changes,
    risk: "아카이브 › 인증 탭과 공고 가점 판단에 쓰입니다. 활동 기록에 남습니다.",
    ...(changes.length === 0 ? { problem: "바뀌는 칸이 없습니다" } : {}),
    run: async () => {
      const r = await updateCertification(caller.userId, c.id, patch)
      return r.ok ? { ok: true, text: `고쳤습니다: ${c.name}`, id: c.id } : { ok: false, error: r.error }
    },
  }
}

const planAddCert: Planner = async (args, caller: Caller) => {
  const T = "인증 후보 올리기"
  const name = str(args.name)
  if (!name) return blocked(T, "", "인증명을 주세요")
  const compact = (x: string) => x.replace(/\s+/g, "").toLowerCase()
  const same = (await prisma.companyCertification.findMany({ select: { name: true, status: true } })).find(
    (c) => compact(c.name) === compact(name)
  )
  if (same)
    return blocked(T, name, `이미 있습니다 — ${same.name} (${CERT_STAGE_LABEL[asCertStage(same.status)]}). update_certification 으로 단계를 바꾸세요`)
  const changes = [
    { label: "인증명", before: "(없음)", after: name },
    { label: "단계", before: "(없음)", after: CERT_STAGE_LABEL.CANDIDATE },
    ...(str(args.issuer) ? [{ label: "발급 기관", before: "(없음)", after: str(args.issuer) }] : []),
    ...(str(args.source) ? [{ label: "올린 곳", before: "(없음)", after: str(args.source) }] : []),
  ]
  return {
    title: T,
    target: name,
    changes,
    risk: "아카이브 › 인증 탭에 후보 한 줄이 생깁니다. 활동 기록에 남습니다.",
    run: async () => {
      const r = await addCertificationCandidate(caller.userId, { name, issuer: str(args.issuer), source: str(args.source) })
      return r.ok ? { ok: true, text: `올렸습니다: ${r.value.name}`, id: r.value.id } : { ok: false, error: r.error }
    },
  }
}

const planUpdateDecision: Planner = async (args, caller: Caller) => {
  const T = "국가과제 결정 고치기"
  const d = await findDecision(str(args.decision))
  if (d === "many")
    return blocked(
      T,
      str(args.decision),
      "과제명이 여러 줄에 맞습니다 — list_grant_decisions 의 id 를 주세요"
    )
  if (!d)
    return blocked(
      T,
      str(args.decision),
      "없는 과제 결정입니다 — list_grant_decisions 로 확인하세요"
    )

  const changes: { label: string; before: string; after: string }[] = []
  const patch: Parameters<typeof updateGrantDecision>[2] = {}
  if (has(args, "stage")) {
    const s = readStage(args.stage)
    if (!s)
      return blocked(
        T,
        d.title,
        `단계는 ${GRANT_STAGES.join(" · ")} 중 하나입니다`
      )
    if (s !== d.stage)
      changes.push({
        label: "단계",
        before: stageLabel(d.stage),
        after: GRANT_STAGE_LABEL[s],
      })
    patch.stage = s
  }
  for (const [arg, key, label] of [
    ["stage_reason", "stageReason", "사유"],
    ["note", "note", "메모"],
  ] as const) {
    if (!has(args, arg)) continue
    const v = str(args[arg])
    if ((v || null) !== d[key])
      changes.push({ label, before: d[key] ?? "(없음)", after: v || "(지움)" })
    patch[key] = v
  }
  if (has(args, "deadline")) {
    const v = str(args.deadline)
    if ((v || null) !== seoulYmd(d.deadline))
      changes.push({
        label: "마감",
        before: seoulYmd(d.deadline) ?? "(없음)",
        after: v || "(지움)",
      })
    patch.deadline = v
  }
  for (const [arg, key] of [
    ["selected_on", "selectedOn"],
    ["agreement_on", "agreementOn"],
    ["starts_on", "startsOn"],
    ["ends_on", "endsOn"],
    ["completed_on", "completedOn"],
  ] as const) {
    if (!has(args, arg)) continue
    const v = str(args[arg])
    if ((v || null) !== seoulYmd(d[key]))
      changes.push({
        label: GRANT_STAGE_FIELD_LABEL[key],
        before: seoulYmd(d[key]) ?? "(없음)",
        after: v || "(지움)",
      })
    patch[key] = v
  }
  if (has(args, "awarded_amount")) {
    const v = str(args.awarded_amount)
    const n = parseWon(v)
    if (n === undefined)
      return blocked(
        T,
        d.title,
        "확정 지원금은 원 단위 숫자 문자열입니다(예: \"120000000\")"
      )
    if (n !== d.awardedAmount)
      changes.push({
        label: "확정 지원금",
        before: won(d.awardedAmount) ?? "(없음)",
        after: won(n) ?? "(지움)",
      })
    patch.awardedAmount = v
  }
  if (has(args, "owners")) {
    const names = Array.isArray(args.owners)
      ? (args.owners as unknown[])
          .map(String)
          .map((s) => s.trim())
          .filter(Boolean)
      : []
    const users = await prisma.user.findMany({
      where: { name: { in: names }, isActive: true, isTestAccount: false },
      select: { id: true, name: true },
    })
    const missing = names.filter((n) => !users.some((u) => u.name === n))
    if (missing.length)
      return blocked(
        T,
        d.title,
        `재직 구성원이 아닌 이름: ${missing.join(", ")} — list_members 의 정식 이름을 씁니다`
      )
    changes.push({
      label: "담당",
      before: d.owners.map((o) => o.user.name).join("·") || "(없음)",
      after: names.join("·") || "(없음)",
    })
    patch.ownerIds = users.map((u) => u.id)
  }
  if (has(args, "task")) {
    const ref = str(args.task).replace(/^#/, "")
    const t = ref
      ? await prisma.task.findFirst({
          where: { OR: [{ id: ref }, { slug: ref }] },
          select: { id: true, slug: true },
        })
      : null
    if (ref && !t)
      return blocked(
        T,
        d.title,
        "없는 업무입니다 — list_tasks 의 슬러그를 씁니다"
      )
    changes.push({
      label: "신청 업무",
      before: d.taskId ? "연결됨" : "(없음)",
      after: t ? `#${t.slug}` : "(연결 해제)",
    })
    patch.taskId = t?.id ?? ""
  }
  if (has(args, "nas_folder")) {
    const raw = str(args.nas_folder)
    const folder = raw ? normalizeNasPath(raw) : null
    if (raw && !folder)
      return blocked(
        T,
        d.title,
        "HADD Science 공유폴더 안의 경로만 잇습니다 — browse_nas 로 찾은 경로를 씁니다"
      )
    if (folder !== d.nasFolder)
      changes.push({
        label: "NAS 폴더",
        before: d.nasFolder ?? "(없음)",
        after: folder ?? "(연결 해제)",
      })
    patch.nasFolder = folder ?? ""
  }
  if (has(args, "project")) {
    const ref = str(args.project)
    const p = ref
      ? await prisma.project.findFirst({
          where: { OR: [{ id: ref }, { name: ref }] },
          select: { id: true, name: true },
        })
      : null
    if (ref && !p)
      return blocked(
        T,
        d.title,
        "없는 프로젝트입니다 — list_projects 로 확인하세요"
      )
    changes.push({
      label: "과제 프로젝트",
      before: d.projectId ? "연결됨" : "(없음)",
      after: p ? p.name : "(연결 해제)",
    })
    patch.projectId = p?.id ?? ""
  }
  return {
    title: T,
    target: d.title,
    changes,
    risk: "아카이브 › 국가과제 화면에 바로 보입니다. 활동 기록에 남습니다.",
    ...(changes.length === 0 ? { problem: "바뀌는 칸이 없습니다" } : {}),
    run: async () => {
      const r = await updateGrantDecision(caller.userId, d.id, patch)
      return r.ok
        ? { ok: true, text: `고쳤습니다: ${d.title}`, id: d.id }
        : { ok: false, error: r.error }
    },
  }
}

const planAddDecision: Planner = async (args, caller: Caller) => {
  const T = "국가과제 결정에 올리기"
  const ref = str(args.notice)
  const n = ref
    ? await prisma.grantNotice.findFirst({
        where: { OR: [{ id: ref }, { externalKey: ref }] },
      })
    : null
  if (!n)
    return blocked(
      T,
      ref,
      "없는 공고입니다 — search_grant_notices 의 id 를 씁니다"
    )
  const already = await decidedNoticeKeys([n.externalKey])
  if (already.size)
    return blocked(
      T,
      n.title,
      "이미 「우리 결정」 에 있습니다 — list_grant_decisions 로 확인하세요"
    )
  return {
    title: T,
    target: n.title,
    changes: [
      { label: "단계", before: null, after: GRANT_STAGE_LABEL[GRANT_START_STAGE] },
      { label: "담당", before: null, after: caller.name },
      {
        label: "마감",
        before: null,
        after: seoulYmd(n.deadlineAt) ?? n.deadlineRaw ?? "미정",
      },
    ],
    risk: "아카이브 › 국가과제 › 우리 결정에 새 줄이 생깁니다. 활동 기록에 남습니다.",
    run: async () => {
      const r = await createDecisionFromNotice(caller.userId, n.id)
      return r.ok
        ? { ok: true, text: `올렸습니다: ${n.title}`, id: r.value.id }
        : { ok: false, error: r.error }
    },
  }
}

const planRemoveDecision: Planner = async (args, caller: Caller) => {
  const T = "국가과제 결정 내리기"
  const d = await findDecision(str(args.decision))
  if (d === "many")
    return blocked(
      T,
      str(args.decision),
      "과제명이 여러 줄에 맞습니다 — list_grant_decisions 의 id 를 주세요"
    )
  if (!d)
    return blocked(
      T,
      str(args.decision),
      "없는 과제 결정입니다 — list_grant_decisions 로 확인하세요"
    )
  if (isImportedDecision(d))
    return blocked(
      T,
      d.title,
      "노션에서 옮겨 온 과제라 내리지 않습니다 — update_grant_decision 으로 stage 를 STOPPED(중단)로 바꿉니다"
    )
  return {
    title: T,
    target: d.title,
    changes: [
      { label: "우리 결정", before: stageLabel(d.stage), after: "내림" },
      {
        label: "담당",
        before: d.owners.map((o) => o.user.name).join("·") || "(없음)",
        after: "(함께 빠짐)",
      },
    ],
    risk: "되돌릴 수 없습니다. 과제 후보에서는 다시 「올리기」 로 보입니다. 활동 기록에 남습니다.",
    run: async () => {
      const r = await removeGrantDecision(caller.userId, d.id)
      return r.ok
        ? { ok: true, text: `내렸습니다: ${d.title}`, id: d.id }
        : { ok: false, error: r.error }
    },
  }
}

export const GRANT_PLANNERS: Record<GrantWriteName, Planner> = {
  update_certification: planUpdateCert,
  add_certification: planAddCert,
  update_grant_decision: planUpdateDecision,
  add_grant_decision: planAddDecision,
  remove_grant_decision: planRemoveDecision,
}
