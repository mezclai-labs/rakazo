import { listBotMcpAssignments, organizationToolAllowed } from "@rakazo/adapters";
import { ClientError } from "@rakazo/core";
import {
  assertEditableBotInSpace,
  canViewBot,
  IsolationError,
  withMcpApprovalTransaction,
} from "@rakazo/db";
import { markExpectedFailure } from "@rakazo/logging/hono";
import { lockApprovalServers, lockMcpAssignments } from "../integrations/mcp-approval.js";
import { botMcpToolServerDto, MCP_OAUTH_PENDING_MESSAGE } from "../integrations/mcp-servers.js";
import type { RouterContext } from "./context.js";

/**
 * Each person's MCP tool switches for a bot, from its settings panel. The servers are the ones
 * the bot gets in that person's runs, read by the lookup runs use, and a save changes only that
 * person's row for one bot and one server.
 */
export function botMcpToolRoutes(ctx: RouterContext) {
  const { deps, authed, mcpOAuth, mcpAwaitsOAuth, probeMcpServer } = ctx;
  return {
    botMcpTools: {
      servers: authed.botMcpTools.servers.handler(async ({ context, input }) => {
        const { actor } = context;
        // Only a bot this person can see, as for the bot's other MCP settings.
        if (!(await canViewBot(deps.prisma, actor, input.botId))) throw new IsolationError();
        const bot = { id: input.botId };
        // The same list runs take their tools from, so the panel shows exactly those servers.
        const assignments = await listBotMcpAssignments(deps.prisma, {
          spaceId: actor.spaceId,
          userId: actor.userId,
          botId: bot.id,
        });
        return assignments
          .map(botMcpToolServerDto)
          .sort((a, b) => a.name.localeCompare(b.name) || a.serverId.localeCompare(b.serverId));
      }),
      tools: authed.botMcpTools.tools.handler(async ({ context, input }) => {
        const { actor } = context;
        // Only a bot this person can see, as for the bot's other MCP settings.
        if (!(await canViewBot(deps.prisma, actor, input.botId))) throw new IsolationError();
        const bot = { id: input.botId };
        // Checked before anything starts: only a server this bot gets in the viewer's runs,
        // which for a member includes the organization's servers they can use.
        const server = (
          await listBotMcpAssignments(deps.prisma, {
            spaceId: actor.spaceId,
            userId: actor.userId,
            botId: bot.id,
          })
        ).find((assignment) => assignment.serverId === input.serverId)?.server;
        if (!server) throw new ClientError("NOT_FOUND", "Resource not found");
        if (await mcpAwaitsOAuth(server, actor, await mcpOAuth.summaryFor(server, actor))) {
          throw new ClientError("CONFLICT", MCP_OAUTH_PENDING_MESSAGE);
        }
        const probe = await probeMcpServer(server, actor, { recordHealth: false });
        if (!probe.offered) {
          markExpectedFailure();
          throw new ClientError(
            "SERVICE_UNAVAILABLE",
            probe.message ?? "Could not check this MCP server",
          );
        }
        // A tool the organization admin left out never reaches the bot, so it gets no switch.
        return probe.offered.filter((tool) => organizationToolAllowed(server, tool.name));
      }),
      set: authed.botMcpTools.set.handler(async ({ context, input }) => {
        const { actor } = context;
        const owner = { spaceId: actor.spaceId, userId: actor.userId };
        const allowedTools = input.allowAllTools ? [] : [...new Set(input.allowedTools)];
        // The same transaction as mcp.assignments.replace, which takes these locks too: a save that
        // waits behind it, or behind agents or approve, gets the longer timeout and the retry.
        return withMcpApprovalTransaction(deps.prisma, async (tx) => {
          // Like the bot's MCP server choice (mcp.assignments.replace): only someone who can
          // edit the bot changes its switches, even though the row is their own.
          const bot = await assertEditableBotInSpace(tx, actor, input.botId, {
            ignorePrivateMode: true,
          });
          // The same locks in the same order as mcp.assignments.replace. The server's lock holds
          // against a change to who can use it, so a bot that just lost an every-bot server
          // never gets a row back from here.
          await lockMcpAssignments(tx, actor);
          await lockApprovalServers(tx, actor, [input.serverId]);
          const current = (await listBotMcpAssignments(tx, { ...owner, botId: bot.id })).find(
            (assignment) => assignment.serverId === input.serverId,
          );
          // Switches can only narrow what the bot already gets. They never add a server.
          if (!current) throw new IsolationError();
          // Only this person's row for this bot and server: other servers, people and bots stay.
          // An every-bot server gets its first row here, which keeps the bot ticked if the
          // server later goes to chosen bots (accepted, spec section 3).
          const row = await tx.botMcpServer.upsert({
            where: {
              botId_serverId_userId: {
                botId: bot.id,
                serverId: input.serverId,
                userId: actor.userId,
              },
            },
            update: { allowAllTools: input.allowAllTools, allowedTools },
            create: {
              ...owner,
              botId: bot.id,
              serverId: input.serverId,
              allowAllTools: input.allowAllTools,
              allowedTools,
            },
          });
          return botMcpToolServerDto({ ...row, server: current.server });
        });
      }),
    },
  };
}
