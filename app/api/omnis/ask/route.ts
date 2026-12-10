import { GeminiQuotaError } from "@/lib/gemini-usage"
import { NextRequest, NextResponse } from "next/server"
import { z } from "zod"
import { authWithIntern as auth } from "@/lib/auth"
import { prisma } from "@/lib/db"
import { apiError, parseJson } from "@/lib/api"
import { askOmnis } from "@/lib/omnis-ask"
import { resolveCaller } from "@/lib/omnis-mcp"
import { isTestAccount, runAsActor } from "@/lib/test-accounts"

export const runtime = "nodejs"
// 도구 루프는 이 시간 안에서 멈추고 찾은 결과로 답한다(lib/omnis-ask.ts ASK_TIME_BUDGET_MS = 100초)
export const maxDuration = 120

const askSchema = z.object({
  question: z
    .string()
    .trim()
    .min(2, "질문을 2자 이상 입력해 주세요")
    .max(500, "질문이 너무 깁니다 (500자 이내)"),
})

/** 로그인한 사용자의 최근 질문 내역을 최신순으로 반환한다. */
export async function GET() {
  const session = await auth()
  if (!session?.user?.id) {
    return apiError(401, "인증 필요")
  }

  const queries = await prisma.omnisQuery.findMany({
    where: { userId: session.user.id },
    orderBy: { createdAt: "desc" },
    take: 30,
  })
  return NextResponse.json(queries)
}

/**
 * 누가 묻나 — 로그인 세션, 없으면 MCP 개인 토큰(Bearer). 토큰은 **시험 계정만** 받는다(lib/test-accounts.ts):
 * 에이전트가 운영에서 측정 · 회귀 질문을 할 때 쓰는 입구라, 사람 계정의 토큰으로 이 화면 입구를 열지 않는다
 * (사람은 MCP 의 ask_omnis 를 쓴다)
 */
async function askerOf(req: NextRequest): Promise<string | null> {
  const session = await auth()
  if (session?.user?.id) return session.user.id
  const authz = req.headers.get("authorization")
  if (!authz) return null
  const caller = await resolveCaller(authz)
  if (!caller || caller.scope === "workbench") return null
  return (await isTestAccount(caller.userId)) ? caller.userId : null
}

export async function POST(req: NextRequest) {
  const userId = await askerOf(req)
  if (!userId) {
    return apiError(401, "인증 필요")
  }

  if (!process.env.GEMINI_API_KEY) {
    return apiError(503, "AI 기능이 비활성화되어 있습니다")
  }

  const body = await parseJson(req)
  if (!body) return apiError(400, "잘못된 JSON 요청")
  const parsed = askSchema.safeParse(body)
  if (!parsed.success) {
    return apiError(400, parsed.error.issues[0]?.message ?? "잘못된 요청입니다", parsed.error.flatten())
  }
  const { question } = parsed.data

  try {
    return NextResponse.json(await runAsActor(userId, () => askOmnis(question, userId)))
  } catch (err) {
    // 사람별 · 회사 AI 예산(또는 Gemini 일일 한도)에 닿았다 — 사람에게 보일 문장으로
    if (err instanceof GeminiQuotaError) return apiError(429, err.userMessage)
    console.error("[omnis/ask] 오류", err)
    return apiError(500, "답변 생성 중 오류가 발생했습니다")
  }
}
