import type { Tool } from "@modelcontextprotocol/sdk/types.js";
import type { AdapterContext } from "@rakazo/adapter-kit";
import type { PrismaClient } from "@rakazo/db";
import { usableMcpServerIn } from "@rakazo/db";
import { getLogger } from "@rakazo/logging";
import { mcpToolFields } from "../integrations/mcp-tool-metadata.js";

export function organizationToolAllowed(server: { organizationTools: unknown }, tool: string) {
  const allowed = server.organizationTools;
  return allowed == null || (Array.isArray(allowed) && allowed.includes(tool));
}

export function botToolAllowed(
  assignment: { allowAllTools: boolean; allowedTools: unknown },
  tool: string,
): boolean {
  return (
    assignment.allowAllTools ||
    (Array.isArray(assignment.allowedTools) && assignment.allowedTools.includes(tool))
  );
}

export function mcpToolAllowed(
  assignment: {
    allowAllTools: boolean;
    allowedTools: unknown;
    server: { organizationTools: unknown };
  },
  tool: string,
): boolean {
  return organizationToolAllowed(assignment.server, tool) && botToolAllowed(assignment, tool);
}

/** A server every agent may use acts as an assignment that allows all its tools. */
function sharedMcpAssignment<Server extends { id: string }>(server: Server) {
  return { serverId: server.id, allowAllTools: true, allowedTools: [] as unknown, server };
}

export async function currentMcpAssignment(
  prisma: Pick<PrismaClient, "botMcpServer" | "mcpServer" | "spacePolicy">,
  serverId: string,
  context: AdapterContext,
) {
  if (!context.botId) return null;
  const usable = await usableMcpServerIn(prisma, context);
  return (
    (await prisma.botMcpServer.findFirst({
      where: {
        botId: context.botId,
        serverId,
        spaceId: context.spaceId,
        userId: context.userId,
        server: usable,
      },
      include: { server: true },
    })) ??
    (await prisma.mcpServer
      .findFirst({ where: { ...usable, id: serverId, allBots: true } })
      .then((server) => (server ? sharedMcpAssignment(server) : null)))
  );
}

type AssignmentDb = Pick<PrismaClient, "botMcpServer" | "mcpServer" | "spacePolicy">;

/**
 * The MCP servers a bot gets for the person running it, each with that person's tool switches.
 * These are the servers chosen for the bot, plus the servers every bot may use that this person
 * has no row for on this bot. A member's own server can use the same slug as an organization's
 * server. Then the organization's server is left out until one of the two is renamed, except in
 * a pinned watch, which tells the two apart by route. Runs list tools from this, so anything that
 * shows a bot's servers must use it too.
 */
export async function listBotMcpAssignments(
  prisma: AssignmentDb,
  context: { spaceId: string; userId: string; botId: string; pinnedWatch?: boolean },
) {
  const usable = await usableMcpServerIn(prisma, context);
  const [assigned, shared] = await Promise.all([
    prisma.botMcpServer.findMany({
      where: {
        botId: context.botId,
        spaceId: context.spaceId,
        userId: context.userId,
        // A server no longer available in this space stays assigned but unused until it is again.
        server: usable,
      },
      include: { server: true },
    }),
    prisma.mcpServer.findMany({
      where: {
        ...usable,
        allBots: true,
        assignments: {
          none: { botId: context.botId, spaceId: context.spaceId, userId: context.userId },
        },
      },
    }),
  ]);
  const all = [...assigned, ...shared.map(sharedMcpAssignment)];
  if (context.pinnedWatch) return all;
  const ownSlugs = new Set(
    all.filter((item) => !item.server.organizationId).map((item) => item.server.slug),
  );
  return all.filter((item) => !item.server.organizationId || !ownSlugs.has(item.server.slug));
}

/**
 * Stale allowlist entries are filtered out below with no error. Discovery already has the
 * live tool list, so compare once and warn when string allowlist names are missing from the
 * server. Non-string JSON values are ignored for both the missing list and the ratio.
 */
export function allowlistDrift(
  allowedTools: unknown,
  offered: Array<{ name: string }>,
): { missing: string[]; offered: number; stringAllowedCount: number } {
  const names = new Set(offered.map((tool) => tool.name));
  const allowed = Array.isArray(allowedTools) ? allowedTools : [];
  const stringAllowed = allowed.filter((name): name is string => typeof name === "string");
  return {
    missing: stringAllowed.filter((name) => !names.has(name)),
    offered: names.size,
    stringAllowedCount: stringAllowed.length,
  };
}

export function reportAllowlistDrift(
  assignment: { allowAllTools: boolean; allowedTools: unknown; server: { slug: string } },
  offered: Array<{ name: string }>,
  context: { spaceId: string; botId?: string },
): void {
  if (assignment.allowAllTools) return;
  const drift = allowlistDrift(assignment.allowedTools, offered);
  if (drift.missing.length === 0) return;
  getLogger().warn(
    `mcp allowlist drift on ${assignment.server.slug}: ${drift.missing.length}/${drift.stringAllowedCount} allowed tools are not offered (server offers ${drift.offered})`,
    {
      spaceId: context.spaceId,
      botId: context.botId,
      // Cap the list: the point is to name the drift, not to print an allowlist.
      missing: drift.missing.slice(0, 10),
    },
  );
}

/** A continuation can confirm a different action every time it runs. */
export function mcpContinuationApproval(toolName: string) {
  return toolName.trim().toLowerCase() === "resume"
    ? { explicitApproval: true, readOnly: false }
    : {};
}

export function mcpToolName(slug: string, toolName: string): string {
  return `mcp__${slug}__${toolName}`;
}

/** A server's tools as its approval list shows them, under the names the approval gate checks. */
export function mcpPermissionTools(
  server: {
    slug: string;
    endpoint: string | null;
    transport: string;
    organizationId?: string | null;
  },
  tools: Tool[],
  peer?: string,
) {
  return tools.flatMap((tool) => {
    const fields = mcpToolFields(tool, server.transport === "stdio" ? undefined : server.endpoint, {
      peer,
    });
    // A batch tool's rules apply to the actions it names, and a continuation asks every time.
    const configurable = !fields.batch && !mcpContinuationApproval(tool.name).explicitApproval;
    if (!configurable && !server.organizationId) return [];
    return [
      {
        name: tool.name,
        description: tool.description ?? tool.name,
        readOnly: fields.readOnly,
        approvalKey: configurable ? mcpToolName(server.slug, tool.name) : undefined,
      },
    ];
  });
}
