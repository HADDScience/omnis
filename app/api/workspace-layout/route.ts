import { NextRequest, NextResponse } from "next/server"
import { prisma } from "@/lib/db"
import { authWithIntern as auth } from "@/lib/auth"
import { WorkspaceLayoutPatchSchema } from "@/lib/nav-collapse"

export async function GET() {
  const session = await auth()
  if (!session?.user?.id) {
    return NextResponse.json({ error: "인증 필요" }, { status: 401 })
  }

  const user = await prisma.user.findUnique({
    where: { id: session.user.id },
    select: { workspaceLayout: true },
  })

  return NextResponse.json({ layout: user?.workspaceLayout ?? null })
}

export async function PUT(req: NextRequest) {
  const session = await auth()
  if (!session?.user?.id) {
    return NextResponse.json({ error: "인증 필요" }, { status: 401 })
  }

  const { layout } = await req.json()

  await prisma.user.update({
    where: { id: session.user.id },
    data: { workspaceLayout: layout },
  })

  return NextResponse.json({ ok: true })
}

/**
 * 칸 몇 개만 합친다(서버에서 jsonb 로) — 읽고 합쳐 다시 쓰는 PUT 과 달리, 같은 때 다른 기기 · 다른 기능이 쓴 칸을 덮지 않는다.
 * 받는 칸은 lib/nav-collapse.ts WorkspaceLayoutPatchSchema 에 적은 것뿐(지금은 PC nav 접힘)
 */
export async function PATCH(req: NextRequest) {
  const session = await auth()
  if (!session?.user?.id) {
    return NextResponse.json({ error: "인증 필요" }, { status: 401 })
  }
  const body = (await req.json().catch(() => null)) as { patch?: unknown } | null
  const parsed = WorkspaceLayoutPatchSchema.safeParse(body?.patch)
  if (!parsed.success) {
    return NextResponse.json({ error: "바꿀 수 없는 칸입니다" }, { status: 400 })
  }
  // 저장된 값이 객체가 아니면(비었거나 옛 꼴) 빈 객체에서 시작한다
  await prisma.$executeRaw`
    UPDATE "User"
       SET "workspaceLayout" = (CASE WHEN jsonb_typeof("workspaceLayout") = 'object' THEN "workspaceLayout" ELSE '{}'::jsonb END) || ${JSON.stringify(parsed.data)}::jsonb
     WHERE "id" = ${session.user.id}`
  return NextResponse.json({ ok: true })
}
