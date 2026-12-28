import { PrismaClient } from "../generated/prisma/client"
import type { Prisma } from "../generated/prisma/client"

const globalForPrisma = globalThis as unknown as {
  prisma: PrismaClient | undefined
}

// 단위 시험은 globalThis.prisma 에 가짜를 먼저 넣는다 — 있으면 그것을 쓴다(가짜에는 $extends 가 없어 확장도 건너뛴다)
const base = globalForPrisma.prisma ?? new PrismaClient()

if (process.env.NODE_ENV !== "production") globalForPrisma.prisma = base

/**
 * 공개 범위를 보지 않는 클라이언트 — 「참여자만」 업무(Task.visibility = MEMBERS)도 읽는다.
 * 부르는 쪽이 그 사람이 참여자인지(lib/task-visibility.ts taskVisibleWhere) 먼저 확인한 자리에서만 쓴다.
 * 쓰기 · 재구성 · 알림처럼 업무에 이미 권한이 확인된 뒤의 내부 처리도 이것을 쓴다
 */
export const prismaAll = base

/** 업무를 읽는 질의에 붙는 조건 — 「참여자만」 업무는 기본으로 어디에도 나오지 않는다 */
const PUBLIC_TASK = { visibility: "PUBLIC" } as const

export function andPublic<T extends { where?: unknown }>(args: T): T {
  const where = (args.where ?? {}) as Prisma.TaskWhereInput
  return { ...args, where: { ...where, AND: [...(Array.isArray(where.AND) ? where.AND : where.AND ? [where.AND] : []), PUBLIC_TASK] } }
}

/**
 * 기본 클라이언트 — 업무(Task)를 읽는 모든 질의가 「공개」 업무만 본다(2026-12-28, 업무별 「참여자만」).
 * 목록 · 검색 · AI 근거 · 지표 · 알림 어디서 업무를 읽어도 「참여자만」 업무는 빠진다(닫힌 쪽이 기본).
 * 참여자에게 보여 줄 자리(업무 상세 · 업무방 · 내 업무 목록 · MCP get_task 등)는 prismaAll + taskVisibleWhere 로 연다.
 * 관계로 딸려 오는 업무(include: { task })와 원시 SQL 은 거르지 않는다 — 글 · 파일 쪽 조건(lib/chat-rooms.ts · lib/file-access.ts)이 막는다
 */
// 질의만 바꾸는 확장이라 모양은 PrismaClient 와 같다 — 기존 코드의 Prisma.TransactionClient 타입이 그대로 맞도록 PrismaClient 로 본다
export const prisma = (typeof base.$extends !== "function" ? base : base.$extends({
  name: "task-visibility",
  query: {
    task: {
      findMany: ({ args, query }) => query(andPublic(args)),
      findFirst: ({ args, query }) => query(andPublic(args)),
      findFirstOrThrow: ({ args, query }) => query(andPublic(args)),
      findUnique: ({ args, query }) => query(andPublic(args) as typeof args),
      findUniqueOrThrow: ({ args, query }) => query(andPublic(args) as typeof args),
      count: ({ args, query }) => query(andPublic(args)),
      aggregate: ({ args, query }) => query(andPublic(args)),
      groupBy: ({ args, query }) => query(andPublic(args) as typeof args),
    },
  },
})) as unknown as PrismaClient
