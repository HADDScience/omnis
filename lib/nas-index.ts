// NAS 이름 색인 — 시놀로지 HADD Science 공유폴더의 파일 · 폴더 이름을 DB(NasEntry)에 모아 두고 이름으로 찾는다.
//
// 왜 색인인가: 옴니스는 NAS 에 WebDAV 로만 닿는다. 이 서버의 WebDAV 는 SEARCH 를 받지 않고(Allow 에 없음, 2026-12-01 확인),
// DSM 의 FileStation 검색 · Universal Search API 는 웹 UI 포트(5000 · 5001)가 밖에 닫혀 있어 서버리스에서 부를 수 없다.
// 그래서 폴더 목록(PROPFIND Depth 1)을 조금씩 훑어 이름만 모은다. 내용은 담지 않는다 — read_nas_file 이 그때그때 읽는다.
//
// 훑는 법: 가장 오래전에 연 폴더(아직 안 연 폴더가 먼저)부터 시간 예산만큼. 한 폴더를 열면 자식 행을 고치고,
// 이번 목록에 없는 자식(과 그 아래 전부)을 지운다. 매일 크론(app/api/cron/daily)이 돌고, browse_nas 로 연 폴더도 그 자리에서 고친다.
// 처음 채우기는 scripts/nas-index.ts(시간 예산을 크게 줘서 한 번에).
import { prisma } from "@/lib/db"
import { listDirectory, nasPathStatus, type NasEntry as NasListing } from "@/lib/nas"
import { hitLine, isUnder, nameKeyOf, nameMatches, parentOf, queryTerms, vanishedChildren } from "@/lib/nas-index-rules"

export const NAS_ROOT = "/HADD Science"

/**
 * 한 폴더의 목록을 색인에 옮긴다. 목록을 못 얻었으면(listing null) NAS 에 다시 물어 404(없어짐)일 때만 그 폴더와 아래를 지운다.
 * 그 밖(인증 · 연결 문제, 폴더가 파일로 바뀜)은 던진다 — NAS 가 잠깐 안 닿는다고 색인을 비우지 않는다
 */
export async function recordListing(path: string, listing: NasListing[] | null, now = new Date()): Promise<{ upserted: number; removed: number }> {
  if (listing === null) {
    const status = await nasPathStatus(path)
    if (status === 404) return { upserted: 0, removed: await removeTree(path) }
    throw new Error(`목록을 얻지 못함(PROPFIND ${status}) — ${path}`)
  }
  const before = (await prisma.nasEntry.findMany({ where: { parentPath: path }, select: { path: true } })).map((r) => r.path)
  let removed = 0
  for (const gone of vanishedChildren(before, listing.map((e) => e.path))) removed += await removeTree(gone)
  for (const e of listing) {
    const data = {
      parentPath: path,
      name: e.name,
      nameKey: nameKeyOf(e.name),
      isDir: e.isDir,
      size: e.isDir || e.size === null ? null : BigInt(e.size),
      modifiedAt: e.modifiedAt ? new Date(e.modifiedAt) : null,
      seenAt: now,
    }
    await prisma.nasEntry.upsert({ where: { path: e.path }, create: { path: e.path, ...data }, update: data })
  }
  const self = { parentPath: parentOf(path), name: path.split("/").pop() ?? path, isDir: true, listedAt: now, seenAt: now }
  await prisma.nasEntry.upsert({
    where: { path },
    create: { path, ...self, name: self.name.normalize("NFC"), nameKey: nameKeyOf(self.name) },
    update: { listedAt: now, seenAt: now },
  })
  return { upserted: listing.length, removed }
}

/** 경로 하나와 그 아래 전부를 색인에서 지운다. LIKE 를 쓰지 않는다 — 이름에 % · _ 가 들어 있다 */
async function removeTree(path: string): Promise<number> {
  return prisma.$executeRaw`DELETE FROM "NasEntry" WHERE "path" = ${path} OR left("path", length(${path}) + 1) = ${path + "/"}`
}

export interface CrawlResult {
  dirs: number
  upserted: number
  removed: number
  failed: number
  /** 색인에 있는 행 · 아직 안 연 폴더 */
  total: number
  pending: number
  ms: number
}

/**
 * 시간 예산만큼 훑는다. 가장 오래전에 연 폴더부터(아직 안 연 폴더가 먼저). 실패한 폴더는 건너뛰고 다음 차례에 다시 집는다.
 * 같은 폴더를 한 번에 두 번 열지 않게 이번에 연 폴더를 기억한다
 */
export async function crawlNas(opts: { budgetMs: number; batch?: number; maxDirs?: number } = { budgetMs: 60_000 }): Promise<CrawlResult> {
  const t0 = Date.now()
  const batch = opts.batch ?? 25
  const out = { dirs: 0, upserted: 0, removed: 0, failed: 0 }
  // 이번에 열다 실패한 폴더 — 같은 실행에서 다시 집지 않는다. 연 폴더는 listedAt 이 지금으로 바뀌어 줄 맨 뒤로 간다
  const failed = new Set<string>()
  const started = new Date(t0)
  if ((await prisma.nasEntry.count({ where: { path: NAS_ROOT } })) === 0) {
    await prisma.nasEntry.create({ data: { path: NAS_ROOT, parentPath: "", name: "HADD Science", nameKey: nameKeyOf("HADD Science"), isDir: true } })
  }
  outer: while (Date.now() - t0 < opts.budgetMs && (opts.maxDirs === undefined || out.dirs < opts.maxDirs)) {
    const next = await prisma.nasEntry.findMany({
      where: { isDir: true, ...(failed.size > 0 ? { path: { notIn: [...failed] } } : {}) },
      orderBy: [{ listedAt: { sort: "asc", nulls: "first" } }, { path: "asc" }],
      take: batch,
      select: { path: true, listedAt: true },
    })
    // 맨 앞이 이번 실행에 연 폴더면 한 바퀴를 다 돈 것이다
    if (next.length === 0 || (next[0].listedAt && next[0].listedAt >= started)) break
    for (const { path, listedAt } of next) {
      if (Date.now() - t0 >= opts.budgetMs || (opts.maxDirs !== undefined && out.dirs >= opts.maxDirs)) break outer
      if (listedAt && listedAt >= started) break
      try {
        const r = await recordListing(path, await listDirectory(path))
        out.dirs++
        out.upserted += r.upserted
        out.removed += r.removed
      } catch (err) {
        failed.add(path)
        out.failed++
        console.error("[nas-index] 폴더 열기 실패 — 다음 차례에 다시", path, String(err).slice(0, 200))
      }
    }
  }
  const [total, pending] = await Promise.all([
    prisma.nasEntry.count(),
    prisma.nasEntry.count({ where: { isDir: true, listedAt: null } }),
  ])
  return { ...out, total, pending, ms: Date.now() - t0 }
}

export interface NasSearchHit {
  path: string
  name: string
  isDir: boolean
  size: bigint | null
  modifiedAt: Date | null
}

/**
 * 이름으로 찾기. 낱말이 모두 이름에 들어 있어야 한다(부분 일치, 대소문자 · NFC/NFD 무시).
 * under 를 주면 그 폴더 아래만. 최근에 바뀐 것부터
 */
export async function searchNasIndex(query: string, opts: { under?: string; kind?: "file" | "dir"; limit?: number } = {}): Promise<{ hits: NasSearchHit[]; more: boolean; indexed: number; pending: number; oldestListedAt: Date | null }> {
  const terms = queryTerms(query)
  const limit = Math.min(Math.max(opts.limit ?? 30, 1), 100)
  const [indexed, pending, oldest] = await Promise.all([
    prisma.nasEntry.count(),
    prisma.nasEntry.count({ where: { isDir: true, listedAt: null } }),
    prisma.nasEntry.findFirst({ where: { isDir: true, listedAt: { not: null } }, orderBy: { listedAt: "asc" }, select: { listedAt: true } }),
  ])
  if (terms.length === 0) return { hits: [], more: false, indexed, pending, oldestListedAt: oldest?.listedAt ?? null }
  const rows = await prisma.nasEntry.findMany({
    where: {
      AND: terms.map((t) => ({ nameKey: { contains: t } })),
      ...(opts.kind ? { isDir: opts.kind === "dir" } : {}),
      NOT: { path: NAS_ROOT },
    },
    orderBy: [{ modifiedAt: { sort: "desc", nulls: "last" } }, { path: "asc" }],
    take: opts.under ? 2_000 : limit + 1,
    select: { path: true, name: true, nameKey: true, isDir: true, size: true, modifiedAt: true },
  })
  const filtered = rows.filter((r) => nameMatches(r.nameKey, terms) && (!opts.under || isUnder(r.path, opts.under)))
  return {
    hits: filtered.slice(0, limit).map((r) => ({ path: r.path, name: r.name, isDir: r.isDir, size: r.size, modifiedAt: r.modifiedAt })),
    more: filtered.length > limit,
    indexed,
    pending,
    oldestListedAt: oldest?.listedAt ?? null,
  }
}

/**
 * 색인이 비었을 때(처음 채우기 전) — 그 자리에서 폴더를 너비 우선으로 열며 찾는다. 시간 · 폴더 수 상한 안에서만.
 * 연 폴더는 색인에도 남긴다(다음 찾기부터 빠르다)
 */
export async function searchNasLive(query: string, root: string, opts: { budgetMs?: number; maxDirs?: number; limit?: number } = {}): Promise<{ hits: NasSearchHit[]; dirs: number; complete: boolean }> {
  const terms = queryTerms(query)
  const t0 = Date.now()
  const budget = opts.budgetMs ?? 15_000
  const maxDirs = opts.maxDirs ?? 150
  const limit = opts.limit ?? 30
  const hits: NasSearchHit[] = []
  const queue = [root]
  let dirs = 0
  while (queue.length > 0 && Date.now() - t0 < budget && dirs < maxDirs && hits.length < limit) {
    const dir = queue.shift()!
    const listing = await listDirectory(dir)
    dirs++
    await recordListing(dir, listing).catch(() => undefined)
    for (const e of listing ?? []) {
      if (e.isDir) queue.push(e.path)
      if (nameMatches(nameKeyOf(e.name), terms)) {
        hits.push({ path: e.path, name: e.name, isDir: e.isDir, size: e.size === null ? null : BigInt(e.size), modifiedAt: e.modifiedAt ? new Date(e.modifiedAt) : null })
      }
    }
  }
  return { hits: hits.slice(0, limit), dirs, complete: queue.length === 0 }
}

export { hitLine }
