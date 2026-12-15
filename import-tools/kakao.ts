// 카카오톡 대화 이식 CLI — CSV 를 주면 옴니스까지 한 번에 간다.
//
//   npm run kakao -- ~/Downloads/KakaoTalk_Chat_*.csv
//   npm run kakao -- <csv> --media ~/Downloads/카톡첨부        첨부 실물도 붙인다 (그 CSV 의 방에만)
//   npm run kakao -- <csv...> --media DIR --media-room 방이름  CSV 가 여럿이면 첨부 폴더의 방을 정한다
//   npm run kakao -- <csv...> --mobile Talk_….txt --mobile-room 방이름   휴대폰 「대화 내보내기」 txt 로 PC CSV 의 빠진 줄을 채운다
//   npm run kakao -- <csv...> --dry                          쓰지 않고 무엇을 할지만 본다
//   npm run kakao -- <csv...> --target prod                  프로덕션(Neon)에 적용
//   npm run kakao -- <csv...> --no-refine                    카드 다듬기(무관한 글 떼기 · 제목에 대상)를 건너뛴다
//   npm run kakao -- <csv...> --insert-only                  넣기만 — 메시지 · 첨부 · 임베딩만. 분류 · 구조화 · 사진 설명 · 카드 다듬기를 건너뛴다
//                                                           (import-config.json 의 "insertOnly": true 와 같다. 기본은 지금 동작 그대로)
//   넣기만일 때 옴니스 쪽 처리(글마다 처리 · 순서 맞추기)는 앱이 맡는다 — 이식 글도 원천은 채팅 글이다
//
// 단계: 수집 → 분류(Claude 병렬) → 메시지 → 구조화(Claude 순차) → 첨부 → 사진 설명(Codex·Claude 구독) → 카드 다듬기(Gemini) → 임베딩
// 모든 단계가 멱등이다. 같은 CSV 를 두 번 주면 두 번째는 아무것도 하지 않는다.
// 중간에 끊기면 다시 돌리면 이어진다 — 각 단계가 "아직 안 된 것" 만 고르기 때문이다.
//
// 원본 데이터(세션·분류·라운드 입출력)는 KAKAO_DATA_DIR (기본 ~/work/omnis-import) 에 쌓인다.
// 실제 사내 대화라 저장소에는 넣지 않는다.
import { existsSync } from "fs"
import { pointAtProd } from "./prod-env"

interface Args {
  csv: string[]; mobile: { path: string; room: string }[]; media: string | null; mediaRoom: string | null; mediaNamesOnly: boolean; dry: boolean; target: "local" | "prod"
  autoRooms: boolean; noEmbed: boolean; noStructure: boolean; noRefine: boolean; insertOnly: boolean; workers: number; classifyModel: string; structureModel: string
}

function parseArgs(argv: string[]): Args {
  const a: Args = {
    csv: [], mobile: [], media: null, mediaRoom: null, mediaNamesOnly: false, dry: false, autoRooms: false, target: "local", noEmbed: false, noStructure: false, noRefine: false, insertOnly: false,
    workers: 4, classifyModel: "sonnet", structureModel: "opus",
  }
  for (let i = 0; i < argv.length; i++) {
    const v = argv[i]
    if (v === "--mobile") a.mobile.push({ path: argv[++i], room: "" })
    else if (v === "--mobile-room") { const last = a.mobile.at(-1); if (!last) throw new Error("--mobile-room 은 --mobile 뒤에"); last.room = argv[++i] }
    else if (v === "--media") a.media = argv[++i]
    else if (v === "--media-room") a.mediaRoom = argv[++i]
    else if (v === "--media-names-only") a.mediaNamesOnly = true
    else if (v === "--dry") a.dry = true
    else if (v === "--auto-rooms") a.autoRooms = true
    else if (v === "--target") a.target = argv[++i] === "prod" ? "prod" : "local"
    else if (v === "--no-embed") a.noEmbed = true
    else if (v === "--no-structure") a.noStructure = true
    else if (v === "--no-refine") a.noRefine = true
    else if (v === "--insert-only") a.insertOnly = true
    else if (v === "--workers") a.workers = Number(argv[++i]) || 4
    else if (v === "--classify-model") a.classifyModel = argv[++i]
    else if (v === "--structure-model") a.structureModel = argv[++i]
    else if (v.startsWith("--")) throw new Error(`모르는 옵션: ${v}`)
    else a.csv.push(v)
  }
  return a
}

async function main() {
  const args = parseArgs(process.argv.slice(2))
  if (args.csv.length === 0) {
    console.log("사용법: npm run kakao -- <KakaoTalk_Chat_*.csv ...> [--media DIR [--media-room 방]] [--dry] [--target prod] [--no-embed] [--no-structure]")
    process.exit(1)
  }
  for (const f of [...args.csv, ...args.mobile.map((m) => m.path)]) if (!existsSync(f)) throw new Error(`파일 없음: ${f}`)
  // 휴대폰 txt 에는 방 이름이 없다. 틀린 방에 넣으면 되돌리기 어렵다.
  for (const m of args.mobile) if (!m.room) throw new Error(`--mobile ${m.path} 의 방을 --mobile-room 으로 정하세요`)
  // 첨부 폴더는 한 방의 것이다. 시각으로 짝을 맞추므로 다른 방의 같은 시각 사진에 붙으면 안 된다.
  if (args.media && !args.mediaRoom && args.csv.length > 1) throw new Error("CSV 가 여럿이면 --media-room 으로 첨부 폴더의 방을 정하세요")

  const where = args.target === "prod" ? pointAtProd() : (process.env.DATABASE_URL ?? "(.env)").replace(/:\/\/[^@]+@/, "://***@")
  console.log(`대상 DB: ${args.target === "prod" ? "🔴 프로덕션" : "로컬"} ${where}${args.dry ? "  (--dry: 쓰지 않음)" : ""}\n`)

  // 환경변수를 정한 뒤에 불러야 Prisma 가 그 주소로 붙는다.
  const { prisma, IMPORT_CONFIG } = await import("./kakao-common")
  // 넣기만 — 옵션이나 import-config.json 의 insertOnly. 둘 다 없으면 지금 동작 그대로
  const insertOnly = args.insertOnly || IMPORT_CONFIG.insertOnly === true
  if (insertOnly) console.log("넣기만 — 메시지 · 첨부 · 임베딩만 한다(분류 · 구조화 · 사진 설명 · 카드 다듬기 건너뜀)\n")
  const { registerAutoRooms } = await import("./steps/auto-rooms")
  const { ingest } = await import("./steps/ingest")
  const { classify } = await import("./steps/classify")
  const { importMessages } = await import("./steps/messages")
  const { structure } = await import("./steps/structure")
  const { attachMedia } = await import("./steps/media")
  const { describeImportedPhotos } = await import("./steps/photos")
  const { refineCards } = await import("./steps/refine")
  const { embed } = await import("./steps/embed")

  const t0 = Date.now()
  // 단계별 소요 — 어디가 느린지 로그만 보고 알 수 있게 한다. kakao-sync.py 의 실행 보고도 읽는다
  const seconds: Record<string, number> = {}
  let open: { label: string; at: number } | null = null
  const closeStep = () => {
    if (!open) return
    const s = Math.round((Date.now() - open.at) / 100) / 10
    seconds[open.label] = s
    console.log(`  ⏱ ${open.label} ${s}초`)
    open = null
  }
  const step = (n: number, title: string) => {
    closeStep()
    console.log(`\n${n}/8 ${title}`)
    open = { label: title.split(" ")[0], at: Date.now() }
  }

  const registered = args.autoRooms ? await registerAutoRooms(args.csv, { dry: args.dry }) : []

  step(1, "수집 — CSV 읽기 · 세션 자르기")
  const { sessions, rooms } = ingest(args.csv, args.mobile)

  step(2, "분류 — 업무 / 정보공유 / 잡담 / 빈껍데기")
  const c = insertOnly
    ? (console.log("  넣기만이라 건너뜀"), { classified: 0, failed: [] as string[] })
    : await classify(sessions, { model: args.classifyModel, workers: args.workers, dry: args.dry })

  step(3, "메시지 — 옴니스 채팅으로")
  const imported = await importMessages(sessions, { dry: args.dry })

  step(4, "구조화 — 업무 카드")
  if (insertOnly) console.log("  넣기만이라 건너뜀")
  else if (args.noStructure) console.log("  --no-structure 로 건너뜀")
  else if (c.failed.length > 0 && !args.dry) console.log(`  분류 실패 ${c.failed.length}세션은 이번 라운드에 안 들어간다`)
  const s = args.noStructure || insertOnly ? { created: 0, failedRounds: 0, attached: [] } : await structure(sessions, { model: args.structureModel, dry: args.dry })

  step(5, "첨부 — 실물 파일 붙이기")
  const mediaRoom = args.mediaRoom ?? [...rooms.keys()][0]
  if (args.media) console.log(`  첨부 폴더의 방: ${mediaRoom}`)
  const media = args.media ? await attachMedia(sessions.filter((x) => x.room === mediaRoom), args.media, { dry: args.dry, namesOnly: args.mediaNamesOnly }) : { failed: 0 }
  if (!args.media) console.log("  --media 가 없어 건너뜀 (카톡 채팅방 서랍에서 저장한 폴더를 주면 붙는다)")

  step(6, "사진 설명 — Codex·Claude 구독")
  const photos = insertOnly
    ? (console.log("  넣기만이라 건너뜀"), { ids: [] as string[], left: 0 })
    : await describeImportedPhotos(args.csv, { dry: args.dry, workers: args.workers })

  step(7, "카드 다듬기 — 무관한 글 떼기 · 제목에 대상 넣기")
  const refine = insertOnly
    ? (console.log("  넣기만이라 건너뜀"), null)
    : args.noRefine
    ? (console.log("  --no-refine 로 건너뜀"), null)
    : await refineCards(s.attached, { dry: args.dry })

  step(8, "임베딩 — 옴니스 AI 색인")
  let photosLeft = 0
  if (args.noEmbed) console.log("  --no-embed 로 건너뜀")
  else photosLeft = (await embed({ dry: args.dry, photoIds: photos.ids })).photosLeft
  closeStep()

  const [msgs, tasks] = await Promise.all([
    prisma.chatMessage.count({ where: { sourceId: { startsWith: "kakao:" } } }),
    prisma.task.count({ where: { sourceId: { startsWith: "kakao-task:" } } }),
  ])
  console.log(`\n끝 — ${Math.round((Date.now() - t0) / 1000)}초 · 이식된 메시지 ${msgs}건 · 업무 카드 ${tasks}건 (이번에 +${s.created})`)
  // kakao-sync.py 의 실행 보고가 읽는다. leftover 가 하나라도 있으면 CSV 가 그대로여도 다음 실행에서 다시 돌린다
  console.log("@@kakao-report " + JSON.stringify({
    inserted: imported.inserted, pending: imported.pending,
    insertOnly,
    newRoom: registered.some((r) => r.newRoom),
    newExternals: registered.flatMap((r) => r.newExternals),
    newMembers: registered.flatMap((r) => r.newMembers),
    // 판정 실패는 남은 일로 치지 않는다 — 카드는 지금 방식 그대로 남고, 다음 실행에서 같은 카드를 다시 보지 않는다
    refine: refine ? { cards: refine.cards, judged: refine.judged, dropped: refine.dropped, unsure: refine.unsure, renamed: refine.renamed, failed: refine.failed } : null,
    leftover: { classify: c.failed.length, structure: s.failedRounds, media: media.failed, photos: photos.left, photoIndex: photosLeft },
    seconds,
  }))
  await prisma.$disconnect()
}

main().catch(async (e) => {
  console.error("\n실패:", e instanceof Error ? e.message : e)
  process.exit(1)
})
