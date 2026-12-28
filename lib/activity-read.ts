// 활동 기록 읽기 — 화면(app/api/activity)과 도구(list_activity)가 같이 부른다.
// 로그인 · 비밀번호 · 관리자 감사 같은 사람별 보안 기록은 늘 뺀다(lib/login-guard.ts PRIVATE_ACTIVITY_ENTITIES).
import { prisma, prismaAll } from "@/lib/db"
import { PRIVATE_ACTIVITY_ENTITIES } from "@/lib/login-guard"
import { NOT_BY_TEST_ACCOUNT } from "@/lib/test-accounts"

export async function listActivity(input: { entity?: string; entityId?: string; take?: number }) {
  const take = Math.min(Math.max(Number(input.take ?? 10) || 10, 1), 50)
  if (input.entity && PRIVATE_ACTIVITY_ENTITIES.includes(input.entity)) return []
  // 「참여자만」 업무의 활동(제목에 업무 이름이 든다)은 피드에 올리지 않는다(lib/task-visibility.ts). 보는 사람을 받지 않는 함수라 모두에게서 뺀다
  const hidden = (await prismaAll.task.findMany({ where: { visibility: "MEMBERS" }, select: { id: true } })).map((t) => t.id)
  return prisma.activityLog.findMany({
    where: {
      ...(hidden.length ? { NOT: { entity: { in: ["task", "Task", "TASK"] }, entityId: { in: hidden } } } : {}),
      entity: input.entity ?? { notIn: PRIVATE_ACTIVITY_ENTITIES },
      ...(input.entityId ? { entityId: input.entityId } : {}),
      // 시험 계정(lib/test-accounts.ts)의 활동은 피드에 올리지 않는다
      ...NOT_BY_TEST_ACCOUNT,
    },
    orderBy: { createdAt: "desc" },
    take,
    include: { user: { select: { name: true } } },
  })
}
