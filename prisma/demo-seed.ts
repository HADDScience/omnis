/**
 * 공모전 데모용 익명 시드.
 *
 * 기본 seed.ts와 달리 카테고리·제품·기존 업무를 모두 익명화한 채
 * 캡처 가능한 상태를 만든다. 정우창(필자)은 본인 신원이라 그대로 사용.
 */

import "dotenv/config"
import { PrismaClient } from "../generated/prisma/client"
import { hashSync } from "bcryptjs"

const prisma = new PrismaClient()
const DEMO_PASSWORD = "demo1234"

/**
 * 모든 테이블을 비우므로 운영 DB 에 돌면 안 된다. 로컬(localhost)이 아니면 DEMO_SEED_ALLOW=1 을 요구하고,
 * 서명·직인 행이 하나라도 있으면(운영에만 있다) 멈춘다.
 */
async function assertDemoDatabase() {
  const url = new URL(process.env.DATABASE_URL ?? "")
  const local = ["localhost", "127.0.0.1", "::1", "[::1]"].includes(url.hostname)
  if (!local && process.env.DEMO_SEED_ALLOW !== "1") {
    throw new Error(`로컬이 아닌 DB(${url.hostname}) — 데모 DB 가 맞으면 DEMO_SEED_ALLOW=1 을 붙여 다시 실행`)
  }
  const assets = await prisma.staffAsset.count().catch(() => 0)
  if (assets > 0) throw new Error(`서명·직인 ${assets}장이 있는 DB — 운영 DB 로 보여 멈춘다`)
}

async function main() {
  await assertDemoDatabase()

  // ─── 0. 기존 데이터 정리 — 마이그레이션 기록만 남기고 전부 비운다 ──────
  // 방문자가 만든 행(질의·북마크·활동 기록 등)이 FK 로 사용자를 잡고 있어 모델별 deleteMany 로는 순서가 끝이 없다.
  const tables = await prisma.$queryRaw<{ tablename: string }[]>`
    select tablename from pg_tables where schemaname = 'public' and tablename <> '_prisma_migrations'`
  if (tables.length > 0) {
    await prisma.$executeRawUnsafe(
      `TRUNCATE ${tables.map((t) => `"public"."${t.tablename.replace(/"/g, '""')}"`).join(", ")} RESTART IDENTITY CASCADE`,
    )
  }

  // ─── 1. 사용자 — 시연용 익명 5인 ────────────────────────────
  const users = [
    { name: "팀장", role: "ADMIN" as const },
    { name: "부팀장", role: "ADMIN" as const },
    { name: "사원1", role: "MEMBER" as const },
    { name: "사원2", role: "MEMBER" as const },
    { name: "사원3", role: "MEMBER" as const },
  ]
  for (const u of users) {
    await prisma.user.create({
      data: { name: u.name, role: u.role, passwordHash: hashSync(DEMO_PASSWORD, 10) },
    })
  }

  // ─── 2. 채팅방 ─────────────────────────────────────────────────
  await prisma.chatRoom.create({
    data: { id: "default-room", name: "사내 채팅 (익명 데모)" },
  })

  // ─── 3. 옴니스 카테고리 ─────────────────────────────────────────
  const categories = [
    { name: "기업정보", icon: "🏢", sortOrder: 1 },
    { name: "인력현황", icon: "👥", sortOrder: 2 },
    { name: "지식재산권", icon: "📜", sortOrder: 3 },
  ]
  for (const c of categories) {
    await prisma.omnisCategory.create({ data: c })
  }

  // ─── 4. 제품/제품군 — 익명 라벨 ────────────────────────────────
  const products = [
    { name: "제품 A", color: "#3B82F6", sortOrder: 0 },
    { name: "제품 B", color: "#10B981", sortOrder: 1 },
    { name: "제품 C", color: "#8B5CF6", sortOrder: 2 },
    { name: "공통 R&D", color: "#EC4899", sortOrder: 3 },
  ]
  const productByName: Record<string, string> = {}
  for (const p of products) {
    productByName[p.name] = (await prisma.product.create({ data: p })).id
  }

  // ─── 5. 프로젝트 ───────────────────────────────────────────────
  // 운영 프로젝트(공통) + 지원사업 3건(제품별) — 캔버스에서 product↔project↔task 의 다중 갈래를 검증

  const projectDefs = [
    { name: "전사 자원 관리 시스템 구축", productName: null as string | null },
    { name: "지원사업 — 바이오 소재 실증연구", productName: "제품 B" },
    { name: "지원사업 — 공급망 안정화", productName: "제품 A" },
    { name: "제품 B 인허가 추진", productName: "제품 B" },
    { name: "제품 C 시안 검토", productName: "제품 C" },
  ]
  const projectByName: Record<string, { id: string }> = {}
  for (const def of projectDefs) {
    const created = await prisma.project.create({
      data: {
        name: def.name,
        productId: def.productName ? productByName[def.productName] ?? null : null,
      },
    })
    projectByName[def.name] = created
  }

  // ─── 6. 데모 업무 카드 — 칸반 채우기 (할 일/진행 중/리뷰/완료) ──
  const me = await prisma.user.findUniqueOrThrow({ where: { name: "사원1" } })
  const aDoc = await prisma.user.findUniqueOrThrow({ where: { name: "팀장" } })
  const bMng = await prisma.user.findUniqueOrThrow({ where: { name: "부팀장" } })
  const dIntern = await prisma.user.findUniqueOrThrow({ where: { name: "사원2" } })
  const eIntern = await prisma.user.findUniqueOrThrow({ where: { name: "사원3" } })

  const today = new Date()
  const addDays = (n: number) => {
    const d = new Date(today)
    d.setDate(d.getDate() + n)
    return d
  }

  const tasks = [
    // ─ 지원사업 — 공급망 안정화 (제품 A) ─
    { title: "공급망 안정화 신청서 검토", status: "IN_PROGRESS" as const, deadline: addDays(1), ownerId: bMng.id, instructorId: aDoc.id, slug: "지원-공급망-신청서", product: "제품 A", project: "지원사업 — 공급망 안정화" },
    { title: "공급망 시장조사 보고서 초안", status: "TODO" as const, deadline: addDays(5), ownerId: eIntern.id, instructorId: bMng.id, slug: "지원-공급망-시장조사", product: "제품 A", project: "지원사업 — 공급망 안정화" },
    // ─ 제품 A 운영 ─
    { title: "제품 A 시제품 라벨 검토", status: "IN_PROGRESS" as const, deadline: addDays(2), ownerId: me.id, instructorId: aDoc.id, slug: "제품-A-시제품-라벨", product: "제품 A", project: "전사 자원 관리 시스템 구축" },

    // ─ 지원사업 — 바이오 소재 실증연구 (제품 B) ─
    { title: "매출액 산정 자료 정리", status: "IN_PROGRESS" as const, deadline: addDays(0), ownerId: me.id, instructorId: aDoc.id, slug: "지원-바이오-매출-산정", product: "제품 B", project: "지원사업 — 바이오 소재 실증연구" },
    { title: "제피 성분 자료조사·기술동향", status: "TODO" as const, deadline: addDays(2), ownerId: eIntern.id, instructorId: aDoc.id, slug: "지원-바이오-기술동향", product: "제품 B", project: "지원사업 — 바이오 소재 실증연구" },
    { title: "가산점 서류 zip 제출(여성기업·IP 5건)", status: "REVIEW" as const, deadline: addDays(1), ownerId: me.id, instructorId: bMng.id, slug: "지원-바이오-가산점", product: "공통 R&D", project: "지원사업 — 바이오 소재 실증연구" },
    // ─ 제품 B 인허가 ─
    { title: "제품 B 인허가 일정표 작성", status: "REVIEW" as const, deadline: addDays(0), ownerId: bMng.id, instructorId: aDoc.id, slug: "제품-B-인허가-일정표", product: "제품 B", project: "제품 B 인허가 추진" },
    { title: "제품 B 인증 리스트 조사", status: "DONE" as const, deadline: addDays(-7), ownerId: bMng.id, instructorId: aDoc.id, slug: "제품-B-인증-리스트", product: "제품 B", project: "제품 B 인허가 추진" },
    // ─ 제품 B R&D ─
    { title: "라만 G-peak 분석 프로그램 검토", status: "TODO" as const, deadline: addDays(7), ownerId: me.id, instructorId: aDoc.id, slug: "제품-B-라만-g-peak", product: "제품 B", project: "전사 자원 관리 시스템 구축" },

    // ─ 제품 C 시안 검토 ─
    { title: "제품 C 시안 디자인 1차 검토", status: "TODO" as const, deadline: addDays(4), ownerId: dIntern.id, instructorId: bMng.id, slug: "제품-C-시안-1차", product: "제품 C", project: "제품 C 시안 검토" },
    { title: "제품 C 분기 보고서 초안 검토 의뢰", status: "DONE" as const, deadline: addDays(-3), ownerId: aDoc.id, instructorId: bMng.id, slug: "제품-C-분기-보고서", product: "제품 C", project: "제품 C 시안 검토" },

    // ─ 공통 R&D / 운영 ─
    { title: "가벽 블라인드 설치", status: "TODO" as const, deadline: addDays(3), ownerId: me.id, instructorId: bMng.id, slug: "공통-가벽-블라인드", product: "공통 R&D", project: "전사 자원 관리 시스템 구축" },
    { title: "주간 업무보고 정리·공유", status: "IN_PROGRESS" as const, deadline: addDays(2), ownerId: me.id, instructorId: aDoc.id, slug: "공통-주간-업무보고", product: "공통 R&D", project: "전사 자원 관리 시스템 구축" },
    { title: "명함 6인 분할 업로드", status: "REVIEW" as const, deadline: addDays(0), ownerId: me.id, instructorId: bMng.id, slug: "공통-명함-분할", product: "공통 R&D", project: "전사 자원 관리 시스템 구축" },
    { title: "사내 지식베이스 카테고리 정리", status: "DONE" as const, deadline: addDays(-2), ownerId: me.id, instructorId: aDoc.id, slug: "공통-지식베이스-카테고리", product: "공통 R&D", project: "전사 자원 관리 시스템 구축" },
  ]

  for (const t of tasks) {
    await prisma.task.create({
      data: {
        name: t.title,
        slug: t.slug,
        status: t.status,
        deadline: t.deadline,
        assignees: { create: [{ userId: t.ownerId }] },
        instructorId: t.instructorId,
        projectId: projectByName[t.project].id,
        productId: productByName[t.product] ?? null,
      },
    })
  }

  // 담당 미배정 — 채팅에서 AI 가 만든 업무처럼 담당이 비어 있는 것. 업무 탭 아래 스낵바가 이것을 띄운다.
  // 담당은 화면 · API 로는 비울 수 없어(최소 1명) 시드로만 생긴다. 마감은 두지 않는다 — 캘린더 · 홈 마감 목록은 그대로
  const unassignedTasks = [
    { title: "제품 A 견본 발송 준비", slug: "미배정-제품-A-견본", product: "제품 A", project: "지원사업 — 공급망 안정화" },
    { title: "제품 C 상세페이지 문구 수정", slug: "미배정-제품-C-문구", product: "제품 C", project: "제품 C 시안 검토" },
    { title: "사무실 소모품 재고 확인", slug: "미배정-공통-소모품", product: "공통 R&D", project: "전사 자원 관리 시스템 구축" },
  ]
  for (const t of unassignedTasks) {
    await prisma.task.create({
      data: {
        name: t.title,
        slug: t.slug,
        status: "TODO",
        instructorId: aDoc.id,
        projectId: projectByName[t.project].id,
        productId: productByName[t.product] ?? null,
      },
    })
  }

  // ─── 7. HADD DB (Omnis) 카드 — 3 카테고리 8개 ────────────────────
  const categoryByName: Record<string, string> = {}
  for (const c of await prisma.omnisCategory.findMany({ select: { id: true, name: true } })) {
    categoryByName[c.name] = c.id
  }

  const teamLead = await prisma.user.findUniqueOrThrow({ where: { name: "팀장" } })

  const cards = [
    {
      category: "기업정보",
      title: "회사 개요 (익명 데모 ver.)",
      tags: ["회사", "개요", "비전", "기술플랫폼"],
      content: `# 회사 개요

> 본 페이지는 시연용 익명 데모 데이터입니다. 실제 기업 수치는 별도 비공개 카드로 관리됩니다.

## 기본 정보

| 항목 | 내용 |
|------|------|
| 업종 | 첨단 바이오 생체소재 · 3차원 세포배양 플랫폼 |
| 창업 | 2024-11 (초기 R&D 중소기업, 24개월차) |
| 본사 | 경기도 수원시 영통구 (도이실로 277) |
| 구성원 | 5인 (ADMIN 2 · MEMBER 3) |
| 사업자 분류 | 중소기업 · 벤처기업 · 여성기업 · 연구개발전담부서 인정 |

## 사업 영역

1. **3D 오가노이드 키트** — 지방세포·간세포·신경세포 라인업, 연구용 전용 (RUO)
2. **생체소재 코팅 솔루션** — 세포 부착·분화 유도용 ECM-mimetic 표면 처리
3. **라만 분광 기반 분석 SaaS** — G-peak·D-band 자동 분류 (사내 자체 알고리즘)

## 핵심 기술 플랫폼

- **OrgaMatrix™** (코드명) — 마이크로웰 기반 균일 오가노이드 형성 기술
- **RamanFlow™** — 라만 분광 신호 실시간 자동 분류
- **CellChat AI** — 본 시스템(Omnis)에서 사용 중인 채팅 기반 업무 자동화 엔진

## 미션·비전

- **미션**: 분업이 정착되기 전 단계의 R&D 중소기업도 *대기업 수준의 정보 흐름*을 유지하는 운영 모델 정립
- **비전**: 3년 내 경기지역 바이오 SaaS 톱5, 5년 내 PCT 출원 누적 20건

## 시장 위치

| 지표 | 우리 | 업계 평균 (5년차 미만) |
|------|------|----------------------|
| 오가노이드 균일도 (CV) | 8.4% | 12~18% |
| 1배치 turn-around | 11일 | 14~21일 |
| 1인당 IP 출원 누적 | 1.0건 | 0.3~0.5건 |

## 주요 수상·인증

- 2026 GBSA 업무 적용 우수사례 공모전 출품 (본 사례)
- 경기도경제과학진흥원 챔프(CHAMP+) 후보 풀 등록 (2026-04)
- 벤처기업 확인서 (제2026-경기-12345호, 2025-09-14)

## 운영 철학 (사내 합의)

> "한 사람이 조사한 정보는 즉시 모두의 정보가 된다."

- **Information lives where it's used** — 카톡 한 줄이 곧 업무 카드, 곧 검색 가능한 지식
- **End-to-end 책임** — 분업이 아닌 협업, 누구나 실험부터 보고까지
- **AI는 사무 오버헤드 처리만** — 의사결정은 사람, 문서화는 AI
`,
    },
    {
      category: "기업정보",
      title: "재무·매출 현황 (2026 Q1 누적)",
      tags: ["재무", "매출", "분기", "투자"],
      content: `# 재무·매출 현황 (데모용 가상 수치)

> 마지막 갱신: 2026-04-30 · 회계 담당: 부팀장 · 출처: 사내 ERP + 세무 대리인 보고서

## 매출 추이 (분기별, 단위: 천원)

| 분기 | 매출 | 영업이익 | 순이익 | 신규 계약 |
|------|-----:|---------:|-------:|----------:|
| 2024 Q4 | 38,200 | -42,800 | -45,100 | 1건 |
| 2025 Q1 | 71,500 | -29,300 | -31,200 | 2건 |
| 2025 Q2 | 142,300 | -8,400 | -10,800 | 3건 |
| 2025 Q3 | 244,800 | 12,600 | 9,400 | 2건 |
| 2025 Q4 | 287,500 | 31,200 | 24,800 | 3건 |
| **2026 Q1** | **312,400** | **48,700** | **39,200** | **4건** |

→ 2025 Q3에 손익분기 (BEP) 진입, 2026 Q1 영업이익률 15.6% 달성

## 매출 구성 (2026 Q1)

| 카테고리 | 비중 | 비고 |
|----------|-----:|------|
| 정부 R&D 과제 | 62% | 산업부 1건, 중기부 2건, 경기도 1건 |
| 자체 제품 매출 | 28% | OrgaMatrix™ 키트 + 라이센싱 |
| 분석 위탁 용역 | 7% | 외부 기관 시험분석 3건 |
| 기타 (이벤트 등) | 3% | BIO KOREA 부스 매출 등 |

## R&D 투자

| 연도 | 매출 대비 R&D 비율 | 절대값 (천원) |
|------|---------:|--------------:|
| 2025 | 41.2% | 200,800 |
| 2026 (예상) | 35.0% | 437,000 |

→ 매출 성장에 따라 R&D 절대 투자는 늘리되 비율은 점진적으로 30% 후반대로 안정화

## 자금 조달 이력

| 시점 | 라운드 | 규모 | 투자자 |
|------|--------|-----:|--------|
| 2024-11 | Pre-Seed | 50,000 | 창업자 + 엔젤 1인 |
| 2025-06 | Seed | 300,000 | 경기창조경제혁신센터 펀드 + 엔젤 3인 |
| 2026-Q3 (예정) | Pre-A | 1,500,000 | (검토 중) |

## 운영 자금 현황

- 현금 잔고: 412,800천원 (2026-04-30 기준)
- 월평균 burn rate: 28,500천원
- runway: 약 14.5개월 (Pre-A 라운드 없이도 유지 가능)

## 다음 분기 전망 (2026 Q2)

- 신규 계약: 진행 중 5건 (예상 매출 +180,000)
- BIO KOREA 부스 (2026-06) 신규 리드 50건 목표
- 위험: 산업부 과제 1건의 단계 평가 결과(6월) — 미통과 시 매출 -45,000 영향
`,
    },
    {
      category: "기업정보",
      title: "보유 인증·연구시설 현황",
      tags: ["인증", "연구시설", "운영", "장비"],
      content: `# 보유 인증

## 정부·공공 인증

| 인증명 | 등록번호 | 발급일 | 만료/갱신 |
|--------|----------|--------|-----------|
| 벤처기업 확인서 | 제2026-경기-12345호 | 2025-09-14 | 2028-09-13 |
| 연구개발전담부서 인정서 | 인정 제2025-04567호 | 2025-04-22 | (영구) |
| 여성기업 확인서 | 제2026-여성-08901호 | 2026-01-10 | 2029-01-09 |
| 기업부설연구소 신고증 | 제2025-기업-23456호 | 2025-07-08 | 2028-07-07 |

## 품질·환경 인증

| 인증명 | 표준 | 인증일 | 갱신 주기 |
|--------|------|--------|-----------|
| ISO 9001 | 2015 | 2026-02-12 | 3년 (2029-02 갱신) |
| ISO 14001 | 2015 | 추진 중 | 2026 Q3 인증 예정 |

## 시험·인허가 (제품 단위)

- **OrgaMatrix™ 키트**: GMP 등급 RUO 출하 가능 (FDA 510(k) 미신청)
- **라만 분석 SaaS**: 의료기기 미해당 (연구 도구 분류)

# 연구시설 현황 (총 면적 198㎡)

## 1. 세포배양실 (BSL-2, 56㎡)

| 장비 | 모델 | 구입연도 | 잔여수명 | 비고 |
|------|------|---------|---------:|------|
| BSC Class II | Esco AC2-4S1 | 2024 | 8년 | 메인 작업대 |
| BSC Class II | Esco AC2-4S1 | 2025 | 9년 | 백업 작업대 |
| CO₂ Incubator | Thermo Heracell 150i × 3 | 2024-2025 | 9-10년 | 셀라인별 분리 운영 |
| 액체질소 탱크 | Taylor-Wharton LS750 | 2025 | 12년 | 셀뱅크 보관 |
| 도립 현미경 | Olympus IX73 + DP74 | 2025 | 10년 | 라이브 이미징 |

## 2. 분석실 (47㎡)

| 장비 | 모델 | 구입연도 | 잔여수명 | 사용처 |
|------|------|---------|---------:|--------|
| HPLC | Agilent 1260 Infinity II | 2024 | 8년 | 코팅 화합물 분석 |
| 라만 분광기 | Renishaw inVia + Leica | 2025 | 10년 | G-peak 분석 (자체 SW 연동) |
| 광학현미경 | Olympus BX53 | 2025 | 10년 | 일반 형태 관찰 |
| 마이크로플레이트 리더 | Tecan Spark | 2024 | 7년 | OD/형광/luminescence |

## 3. 사무·개발실 (45㎡)

- 개발 워크스테이션 5대 (Dell Precision 3680, RTX 4090 × 2)
- 회의실 (8인용) + 보조 화이트보드
- NAS 서버 (Synology DS1621+, 32TB) — 사내 데이터·코드 저장소

## 4. 공용 공간 (50㎡)

- 휴게실, 자재 창고, 폐기물 보관소

# 안전·운영

- BSL-2 운영 매뉴얼 v2.3 (2026-02 개정)
- 분기별 안전 점검 (마지막: 2026-04-15, 무지적)
- 산업안전보건교육 연 4회 이수 (전 직원)
- 화학물질 관리 대장 사내 전산화 완료 (Omnis 카드 연동 예정)
`,
    },
    {
      category: "인력현황",
      title: "조직도·역할 매트릭스",
      tags: ["조직", "역할", "구성원", "RACI"],
      content: `# 조직 구성 (5인, end-to-end 협업 모델)

> 분업이 정착되기 전 단계라 정해진 라인이 아닌 **상황별 RACI**로 운영합니다.

## 인원 구성

| 이름 | 권한 | 입사 | 주 책임 영역 |
|------|------|------|--------------|
| 팀장 | ADMIN | 2024-11 | 의사결정 · 과제 수주 · 외부 미팅 · IP 전략 |
| 부팀장 | ADMIN | 2025-02 | 인허가 · 과제 신청서 총괄 · 회계 감독 |
| 사원1 | MEMBER | 2025-05 | R&D · 문서화 · 시스템 운영 (Omnis 담당) |
| 사원2 | MEMBER | 2025-09 | 실험 · 시제품 제작 · 품질 관리 |
| 사원3 | MEMBER | 2026-02 | 행정 · 서류 · 외부 커뮤니케이션 |

## RACI 매트릭스 (주요 업무 11종)

| 업무 | 팀장 | 부팀장 | 사원1 | 사원2 | 사원3 |
|------|:----:|:-----:|:-----:|:-----:|:-----:|
| 과제 신청서 작성 | A | R | C | C | I |
| 인허가 대응 | C | A/R | I | I | I |
| 실험 SOP 작성 | I | I | A/R | C | I |
| 시제품 생산 | I | I | C | A/R | I |
| 매출 인보이스 발행 | A | R | I | I | C |
| 외부 미팅 응대 | A/R | C | I | I | C |
| 사내 문서화 (Omnis) | C | C | A/R | C | C |
| 행정 서류 (4대보험 등) | I | C | I | I | A/R |
| IP 출원 검토 | A | R | C | I | I |
| 위기 대응 (장비 고장 등) | C | A | R | R | C |
| 채용 면접 | A | R | C | I | I |

> R = Responsible · A = Accountable · C = Consulted · I = Informed

## 보고 라인 & 회의체

| 회의 | 주기 | 참석자 | 산출물 |
|------|------|--------|--------|
| 주간 운영 회의 | 매주 월 09:30 | 전원 | 주간보고 (Omnis 자동 초안) |
| IP 검토 회의 | 격주 수 14:00 | 팀장·부팀장·사원1 | 출원 결정/보류 결정 |
| 실험 리뷰 | 매주 금 10:00 | 사원1·사원2 | 다음 주 실험 plan |
| 분기 OKR 점검 | 분기 첫 월 | 전원 | OKR 갱신 카드 (Omnis) |

## End-to-end 운영 원칙

- **누구나 검토자가 될 수 있다** — 직급 우선이 아닌 도메인 지식 우선
- **출장 시 백업** — 모든 RACI의 R/A 역할은 사전에 백업 1인 지정 (Omnis 카드 명시)
- **신규 프로세스 도입 절차** — 사원 1인 제안 → 1주 시범 운영 → 회고 → 정식 SOP 등록
`,
    },
    {
      category: "인력현황",
      title: "채용·교육 현황 (2026 H1)",
      tags: ["채용", "교육", "역량", "OKR"],
      content: `# 진행 중 교육 (2026 Q2)

| 대상 | 과정명 | 기관 | 시간 | 진행률 | 산출 의무 |
|------|--------|------|-----:|-------:|-----------|
| 사원1 | AI 활용 노코드 데이터 분석 (1차) | 경기도경제과학진흥원 GBSA아카데미 | 14h | **100%** (수료) | 사내 적용 사례 보고 |
| 사원1 | LLM 프롬프트 엔지니어링 심화 | 자체 학습 + 사내 스터디 | 20h | 60% | Omnis 프롬프트 v3 개정 |
| 사원2 | 라만 분광 신호 분석 워크숍 | Renishaw KOREA | 8h | 100% | 분석 SOP v3 작성 |
| 사원2 | GMP 기초 (RUO 등급) | 한국바이오협회 e-러닝 | 16h | 75% | RUO 출하 체크리스트 |
| 사원3 | RPA 기초 (Power Automate) | 마이크로소프트 무료 강좌 | 12h | 40% | 행정 자동화 케이스 1건 |
| 부팀장 | 정부 R&D 과제 신청서 작성 실무 | 산업기술진흥원 (KIAT) | 16h | 100% | 차기 신청서 적용 |

## 교육 캘린더 (예정)

| 시작 | 과정 | 대상 | 우선순위 |
|------|------|------|:--------:|
| 2026-05-15 | AI 활용 노코드 데이터 분석 (2차) | 사원1 | High |
| 2026-06-03 | ISO 14001 내부심사원 양성 | 부팀장 | Mid |
| 2026-06-20 | 세포배양 advanced (오가노이드) | 사원2 | High |
| 2026-07-10 | 영문 학회 발표 트레이닝 | 사원1·사원2 | Mid |

# 채용 계획 (2026 H2)

## 1. 시스템 운영 인력 1명 (Mid-level)

- **포지션**: System Operations Engineer
- **JD 요약**: 사내 인프라 (NAS·Omnis·CI/CD) 운영, 관측·백업·복구 자동화
- **필수 역량**: Linux 시스템 관리 3년+, Docker·Postgres 실무, 모니터링 (Grafana/Prometheus)
- **우대**: NextAuth/Prisma 운영 경험, 한국어 문서화 능력
- **목표 시점**: 2026-08 합류

## 2. 인허가·규제 대응 인력 1명 (Senior)

- **포지션**: Regulatory Affairs Specialist
- **JD 요약**: 의료기기 1·2등급 인허가, 식약처 GMP 대응
- **필수 역량**: 인허가 실무 5년+, RUO ↔ 의료기기 분류 판단
- **우대**: 미국 FDA 510(k) 경험, 영문 dossier 작성
- **목표 시점**: 2026-10 합류

# 핵심 역량 매트릭스

| 역량 영역 | 팀장 | 부팀장 | 사원1 | 사원2 | 사원3 |
|----------|:----:|:------:|:-----:|:-----:|:-----:|
| 분자생물학 | ★★★★ | ★★ | ★★★ | ★★★★ | ★ |
| 인허가·규제 | ★★ | ★★★★★ | ★★ | ★ | ★★ |
| 데이터 분석·AI | ★★ | ★★ | ★★★★★ | ★★ | ★ |
| 행정·재무 | ★★★ | ★★★★ | ★★ | ★ | ★★★★ |
| 영문 커뮤니케이션 | ★★★★ | ★★★ | ★★★ | ★★ | ★★ |
| 시스템 운영 | ★ | ★ | ★★★★★ | ★ | ★ |

## 2026 OKR — Objective: "End-to-end 역량을 5명 모두 ★★★ 이상으로"

- KR1 — 사원3의 데이터 분석 ★ → ★★★ (RPA 자동화 1건 구현)
- KR2 — 사원2의 인허가·규제 ★ → ★★★ (RUO 체크리스트 + 사내 교육 진행)
- KR3 — 부팀장의 데이터 분석 ★★ → ★★★ (BI 대시보드 1개 본인 빌드)
- KR4 — 전 직원의 영문 커뮤니케이션 평균 +1 단계 (학회 발표 1건씩 의무화)
`,
    },
    {
      category: "지식재산권",
      title: "특허 포트폴리오 (출원·등록 5건)",
      tags: ["특허", "IP", "출원", "PCT"],
      content: `# 특허 포트폴리오 — 2026-04-30 기준

> 본 데이터는 시연용 가상 출원번호입니다. 실제 데이터는 별도 비공개 카드로 관리됩니다.

## 누적 현황

- 출원: 5건 (등록 1, 심사 중 1, 출원 2, 출원 준비 1)
- 발명자: 5명 전원이 1건 이상 등재
- 평균 출원 lead time (착안 → 출원): 47일

## 상세 목록

### 1. 3차원 오가노이드 배양 키트 ✅ 등록

| 항목 | 내용 |
|------|------|
| 출원번호 | 10-2026-0012345 |
| 등록번호 | 10-2787654 |
| 출원일 | 2025-04-12 |
| 등록일 | 2026-01-23 |
| 발명자 | 팀장, 사원2 |
| 청구항 | 16개 (독립 3 + 종속 13) |
| 핵심 청구항 요약 | 마이크로웰 형태와 ECM 코팅을 결합해 균일도 CV ≤ 10%의 오가노이드를 1배치 11일 이내 형성 |
| 라이선스 | 비독점 1건 진행 중 (제약사 A) |

### 2. 라만 G-peak 자동 분석 알고리즘 ⏳ 심사 중

| 항목 | 내용 |
|------|------|
| 출원번호 | 10-2026-0034567 |
| 출원일 | 2025-11-04 |
| 발명자 | 사원1, 팀장 |
| 청구항 | 12개 (독립 2 + 종속 10) |
| 핵심 청구항 요약 | 라만 신호 G-peak·D-band 비율을 입력으로 받아 세포 분화 단계를 4단계로 자동 분류하는 ML 파이프라인 |
| 심사 상태 | OA 1차 수령 (2026-04-12), 응답 기한 2026-06-12 |

### 3. 생체소재 코팅 조성물 📤 출원

| 항목 | 내용 |
|------|------|
| 출원번호 | 10-2026-0045678 |
| 출원일 | 2026-02-21 |
| 발명자 | 팀장, 사원2, 사원1 |
| 청구항 | 10개 |
| 핵심 청구항 요약 | RGD 모티프와 헤파린 유사 분자를 조합해 세포 부착·분화를 동시에 유도하는 코팅액 조성 |

### 4. 마이크로 플레이트 자동 패턴 📤 출원

| 항목 | 내용 |
|------|------|
| 출원번호 | 10-2026-0056789 |
| 출원일 | 2026-03-15 |
| 발명자 | 사원2, 부팀장 |
| 청구항 | 8개 |
| 핵심 청구항 요약 | 96/384 well 마이크로플레이트의 라벨링·QR 자동 인쇄 + 실험 결과 자동 매핑 시스템 |

### 5. 셀-프리 단백질 발현 시스템 📝 출원 준비

| 항목 | 내용 |
|------|------|
| 잠정 명칭 | 셀-프리 단백질 발현 효율 최적화 시스템 |
| 발명자 후보 | 사원1, 팀장, 부팀장 |
| 예상 출원일 | 2026-05-22 |
| 청구항 초안 | 7개 (작성 중) |
| 비고 | PCT 동시 출원 검토 중 |

## IP 전략 요약

### 출원 vs 영업비밀 결정 기준

| 기술 유형 | 결정 |
|-----------|------|
| 수율·균일도 등 측정 가능한 성능 우위 | **특허 출원** (역설계 가능) |
| 제조 공정 내 노하우 (배지 조성 비율 등) | **영업비밀** (Omnis 비공개 카드) |
| AI 모델 가중치 | **영업비밀** + 모델 카드 등록 |

### 국제 출원 (PCT)

- 우선권 12개월 활용
- 우선 진입 국가: US, EP, JP, CN
- 5번 셀-프리 단백질 발현은 PCT 직접 출원 검토 중

### 라이선싱 정책

- **비독점 라이선스** 우선 (수익 다각화)
- **독점**은 신약 개발 등 대규모 투자 동반 시에만 검토
- 라이선싱 의사결정 RACI: 팀장(A) · 부팀장(R) · 사원1(C)
`,
    },
    {
      category: "지식재산권",
      title: "상표권·디자인권 현황",
      tags: ["상표", "디자인", "브랜드", "사용가이드"],
      content: `# 상표권 (Trademark)

## 등록·출원 현황

| 마크 | 분류 | 출원번호 | 상태 | 등록/출원일 |
|------|------|----------|------|-------------|
| **HADD Science** (워드마크) | 류 5/9/42 | 40-2026-0089012 | ✅ 등록 | 2025-12-04 |
| **HADD Science** (도형 결합) | 류 5/9/42 | 40-2026-0089013 | ✅ 등록 | 2025-12-04 |
| **OrgaMatrix™** | 류 5 | 40-2026-0123456 | ⏳ 심사 중 | 2026-02-18 |
| **RamanFlow™** | 류 9/42 | 40-2026-0123457 | ⏳ 심사 중 | 2026-02-18 |
| **CellChat AI** | 류 9/42 | 40-2026-0145678 | 📝 출원 준비 | 2026-05 예정 |

## 국제 출원 (마드리드 협정)

- HADD Science 워드마크 → US/EP/JP 마드리드 출원 (2026 Q3 검토)
- 비용 추정: 약 12,000천원 (3국 + 대리인 비용 포함)

# 디자인권 (Design)

| 명칭 | 출원번호 | 상태 | 출원일 |
|------|----------|------|--------|
| OrgaMatrix™ 키트 외관 | 30-2026-0034567 | ⏳ 심사 중 | 2026-03-08 |
| 제품 패키지 라벨 | 30-2026-0045678 | 📤 출원 | 2026-04-12 |
| 사용자 매뉴얼 표지 | 30-2026-0056789 | 📝 출원 검토 | - |

# 브랜드 사용 가이드 (사내 SOP v1.2)

## 워드마크 사용 규칙

- 영문 단독 사용 시: **HADD Science** (스페이스 1칸, 두 단어 모두 단음절 강조)
- 한글 병기 시: **HADD Science (하드사이언스)** — 첫 등장 시 1회만 병기
- 약어 사용: **HADD** (3회 이상 등장 시 두 번째부터 약어 가능)

## 컬러 팔레트

| 용도 | 이름 | HEX | RGB | 사용 비율 |
|------|------|-----|-----|----------:|
| Primary | Electric Blue | #2A2BFF | 42 / 43 / 255 | 60% |
| Secondary | Pure White | #FFFFFF | 255 / 255 / 255 | 30% |
| Accent | Slate Black | #0F172A | 15 / 23 / 42 | 8% |
| Alert | Amber | #F59E0B | 245 / 158 / 11 | 2% |

## 타이포그래피

- 국문: Pretendard Variable (700 / 500 / 400)
- 영문: Inter (700 / 500 / 400)
- 코드/모노: JetBrains Mono

## 로고 클리어 스페이스

- 워드마크 좌우/상하 최소 여백: 마크 높이의 50%
- 최소 크기: 인쇄물 12mm, 디지털 24px

## 금지 사항

- 로고 회전·기울임·그림자 효과
- 컬러 변경 (단색 그레이스케일은 허용)
- 다른 브랜드와 인접 배치 (로고 구분선 필수)

# 외부 사용 신청

- 미디어·기사 사용 시: 사원3에게 사전 통보 (Omnis "외부 노출 카드")
- 협력사 자료 사용 시: 라이선스 합의서 첨부 후 팀장 승인
`,
    },
    {
      category: "지식재산권",
      title: "논문·학회 발표 이력",
      tags: ["논문", "학회", "발표", "협력"],
      content: `# 논문·학회 발표 이력 (2025-2026)

## 게재 논문 (피어 리뷰)

| 저널 | IF | 제목 | 게재 시점 | 인용 (2026-04 기준) |
|------|---:|------|-----------|--------------------:|
| *J. Tissue Eng. Regen. Med.* | 4.5 | 3D 오가노이드 안정성 평가 — 균일도 CV 8.4% 달성 | 2026-03 | 12 |
| *Biomaterials Science* | 6.1 | RGD-헤파린 코팅 조성물의 세포 부착 효율 비교 | 2025-11 | 28 |
| *Anal. Chem.* (under review) | 7.4 | 라만 G-peak 기반 ML 분류 — 4단계 분화 식별 | 2026-04 투고 | - |

## 학회 발표

| 학회 | 형태 | 제목 | 시점 |
|------|------|------|------|
| 한국조직공학재생의학회 (TERMIS-KR 2025) | 포스터 | 마이크로웰 기반 오가노이드 균일도 향상 | 2025-09 |
| 한국바이오협회 신년 심포지엄 | 구두 | 초기 R&D 중소기업의 운영 모델 — 본 사례 | 2026-01 |
| 한국조직공학재생의학회 (TERMIS-KR 2026) | 구두 | 라만 분광 기반 세포 분류 자동화 | **2026-05-22 예정** |
| BIO KOREA 2026 | 부스 + 포스터 | OrgaMatrix™ 시연 + 새로운 코팅 조성물 | **2026-06-04~06 예정** |
| TERMIS World Congress 2026 (Lisbon) | 포스터 (검토) | 영문 abstract 작성 중 | **2026-09 예정** |

## 발표 자료 사내 보관

- 사내 NAS: \`/research/presentations/2025/\`, \`/research/presentations/2026/\`
- Omnis 연결 카드: 학회별 카드 1개 + 발표 후 회고 카드 1개

# 외부 협력 기관

## 공동 연구 (활성)

| 기관 | 분야 | 형태 | 시작일 | 상태 |
|------|------|------|--------|------|
| 서울대 의공학과 ○○○ 교수 | 오가노이드 + 미세유체 | 정부 과제 컨소시엄 | 2025-04 | 진행 중 (월 1회 미팅) |
| 한국생명공학연구원 (KRIBB) | 단백질 발현 시스템 | MOU + 시험분석 위탁 | 2025-11 | 진행 중 |
| 경희대 약학대학 △△△ 교수 | 라만 분광 + AI | 비공식 협력 | 2026-02 | 정식 MOU 검토 |

## 시험분석 위탁 (단발성)

| 기관 | 항목 | 횟수 | 비용 (천원) |
|------|------|----:|-----------:|
| 한국화학연구원 (KRICT) | 단백질 정제 | 2회 | 4,800 |
| KRIBB | 단백질 발현 효율 | 3회 | 7,200 |
| ㈜한국기술표준원 | RUO 등급 시험 | 1회 | 2,300 |

## 향후 협력 검토

- **국립암센터** — 오가노이드 응용 임상 자문 (2026 H2 미팅 예정)
- **삼성서울병원 임상의학연구소** — 환자 유래 오가노이드 (PDO) 협력 가능성
- **카이스트 바이오및뇌공학과** — 라만 + AI 알고리즘 박사 후 연구원 영입 검토

# 외부 발신 가이드

- 학회·논문 외부 노출 시 사원3에게 사전 통보 → Omnis "외부 노출 카드" 자동 등록
- 공저자 합의 RACI: 제1저자(R) · 교신저자(A) · 공저자(C) · 사원3(I, 행정 트래킹)
- 발표 자료 디자인은 부팀장이 검토 (브랜드 가이드 일관성 유지)
`,
    },
  ]

  for (const card of cards) {
    const categoryId = categoryByName[card.category]
    if (!categoryId) continue
    // UI(card-detail)는 `content.sections`를 읽으므로 처음부터 sections 형식으로 기록한다.
    // (예전에는 `{ markdown }`로 저장해 화면이 비어 보이는 문제가 있었음)
    await prisma.omnisCard.create({
      data: {
        categoryId,
        title: card.title,
        content: {
          sections: [
            {
              id: crypto.randomUUID(),
              type: "text",
              title: "",
              body: card.content,
            },
          ],
        } as object,
        tags: card.tags,
        updatedById: teamLead.id,
      },
    })
  }

  const context = await seedCompanyContext(projectByName["지원사업 — 바이오 소재 실증연구"].id)
  const crm = await seedCrm(teamLead.id)
  await seedOmnisTableAnswer(bMng.id)

  console.log(
    `✓ 익명 데모 시드 완료 — 사용자 ${users.length}, 카테고리 ${categories.length}, 프로젝트 ${projectDefs.length}, 업무 ${tasks.length}, Omnis 카드 ${cards.length}, ${context}, ${crm}`,
  )
}

// ─── 7-1. 옴니스 표 답변 — 복사 시험용(한글 · 워드 · PPT · 엑셀 붙여넣기) ──────────
// 부팀장의 옴니스 1:1 방 하나. 다른 시험이 세는 사람(팀장 · 사원1~3)의 방 수를 바꾸지 않게 부팀장에게 둔다.
// 표 · 굵게 · 목록 · 각주가 한 답에 다 있다 — components/omnis/answer-actions.tsx 의 복사 · 표 칸 복사를 이 답으로 본다
const DEMO_TABLE_ROOM_ID = "demo-omnis-table-answer"
async function seedOmnisTableAnswer(ownerId: string) {
  const system = await prisma.user.upsert({
    where: { id: "system" },
    update: {},
    create: { id: "system", name: "Omnis", passwordHash: "!", role: "MEMBER", isActive: false, position: "시스템" },
    select: { id: true },
  })
  const at = new Date(Date.now() - 2 * 60 * 60_000)
  await prisma.chatRoom.create({
    data: {
      id: DEMO_TABLE_ROOM_ID,
      name: "시험 — 표 답변 복사",
      kind: "OMNIS_DM",
      createdById: ownerId,
      lastMessageAt: new Date(at.getTime() + 60_000),
      members: { create: { userId: ownerId } },
    },
  })
  await prisma.chatMessage.create({
    data: { roomId: DEMO_TABLE_ROOM_ID, authorId: ownerId, content: "지원사업 세 건 진행 현황을 표로 정리해줘", createdAt: at },
  })
  const answer = [
    "지원사업 **세 건**의 진행 현황입니다 [1].",
    "",
    "| 사업 | 담당 | 단계 | 마감 |",
    "|---|---|---|---|",
    "| 바이오 소재 실증연구 | 사원1 | 서류 보완 [2] | 11월 14일 |",
    "| 공급망 안정화 | 부팀장 | 신청서 검토 | 11월 11일 |",
    "| 제품 B 인허가 | 부팀장 | 일정표 작성 | 11월 10일 |",
    "",
    "- 가장 급한 것은 **제품 B 인허가 일정표**입니다.",
    "- 바이오 소재 실증연구는 가산점 서류가 남았습니다 [2].",
  ].join("\n")
  const query = await prisma.omnisQuery.create({
    data: {
      userId: ownerId,
      question: "지원사업 세 건 진행 현황을 표로 정리해줘",
      answer,
      sources: [
        { id: crypto.randomUUID(), source: "TASK", sourceId: "demo", title: "지원사업 현황", sourceLabel: "업무", similarity: 0.9 },
        { id: crypto.randomUUID(), source: "TASK", sourceId: "demo-2", title: "가산점 서류", sourceLabel: "업무", similarity: 0.8 },
      ],
    },
  })
  await prisma.chatMessage.create({
    data: { roomId: DEMO_TABLE_ROOM_ID, authorId: system.id, content: answer, omnisQueryId: query.id, createdAt: new Date(at.getTime() + 60_000) },
  })
}

// ─── 8. 회사 Context (HADD DB → 회사·기록·시장·인력) — 가상 수치 ──────────
// 사업자번호·승인번호는 형식만 맞춘 가짜다. 서명·직인(StaffAsset)은 NAS 파일이 필요해 넣지 않는다.
const won = (n: number) => BigInt(n)
const day = (s: string) => new Date(`${s}T00:00:00Z`)

async function seedCompanyContext(grantProjectId: string) {
  await prisma.companyProfile.create({
    data: {
      id: "hadd",
      nameKo: "데모바이오 (익명)",
      nameEn: "Demo Bio",
      bizRegNo: "000-00-00000",
      bizType: "개인과세사업자",
      industry: "연구개발업 · 바이오 소재",
      industryCode: "70113",
      foundedOn: day("2024-11-01"),
      homepage: "https://example.com",
      hqAddress: "경기도 수원시 영통구 (데모 주소)",
      labAddress: "경기도 수원시 영통구 연구동 (데모 주소)",
      asOfDate: day("2026-09-01"),
    },
  })

  const years = [
    { year: 2024, basis: "CONFIRMED" as const, revenueKrw: won(38_200_000), revenueProductKrw: won(38_200_000), revenueServiceKrw: won(0), costOfSalesKrw: won(0), netIncomeKrw: won(-45_100_000), headcount: 2, accountLabel: "상품매출" },
    { year: 2025, basis: "CONFIRMED" as const, revenueKrw: won(746_100_000), revenueProductKrw: won(210_000_000), revenueServiceKrw: won(536_100_000), costOfSalesKrw: won(0), netIncomeKrw: won(-7_800_000), headcount: 4, accountLabel: "서비스수입" },
    { year: 2026, basis: "PLANNED" as const, revenueKrw: won(1_200_000_000), headcount: 7, note: "사업계획서 기준 목표" },
  ]
  for (const y of years) await prisma.companyYear.create({ data: y })

  const records = [
    { kind: "GRANT" as const, title: "바이오 소재 실증연구 지원사업", subject: "3D 오가노이드 키트 실증", organizer: "경기도 (데모 기관)", periodRaw: "2026.04 ~ 2026.12", startsOn: day("2026-04-01"), endsOn: day("2026-12-31"), fundingKrw: won(150_000_000), ownCashKrw: won(10_000_000), ownInKindKrw: won(20_000_000), role: "주관", status: "수행 중", grantNo: "DEMO-2026-001", source: "지원사업", projectId: grantProjectId },
    { kind: "GRANT" as const, title: "공급망 안정화 R&D", subject: "원료 국산화", organizer: "중소벤처기업부 (데모)", periodRaw: "2025.06 ~ 2026.05", startsOn: day("2025-06-01"), endsOn: day("2026-05-31"), fundingKrw: won(80_000_000), role: "참여", status: "종료", grantNo: "DEMO-2025-014", source: "지원사업" },
    { kind: "GRANT" as const, title: "초기창업 사업화 지원", organizer: "창업진흥원 (데모)", periodRaw: "2026", status: "계획", source: "노션" },
    { kind: "AWARD" as const, title: "업무 적용 우수사례 공모전", organizer: "경기도경제과학진흥원", prize: "최우수상", startsOn: day("2026-05-12"), status: "수상", source: "수상" },
    { kind: "EXHIBITION" as const, title: "BIO KOREA 2026", venue: "코엑스", startsOn: day("2026-06-04"), endsOn: day("2026-06-06"), status: "참가", source: "학회" },
    { kind: "EXHIBITION" as const, title: "한국조직공학재생의학회 추계학술대회", venue: "제주 ICC", startsOn: day("2026-10-22"), status: "예정", source: "학회" },
    { kind: "FORUM" as const, title: "바이오 스타트업 네트워킹 포럼", organizer: "경기바이오센터 (데모)", startsOn: day("2026-03-18"), source: "연혁" },
    { kind: "EDUCATION" as const, title: "AI 활용 노코드 데이터 분석 과정", organizer: "GBSA 아카데미", startsOn: day("2026-04-08"), status: "수료", source: "연혁" },
    { kind: "MILESTONE" as const, title: "기업부설연구소 설립", startsOn: day("2025-07-08"), category: "인증", source: "연혁" },
    { kind: "MILESTONE" as const, title: "벤처기업 확인", startsOn: day("2025-09-14"), category: "인증", source: "연혁" },
  ]
  for (const [i, r] of records.entries()) {
    await prisma.companyRecord.create({ data: { dedupeKey: `demo-${i + 1}`, ...r } })
  }

  const market = [
    { name: "오가노이드랩 (가상)", country: "대한민국", segment: "오가노이드", products: "간 오가노이드 키트", industry: "바이오", foundedRaw: "2019", headcountRaw: "35명", animalAlternative: true },
    { name: "셀매트릭스 (가상)", country: "대한민국", segment: "생체소재", products: "ECM 코팅 플레이트", industry: "바이오 소재", foundedRaw: "2016", revenueRaw: "약 40억", animalAlternative: true },
    { name: "Organo Systems (fictional)", country: "미국", segment: "오가노이드", products: "Organoid-on-chip", industry: "Biotech", foundedRaw: "2014", animalAlternative: true },
    { name: "RamanScope (fictional)", country: "독일", segment: "분석 장비", products: "라만 분광 분석 SW", industry: "Analytical", foundedRaw: "2011", animalAlternative: false },
    { name: "바이오칩스 (가상)", country: "대한민국", segment: "장기칩", products: "폐 장기칩", industry: "바이오", foundedRaw: "2021", headcountRaw: "12명", animalAlternative: true },
  ]
  for (const m of market) await prisma.marketCompany.create({ data: { ...m, source: "demo" } })

  // 인력 — 데모 계정 5인과 연결. 연락처·생년월일은 넣지 않는다
  const staff = [
    { name: "팀장", position: "대표", haddRole: "CEO", duties: "경영 총괄 · 과제 수주", joinedOn: "2024-11-01", insured: true },
    { name: "부팀장", position: "이사", haddRole: "COO", duties: "인허가 · 회계", joinedOn: "2025-02-03", insured: true },
    { name: "사원1", position: "연구원", haddRole: "AI개발", duties: "시스템 운영 · 문서화", joinedOn: "2025-05-06", insured: true },
    { name: "사원2", position: "연구원", haddRole: "연구", duties: "실험 · 시제품", joinedOn: "2025-09-01", insured: true },
    { name: "사원3", position: "주임", haddRole: "행정", duties: "행정 · 외부 커뮤니케이션", joinedOn: "2026-02-02", insured: false },
  ]
  for (const s of staff) {
    const user = await prisma.user.findUniqueOrThrow({ where: { name: s.name } })
    await prisma.staffProfile.create({
      data: { ...s, joinedOn: day(s.joinedOn), affiliation: "데모바이오", userId: user.id },
    })
  }
  await prisma.staffProfile.create({
    data: { name: "전직원A", affiliation: "데모바이오", position: "연구원", employment: "FORMER" },
  })

  return `회사기록 ${records.length}, 연도 ${years.length}, 시장 ${market.length}, 인력 ${staff.length + 1}`
}

// ─── 9. CRM · 세금계산서 — 가상 거래처 ─────────────────────────────
// 세금계산서 PDF 는 NAS 에 없다 — 데모에서는 파일 열기를 막는다(lib/demo).
async function seedCrm(uploadedById: string) {
  const orgs = [
    { code: "ORG001", name: "가나대학교 산학협력단", type: "UNIVERSITY" as const, bizRegNo: "100-82-00001" },
    { code: "ORG002", name: "다라생명연구원", type: "RESEARCH" as const, bizRegNo: "100-82-00002" },
    { code: "ORG003", name: "(주)마바제약", type: "COMPANY" as const, bizRegNo: "100-81-00003" },
    { code: "ORG004", name: "사아병원 임상연구소", type: "HOSPITAL" as const, bizRegNo: "100-82-00004" },
  ]
  const org: Record<string, string> = {}
  for (const o of orgs) org[o.code] = (await prisma.crmOrg.create({ data: o })).id

  const contacts = [
    { code: "CT001", orgId: org.ORG001, name: "김교수", title: "교수" },
    { code: "CT002", orgId: org.ORG002, name: "이연구원", title: "선임연구원" },
    { code: "CT003", orgId: org.ORG003, name: "박팀장", title: "구매팀장" },
    { code: "CT004", orgId: org.ORG004, name: "최박사", title: "책임연구원" },
  ]
  const contact: Record<string, string> = {}
  for (const c of contacts) contact[c.code] = (await prisma.crmContact.create({ data: c })).id

  const membership = await prisma.crmMembership.create({
    data: { code: "HRP260001", orgId: org.ORG001, contactId: contact.CT001 },
  })

  const material = await prisma.crmProduct.create({
    data: { code: "PRD001", name: "코팅 원료", spec: "분말", kind: "원료", isMaterial: true, stockUnit: "GRAM" },
  })
  const kit = await prisma.crmProduct.create({
    data: { code: "PRD002", name: "오가노이드 키트", spec: "96well", kind: "키트", unitPrice: 450_000 },
  })
  const plate = await prisma.crmProduct.create({
    data: { code: "PRD003", name: "코팅 플레이트", spec: "24well", kind: "소모품", unitPrice: 120_000 },
  })
  // 젤 타입 두 줄(2026-11-25) — 재고는 (타입, 농도) 마다 총 ml
  const gelAdd = await prisma.crmProduct.create({
    data: { code: "PRD004", name: "애드젤 (ADD GEL)", stockUnit: "ML", gelType: "ADDGEL", note: "젤 타입 — 재고는 (농도 %, 총 ml) 로 센다" },
  })
  await prisma.crmProduct.create({
    data: { code: "PRD005", name: "라이브젤 (LiVEGEL)", stockUnit: "ML", gelType: "LIVEGEL", note: "젤 타입 — 재고는 (농도 %, 총 ml) 로 센다" },
  })

  const quotes = [
    { code: "HADD260812-001", quotedAt: day("2026-08-12"), orgId: org.ORG001, contactId: contact.CT001, membershipId: membership.id, discountAmount: 400_000, status: "DONE" as const, taxInvoicedAt: day("2026-08-20"), items: [{ productId: kit.id, quantity: 4, unitPrice: 450_000 }] },
    { code: "HADD260903-001", quotedAt: day("2026-09-03"), orgId: org.ORG003, contactId: contact.CT003, status: "SENT" as const, items: [{ productId: kit.id, quantity: 10, unitPrice: 430_000 }, { productId: plate.id, quantity: 20, unitPrice: 120_000 }] },
    { code: "HADD260910-001", quotedAt: day("2026-09-10"), orgId: org.ORG002, contactId: contact.CT002, status: "DRAFT" as const, items: [{ productId: plate.id, quantity: 5, unitPrice: 120_000 }] },
  ]
  const quote: Record<string, string> = {}
  for (const { items, ...q } of quotes) {
    quote[q.code] = (
      await prisma.crmQuote.create({
        data: { ...q, items: { create: items.map((it, i) => ({ ...it, sortOrder: i })) } },
      })
    ).id
  }

  const sample = await prisma.crmSampleRequest.create({
    data: { code: "HADD260825-001", requestedAt: day("2026-08-25"), orgId: org.ORG004, contactId: contact.CT004, productId: plate.id, request: "코팅 플레이트 시험용 2장", referral: "학회 부스", status: "SENT", sentAt: day("2026-08-28") },
  })
  await prisma.crmSampleRequest.create({
    data: { code: "HADD260911-001", requestedAt: day("2026-09-11"), orgId: org.ORG002, contactId: contact.CT002, productId: kit.id, request: "키트 1세트 평가", status: "PENDING" },
  })

  await prisma.crmStockMove.create({ data: { movedAt: day("2026-08-01"), productId: kit.id, direction: "IN", quantity: 30, note: "초기 재고" } })
  await prisma.crmStockMove.create({ data: { movedAt: day("2026-08-01"), productId: plate.id, direction: "IN", quantity: 50, note: "초기 재고" } })
  await prisma.crmStockMove.create({ data: { movedAt: day("2026-08-01"), productId: material.id, direction: "IN", quantity: 500, note: "원료 입고 (g)" } })

  // 생산 — 애드젤 1% 40ml, 원료 = 1/100 × 40ml = 0.4g(농도는 g/100ml). 개수는 세지 않는다
  const production = await prisma.crmProduction.create({
    data: {
      code: "MFG001", producedAt: day("2026-08-05"), productId: gelAdd.id, concentrationPct: 1, totalMl: 40,
      materialId: material.id, materialGrams: 0.4,
    },
  })
  await prisma.crmStockMove.create({ data: { movedAt: day("2026-08-05"), productId: gelAdd.id, direction: "IN", quantity: 40, concentrationPct: 1, productionId: production.id, note: "생산 MFG001" } })
  await prisma.crmStockMove.create({ data: { movedAt: day("2026-08-05"), productId: material.id, direction: "OUT", quantity: 0.4, productionId: production.id, note: "생산 MFG001" } })

  const shipments = [
    { code: "SH001", shippedAt: day("2026-08-21"), orgId: org.ORG001, productId: kit.id, quantity: 4, kind: "SALE" as const, status: "DELIVERED" as const, quoteId: quote["HADD260812-001"] },
    { code: "SH002", shippedAt: day("2026-08-28"), orgId: org.ORG004, productId: plate.id, quantity: 2, kind: "SAMPLE" as const, status: "DELIVERED" as const, sampleRequestId: sample.id },
  ]
  for (const s of shipments) {
    const shipment = await prisma.crmShipment.create({ data: s })
    await prisma.crmStockMove.create({ data: { movedAt: s.shippedAt, productId: s.productId, direction: "OUT", quantity: s.quantity!, shipmentId: shipment.id } })
  }

  const supplier = { supplierBizNo: "000-00-00000", supplierName: "데모바이오 (익명)" }
  const invoices = [
    { approvalNo: "20260820-10000000-00000001", issuedOn: day("2026-08-20"), buyer: orgs[0], orgId: org.ORG001, quoteId: quote["HADD260812-001"], items: [{ name: "오가노이드 키트", spec: "96well", quantity: 4, unitKrw: 350_000, supply: 1_400_000, category: "제품" }] },
    { approvalNo: "20260731-10000000-00000002", issuedOn: day("2026-07-31"), buyer: orgs[2], orgId: org.ORG003, quoteId: null, items: [{ name: "세포 분석 위탁 용역", spec: null, quantity: 1, unitKrw: 12_000_000, supply: 12_000_000, category: "용역" }] },
    { approvalNo: "20260630-10000000-00000003", issuedOn: day("2026-06-30"), buyer: orgs[1], orgId: org.ORG002, quoteId: null, items: [{ name: "코팅 플레이트", spec: "24well", quantity: 30, unitKrw: 120_000, supply: 3_600_000, category: "제품" }, { name: "배송비", spec: null, quantity: 1, unitKrw: 50_000, supply: 50_000, category: "용역" }] },
  ]
  for (const inv of invoices) {
    const supply = inv.items.reduce((s, it) => s + it.supply, 0)
    const tax = Math.round(supply / 10)
    await prisma.taxInvoice.create({
      data: {
        approvalNo: inv.approvalNo,
        direction: "SALE",
        issuedOn: inv.issuedOn,
        ...supplier,
        buyerBizNo: inv.buyer.bizRegNo,
        buyerName: inv.buyer.name,
        supplyKrw: won(supply),
        taxKrw: won(tax),
        totalKrw: won(supply + tax),
        orgId: inv.orgId,
        quoteId: inv.quoteId,
        objectKey: `tax-invoices/demo/${inv.approvalNo}.pdf`,
        fileName: `세금계산서_${inv.approvalNo}.pdf`,
        readBy: "text",
        checks: { itemsSumMatches: true, totalMatches: true, problems: [] },
        uploadedById,
        items: {
          create: inv.items.map((it, i) => ({
            lineNo: i + 1,
            name: it.name,
            spec: it.spec,
            quantity: it.quantity,
            unitKrw: won(it.unitKrw),
            supplyKrw: won(it.supply),
            taxKrw: won(Math.round(it.supply / 10)),
            category: it.category,
          })),
        },
      },
    })
  }

  return `CRM 거래처 ${orgs.length}·견적 ${quotes.length}·세금계산서 ${invoices.length}`
}

main()
  .catch((e) => {
    console.error(e)
    process.exit(1)
  })
  .finally(async () => {
    await prisma.$disconnect()
  })
