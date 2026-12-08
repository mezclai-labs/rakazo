import type { Actor } from "@rakazo/contracts";
import {
  MCP_DISABLED_BY_SPACE_POLICY,
  mcpServerToolKeys,
  spaceToolAllowed,
} from "@rakazo/contracts";
import { ClientError } from "@rakazo/core";
import type { Prisma } from "@rakazo/db";
import { availableInSpace, isRecordNotFound, lockSpacePolicy, readSpacePolicy } from "@rakazo/db";
import { mcpAssignmentDto } from "../integrations/mcp-servers.js";
import type { RouterContext } from "./context.js";

function toolAccessAssignment(actor: Actor, id: string): Prisma.BotMcpServerWhereUniqueInput {
  return {
    id,
    userId: actor.userId,
    spaceId: actor.spaceId,
    bot: { spaceId: actor.spaceId, archivedAt: null },
    server: availableInSpace(actor),
  };
}

async function assertBotToolAccessAllowed(
  db: Parameters<typeof readSpacePolicy>[0],
  actor: Actor,
  server: { id: string; installId: string | null },
) {
  const { allowedTools } = await readSpacePolicy(db, actor.spaceId);
  // Unlike a Space owner's management probe, a bot is always bound by the allowlist.
  if (!spaceToolAllowed(allowedTools, mcpServerToolKeys(server))) {
    throw new ClientError(
      "FORBIDDEN",
      "MCP disabled by space policy",
      MCP_DISABLED_BY_SPACE_POLICY,
    );
  }
}

export function mcpToolAccessRoutes({ authed, deps, probeToolCatalog }: RouterContext) {
  return {
    toolNames: authed.mcp.assignments.toolNames.handler(async ({ context: { actor }, input }) => {
      const assignment = await deps.prisma.botMcpServer.findUnique({
        where: toolAccessAssignment(actor, input.id),
        include: { server: true },
      });
      if (!assignment) throw new ClientError("NOT_FOUND", "Resource not found");
      await assertBotToolAccessAllowed(deps.prisma, actor, assignment.server);
      return probeToolCatalog(assignment.server, actor, "toolNames");
    }),
    setToolAccess: authed.mcp.assignments.setToolAccess.handler(
      async ({ context: { actor }, input }) => {
        try {
          return await deps.prisma.$transaction(async (tx) => {
            await lockSpacePolicy(tx, actor.spaceId);
            const where = toolAccessAssignment(actor, input.id);
            const assignment = await tx.botMcpServer.findUnique({
              where,
              select: { server: { select: { id: true, installId: true } } },
            });
            if (!assignment) throw new ClientError("NOT_FOUND", "Resource not found");
            await assertBotToolAccessAllowed(tx, actor, assignment.server);
            return mcpAssignmentDto(
              await tx.botMcpServer.update({
                where,
                data: { allowAllTools: input.allowAllTools, allowedTools: input.allowedTools },
              }),
            );
          });
        } catch (error) {
          if (isRecordNotFound(error)) throw new ClientError("NOT_FOUND", "Resource not found");
          throw error;
        }
      },
    ),
  };
}
