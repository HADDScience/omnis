// 글마다 처리의 메일 원천 — 순수 규칙(prisma 없음). 서버 쪽은 ./mail.ts. 시험: ./mail-rules.test.ts
// 2026-12-15 정우창 결정: 받은 · 보낸 메일 모두, 광고 · 알림은 거르고(블랙리스트 — 처음 연락한 거래처가 빠지지 않게),
// 첨부는 빼고 본문만, 회신의 인용 원문은 잘라 새로 쓴 부분만.
import { splitQuotedHtml } from "@/lib/mail/quote"
import { FILL_VERSION } from "@/lib/mail/sync-plan"
import type { RunResult, Sample } from "../classify/pipeline"
import { collectMailRunId } from "./ids"

export type MailNoise = "자동 발신 주소" | "알림 서비스" | "광고 제목" | "수신 거부 문구"

/** 사람이 답하지 않는 주소의 앞부분 — noreply@ · mailer-daemon@ · newsletter@ … */
const NOISE_LOCAL =
  /^(no[-_.]?reply|do[-_.]?not[-_.]?reply|donotreply|mailer[-_.]?daemon|postmaster|bounces?|notifications?|notify|noti|alerts?|newsletters?|news|marketing|promotions?|campaign|mailing|edm|ad|ads|webmaster|system|automail|auto[-_.]?mail|admin[-_.]?noreply)([-_.+].*)?$/i

/** 알림 · 광고만 보내는 곳(도메인 끝) — 거래처일 수 없는 곳만 */
const NOISE_DOMAINS = [
  "facebookmail.com",
  "linkedin.com",
  "accounts.google.com",
  "notifications.google.com",
  "github.com",
  "vercel.com",
  "slack.com",
  "notion.so",
  "mail.notion.so",
  "figma.com",
  "zoom.us",
  "stibee.com",
  "mailchimp.com",
  "mcsv.net",
  "sendgrid.net",
  "amazonses.com",
]

/** 제목 머리의 (광고) · [광고] — 정보통신망법이 광고 메일에 붙이게 한다. 뉴스레터 · 웨비나 안내도 */
const NOISE_SUBJECT = /^\s*(?:re:\s*|fw:\s*|fwd:\s*)*[([【]\s*(?:광고|ad|advertisement|뉴스레터|newsletter)\s*[)\]】]|뉴스레터|newsletter|웨비나 초대|webinar/i

/** 광고 메일 끝의 수신 거부 안내 */
const NOISE_BODY = /수신\s*거부|수신을\s*원하지\s*않|unsubscribe|구독\s*취소|구독\s*해지/i

function domainOf(address: string): string {
  return (address.split("@")[1] ?? "").trim().toLowerCase()
}

/**
 * 거를 메일이면 까닭, 아니면 null. 보낸 메일(내가 쓴 것)은 거르지 않는다.
 * 블랙리스트만 — 모르는 주소(처음 연락한 거래처 · 기관)는 남긴다
 */
export function mailNoise(m: { folder: string; fromAddress: string; subject: string; text: string }): MailNoise | null {
  if (m.folder === "SENT") return null
  const addr = (m.fromAddress ?? "").trim().toLowerCase()
  const local = addr.split("@")[0] ?? ""
  if (NOISE_LOCAL.test(local)) return "자동 발신 주소"
  const domain = domainOf(addr)
  if (domain && NOISE_DOMAINS.some((d) => domain === d || domain.endsWith(`.${d}`))) return "알림 서비스"
  if (NOISE_SUBJECT.test(m.subject ?? "")) return "광고 제목"
  if (NOISE_BODY.test((m.text ?? "").slice(-3000))) return "수신 거부 문구"
  return null
}

/** 인용 머리 — 이 줄부터 아래는 옛 메일. 첫 줄이어도 자른다(전달만 한 메일은 새로 쓴 것이 없다) */
const QUOTE_HEAD: RegExp[] = [
  /^-{2,}\s*(original message|원본 메시지|원본 메일|forwarded message|전달된 메시지)\s*-{2,}\s*$/i,
  /^On .{4,200}wrote:\s*$/i,
  /^.{2,200}(작성|님이 작성|님의 메일)\s*:\s*$/,
  /^_{8,}\s*$/,
]
const FROM_HEAD = /^(From|보낸 사람|보낸사람)\s*:\s*.+$/i
const HEAD_NEXT = /^(Sent|Date|보낸 날짜|날짜|To|받는 사람|받는사람|Subject|제목)\s*:/im

/** 텍스트 본문 → 새로 쓴 부분. 인용 머리 아래를 버리고, > 로 시작하는 줄은 어디 있든 뺀다 */
export function mailNewText(text: string): string {
  const lines = (text ?? "").replace(/\r\n/g, "\n").split("\n")
  let end = lines.length
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i].trim()
    if (QUOTE_HEAD.some((re) => re.test(l))) {
      end = i
      break
    }
    // 「보낸 사람:」 은 바로 아래에 날짜 · 받는 사람 · 제목 머리가 이어질 때만 인용 머리
    if (FROM_HEAD.test(l) && HEAD_NEXT.test(lines.slice(i + 1, i + 5).join("\n"))) {
      end = i
      break
    }
  }
  return lines
    .slice(0, end)
    .filter((l) => !l.trimStart().startsWith(">"))
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim()
}

/** HTML 만 있는 메일 — 인용 표식 앞만 남기고 글자로 */
export function htmlToText(html: string): string {
  return html
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, "")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|li|tr|h\d)>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, "&")
}

/** 분류에 넣는 본문 한도 — 긴 메일은 앞부분만 */
export const MAIL_BODY_MAX = 4000

/** 메일 → 분류에 넣을 글. 제목 한 줄 + 새로 쓴 본문. 첨부는 넣지 않는다 */
export function mailContent(m: { subject: string; text: string; html: string | null }): { content: string; body: string } {
  const fromText = (m.text ?? "").trim()
  const raw = fromText ? fromText : m.html ? htmlToText(splitQuotedHtml(m.html).body) : ""
  const body = mailNewText(raw).slice(0, MAIL_BODY_MAX)
  const subject = (m.subject ?? "").replace(/\s+/g, " ").trim()
  return { content: subject ? `제목: ${subject}\n${body}` : body, body }
}

/** 이보다 오래된 메일(보낸 날짜)은 넣지 않는다 — 첫 가져오기 · 다시 채우기로 들어온 옛 메일 */
export const MAIL_FRESH_MS = 24 * 3600_000

export function mailFresh(date: Date, now: Date): boolean {
  return now.getTime() - date.getTime() <= MAIL_FRESH_MS && date.getTime() <= now.getTime() + 3600_000
}

/**
 * 이번 가져오기가 「새로 온 메일」 만 받는 가져오기인가 — 폴더별 상태가 이미 있고 받을 것(pending)이 남지 않았던 폴더만.
 * 첫 가져오기(상태 없음) · 이어 받기(pending 남음) · 다시 채우기(filled 가 지금 판이 아님) 중에 들어온 메일은 넣지 않는다
 */
export function incrementalFolders(state: unknown, lastSyncAt: Date | null, folders: readonly string[] = ["INBOX", "SENT"]): string[] {
  if (!lastSyncAt || !state || typeof state !== "object") return []
  const s = state as Record<string, { pending?: unknown; filled?: unknown } | undefined>
  return folders.filter((f) => {
    const st = s[f]
    if (!st || typeof st !== "object") return false
    // 빈 UID 메우기(lib/mail/sync-plan.ts FILL_VERSION)를 아직 안 한 폴더는 이번 가져오기가 다시 채우기다
    if (st.filled !== FILL_VERSION) return false
    return !Array.isArray(st.pending) || st.pending.length === 0
  })
}

/**
 * 가져오기 뒤에 처리할 메일 고르기 — 하루 안 · 실행 기록 없음(done 은 collect-mail-<id> 모음) · 광고/알림 주소 아님.
 * 이번 가져오기가 저장한 것(createdAt ≥ startedAt)을 먼저, 그 안에서는 보낸 날짜 순.
 * 본문으로 거르는 것(수신 거부 문구 · 새로 쓴 본문 없음)은 collectMail 이 본다 — 여기는 본문을 읽지 않는다
 */
export function mailCatchUp<T extends { id: string; date: Date; createdAt: Date; folder: string; fromAddress: string; subject: string }>(
  rows: readonly T[],
  o: { startedAt: Date; now: Date; done: ReadonlySet<string> }
): T[] {
  const fresh = (r: T) => r.createdAt.getTime() >= o.startedAt.getTime()
  return rows
    .filter((r) => mailFresh(r.date, o.now) && !o.done.has(collectMailRunId(r.id)) && !mailNoise({ folder: r.folder, fromAddress: r.fromAddress, subject: r.subject, text: "" }))
    .sort((a, b) => Number(fresh(b)) - Number(fresh(a)) || a.date.getTime() - b.date.getTime())
}

/** 사람 대상(collect.mail.users)에 메일 주인이 드나 */
export function mailCollectFor(p: { ids: readonly string[]; all: boolean }, userId: string): boolean {
  return p.ids.includes(userId)
}


/**
 * 실행 기록에 남길 결과 — 메일 제목 · 본문 · 인용 · 판정 까닭(본문을 옮겨 쓸 수 있다)을 지운다. id · 건수 · 판정만.
 * 메일에서 나온 것은 메일 주인에게만(2026-12-15 정우창) — 실행 기록은 관리자 화면에 보이므로 내용을 두지 않는다
 */
export function mailSafeResult(res: RunResult): RunResult {
  const sample = (s: Sample): Sample => ({
    outcome: s.outcome,
    typeKey: s.typeKey,
    title: "",
    reason: "",
    confidence: s.confidence,
    ...(s.kind ? { kind: s.kind } : {}),
    quotes: [],
    messageIds: s.messageIds,
    droppedFields: s.droppedFields,
    ...(s.relation
      ? {
          relation: {
            rel: s.relation.rel,
            why: "",
            target: s.relation.target,
            candidates: s.relation.candidates,
            ...(s.relation.engine ? { engine: s.relation.engine } : {}),
            ...(s.relation.compare ? { compare: { jev: s.relation.compare.jev, gemini: s.relation.compare.gemini, same: s.relation.compare.same } } : {}),
          },
        }
      : {}),
  })
  // actions · links · updates 는 writeRunLog 가 건수만 남긴다(제목 줄의 「제안했을 것」 도 여기서 센다)
  return { ...res, samples: res.samples.map(sample) }
}
