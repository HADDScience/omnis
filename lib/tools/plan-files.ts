// 묶음 7(#248) 실행 — 파일 · NAS. 정의는 lib/tools/defs-files.ts. 화면과 같은 lib/nas · nas-link 함수를 부른다.
import type { Caller } from "@/lib/omnis-mcp"
import { listDirectory, normalizeNasPath, statNasFile } from "@/lib/nas"
import { hitLine, NAS_ROOT, recordListing, searchNasIndex, searchNasLive } from "@/lib/nas-index"
import { readNasFileText } from "@/lib/nas-read"
import { linkNasFile, recentVisibleFiles } from "@/lib/nas-link"
import { IS_DEMO } from "@/lib/demo"
import { blocked, str, type Planner } from "./planned"
import { nasPathAllowed } from "@/lib/access/intern-policy"
import type { FileReadName, FileWriteName } from "./defs-files"

const kb = (n: number | null) => (n === null ? "" : n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)}MB` : `${Math.round(n / 1024)}KB`)

export async function runFileRead(name: FileReadName, args: Record<string, unknown>, caller: Caller): Promise<{ text: string } | { error: string }> {
  // 인턴 — NAS 는 CLI 로 연 폴더(grant nas_folder) 아래만. 밖은 없는 경로와 같게
  const folders = caller.intern ? caller.intern.nasFolders.map((f) => normalizeNasPath(f)).filter((f): f is string => !!f) : null
  const nasOk = (p: string) => !folders || nasPathAllowed(p, folders)
  switch (name) {
    case "list_files": {
      const rows = await recentVisibleFiles(caller.userId)
      if (rows.length === 0) return { text: "볼 수 있는 파일이 없습니다." }
      return { text: [`최근 파일 ${rows.length}개 — 내용은 read_file`, ...rows.map((f) => `- ${f.name} · ${kb(f.size)} · ${f.mimeType} · 파일 ${f.id}`)].join("\n") }
    }
    case "browse_nas": {
      const path = normalizeNasPath(str(args.path))
      if (!path) return { error: "열 수 없는 경로입니다 — HADD Science 공유폴더 안의 경로만 봅니다." }
      if (folders && path === "/" && !folders.includes("/"))
        return { text: folders.length ? [`열린 폴더 ${folders.length}개`, ...folders.map((f) => `- 📁 ${f}`)].join("\n") : "열린 NAS 폴더가 없습니다." }
      if (!nasOk(path)) return { error: `찾을 수 없습니다 — ${path}` }
      const entries = await listDirectory(path)
      // 연 폴더는 이름 색인도 그 자리에서 고친다(search_nas 가 오늘 바뀐 것을 보게). 실패해도 열람은 그대로
      if (entries) void recordListing(path, entries).catch((e) => console.error("[nas-index] browse_nas 색인 고치기 실패", path, String(e).slice(0, 200)))
      if (entries) {
        return { text: [`폴더 ${path} — ${entries.length}개`, ...entries.slice(0, 200).map((e) => `- ${e.isDir ? "📁 " : ""}${e.name}${e.isDir ? "/" : ` · ${kb(e.size)}`}${e.modifiedAt ? ` · ${e.modifiedAt.slice(0, 10)}` : ""} · ${e.path}`), entries.length > 200 ? `… ${entries.length - 200}개 더` : null].filter(Boolean).join("\n") }
      }
      const entry = await statNasFile(path)
      if (!entry) return { error: `찾을 수 없습니다 — ${path}` }
      return { text: `파일 ${entry.path} · ${kb(entry.size)}${entry.modifiedAt ? ` · ${entry.modifiedAt.slice(0, 10)}` : ""} — 내용은 read_nas_file` }
    }
    case "search_nas": {
      if (IS_DEMO) return { error: "시연용 사이트에서는 NAS 에 붙지 않습니다." }
      const query = str(args.query).trim()
      if (!query) return { error: "찾을 이름(query)을 주세요." }
      const under = args.under ? normalizeNasPath(str(args.under)) : null
      if (args.under && !under) return { error: "under 는 HADD Science 공유폴더 안의 경로만 됩니다." }
      if (folders && (!under || !nasOk(under))) return { error: folders.length ? `under 에 열린 폴더를 주세요: ${folders.join(", ")}` : "열린 NAS 폴더가 없습니다." }
      const kind = args.kind === "file" || args.kind === "dir" ? args.kind : undefined
      const limit = Number(args.limit) || 30
      const r = await searchNasIndex(query, { under: under ?? undefined, kind, limit })
      if (r.indexed <= 1) {
        // 색인을 아직 채우지 않았다(크론 · scripts/nas-index.ts 전) — 그 자리에서 일부만 훑는다
        const live = await searchNasLive(query, under ?? NAS_ROOT, { limit })
        const hits = live.hits.filter((h) => !kind || (kind === "dir") === h.isDir)
        const note = `이름 색인이 아직 비어 그 자리에서 폴더 ${live.dirs}개만 훑었습니다${live.complete ? "(전부)" : " — 더 아래는 못 봤으니 under 로 좁혀 다시 찾거나 browse_nas 로 여세요"}.`
        return { text: hits.length ? [`「${query}」 ${hits.length}개 — ${note}`, ...hits.map(hitLine)].join("\n") : `「${query}」 이름의 파일 · 폴더를 못 찾았습니다. ${note}` }
      }
      const fresh = r.oldestListedAt ? ` · 색인은 폴더마다 ${r.oldestListedAt.toISOString().slice(0, 10)} 이후에 본 것` : ""
      const partial = r.pending > 0 ? ` · 아직 안 연 폴더 ${r.pending}개(그 안은 빠졌을 수 있음)` : ""
      const head = `색인 ${r.indexed.toLocaleString("ko-KR")}개에서 찾음${fresh}${partial}`
      if (r.hits.length === 0) return { text: `「${query}」 이름의 파일 · 폴더를 못 찾았습니다(${head}). 낱말을 줄이거나 다른 말로 찾고, 오늘 올린 것이면 그 폴더를 browse_nas 로 여세요.` }
      return { text: [`「${query}」 ${r.hits.length}개${r.more ? "(더 있음 — under 나 낱말로 좁히세요)" : ""} — ${head}. 내용은 read_nas_file`, ...r.hits.map(hitLine)].join("\n") }
    }
    case "read_nas_file": {
      if (IS_DEMO) return { error: "시연용 사이트에서는 NAS 에 붙지 않습니다." }
      const path = normalizeNasPath(str(args.path))
      if (!path) return { error: "열 수 없는 경로입니다 — HADD Science 공유폴더 안의 경로만 읽습니다." }
      if (!nasOk(path)) return { error: `찾을 수 없습니다 — ${path}` }
      return readNasFileText(path, Number(args.from) || 0)
    }
  }
}

const planLink: Planner = async (args, caller) => {
  const T = "NAS 파일 잇기"
  if (IS_DEMO) return blocked(T, "", "시연용 사이트에서는 NAS 에 붙지 않습니다")
  const path = normalizeNasPath(str(args.path))
  if (!path) return blocked(T, str(args.path), "HADD Science 공유폴더 안의 경로만 연결할 수 있습니다")
  const entry = await statNasFile(path)
  if (!entry || entry.isDir) return blocked(T, path, entry?.isDir ? "폴더는 이을 수 없습니다 — 파일 경로를 주세요" : `시놀로지에서 파일을 찾지 못했습니다 — ${path}`)
  const isPrivate = args.private === true
  return {
    title: T, target: entry.path,
    changes: [{ label: "첨부", before: null, after: `${entry.name} · ${kb(entry.size)}${isPrivate ? " · 나만 보기" : ""}` }],
    risk: "파일을 복사하지 않고 옴니스 첨부로 잇습니다. 글에 붙이면 그 글을 볼 수 있는 사람이 내려받습니다.",
    run: async () => {
      const r = await linkNasFile(caller.userId, entry.path, isPrivate)
      return r.ok ? { ok: true, id: r.file.id, text: `이었습니다 · 파일 ${r.file.id}` } : { ok: false, error: r.error }
    },
  }
}

export const FILE_PLANNERS: Record<FileWriteName, Planner> = { link_nas_file: planLink }
