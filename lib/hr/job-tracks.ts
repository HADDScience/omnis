// 공고에 적힌 프로젝트(갈래) — 홈페이지 content/ko.ts career.jobs[].tracks 의 value · label.
// AI 요약의 「추천 프로젝트」는 이 목록 안에서만 고른다(lib/hr/summary.ts). 원문을 못 읽으면 관심 분야 라벨 사본(rules.ts INTEREST_LABEL)을 쓴다.
// prisma 를 들이지 않는다(단위 시험이 DB 없이 돈다).
import { JOBS_SOURCE_URL } from "./jobs"
import { INTEREST_LABEL } from "./rules"

export interface JobTrack {
  value: string
  label: string
}

/** 원문에서 slug 공고의 tracks — 그 공고 slug 부터 다음 slug 앞까지만 본다 */
export function parseJobTracks(source: string, slug: string): JobTrack[] {
  const at = source.indexOf(`slug: "${slug}"`)
  if (at < 0) return []
  const rest = source.slice(at + slug.length + 8)
  const next = rest.search(/\bslug:\s*"/)
  const chunk = next < 0 ? rest : rest.slice(0, next)
  const t = chunk.search(/\btracks\s*:\s*\[/)
  if (t < 0) return []
  const body = chunk.slice(t, chunk.indexOf("]", t) + 1)
  return [...body.matchAll(/\{\s*value:\s*"([a-z0-9-]{1,40})"\s*,\s*label:\s*"((?:[^"\\]|\\.)*)"/g)].map((m) => ({ value: m[1], label: m[2].replace(/\\"/g, '"') }))
}

export const FALLBACK_TRACKS: JobTrack[] = Object.entries(INTEREST_LABEL).map(([value, label]) => ({ value, label }))

/** 공고의 프로젝트 목록 — 한 시간 캐시. 못 읽거나 비어 있으면 사본 */
export async function loadJobTracks(slug: string, fetcher: typeof fetch = fetch): Promise<JobTrack[]> {
  try {
    const res = await fetcher(process.env.HR_JOBS_SOURCE_URL || JOBS_SOURCE_URL, { next: { revalidate: 3600 }, signal: AbortSignal.timeout(4000) } as RequestInit)
    if (res.ok) {
      const tracks = parseJobTracks(await res.text(), slug)
      if (tracks.length) return tracks
    }
  } catch {
    // 아래 사본으로
  }
  return FALLBACK_TRACKS
}
