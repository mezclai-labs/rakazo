import { randomUUID } from "node:crypto";
import { createRouterClient } from "@orpc/server";
import { EncryptedSecretStore, McpConnector, withSecretPersistence } from "@rakazo/adapters";
import type { Actor } from "@rakazo/contracts";
import { MCP_DISABLED_BY_SPACE_POLICY, spaceToolKey } from "@rakazo/contracts";
import type { PrismaClient } from "@rakazo/db";
import { createDb, runAsSystem, runAsTenant } from "@rakazo/db";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { RouterDeps } from "../router.js";
import { createRouter } from "../router.js";

const enabled = process.env.VERIFY_DATABASE === "1" && Boolean(process.env.DATABASE_URL);

describe.skipIf(!enabled)("MCP server agents (PostgreSQL)", () => {
  let db: ReturnType<typeof createDb>;
  let prisma: PrismaClient;
  let actor: Actor;
  const suffix = randomUUID();
  const organizationId = `mcp-agents-org-${suffix}`;
  const secrets = new EncryptedSecretStore("fake-mcp-agents-test-encryption-key");
  const botIds = { chief: `mcp-agents-chief-${suffix}`, writer: `mcp-agents-writer-${suffix}` };
  const teammateId = `mcp-agents-teammate-${suffix}`;
  const teammateBotId = `mcp-agents-teammate-bot-${suffix}`;
  const otherSpaceId = `mcp-agents-other-space-${suffix}`;
  const otherSpaceBotId = `mcp-agents-other-space-bot-${suffix}`;
  const client = (caller = actor, mcp?: McpConnector) =>
    createRouterClient(
      createRouter({
        prisma,
        secrets,
        mcp,
        remoteConnectors: {
          resolveHostname: async () => [{ address: "203.0.113.10", family: 4 }],
        },
        events: { notify: vi.fn() },
        env: { webOrigin: "http://localhost:5173", defaultProvider: "fake", defaultModel: "fake" },
        dataDir: "/tmp/mcp-agents-db-test",
      } as unknown as RouterDeps),
      { context: { actor: caller } },
    );
  const asActor = (fn: () => Promise<void>) => () => runAsTenant(actor, fn);

  beforeAll(() =>
    runAsSystem("mcp agents fixture", async () => {
      db = createDb(process.env.DATABASE_URL!);
      prisma = withSecretPersistence(db.prisma, secrets);
      const userId = `mcp-agents-user-${suffix}`;
      const spaceId = `mcp-agents-space-${suffix}`;
      await prisma.user.create({
        data: { id: userId, name: "MCP Agents", email: `${userId}@example.test` },
      });
      await prisma.organization.create({
        data: {
          id: organizationId,
          name: "MCP Agents",
          slug: organizationId,
          createdAt: new Date(),
        },
      });
      await prisma.space.create({
        data: {
          id: spaceId,
          organizationId,
          name: "General",
          isDefault: true,
          createdByUserId: userId,
        },
      });
      for (const [name, id] of Object.entries(botIds))
        await prisma.bot.create({ data: { id, spaceId, userId, name, color: "blue" } });
      await prisma.user.create({
        data: { id: teammateId, name: "Teammate", email: `${teammateId}@example.test` },
      });
      await prisma.bot.create({
        data: { id: teammateBotId, spaceId, userId: teammateId, name: "shared", color: "green" },
      });
      await prisma.space.create({
        data: { id: otherSpaceId, organizationId, name: "Other", createdByUserId: userId },
      });
      await prisma.bot.create({
        data: {
          id: otherSpaceBotId,
          spaceId: otherSpaceId,
          userId,
          name: "elsewhere",
          color: "red",
        },
      });
      actor = { spaceId, userId, email: `${userId}@example.test`, isDeploymentOwner: false };
    }),
  );
  afterAll(() =>
    runAsSystem("mcp agents fixture", async () => {
      if (prisma) {
        await prisma.organization.deleteMany({ where: { id: organizationId } });
        await prisma.user.deleteMany({ where: { id: { in: [actor?.userId, teammateId] } } });
        await prisma.$disconnect();
        await db.pool.end();
      }
      await secrets.close();
    }),
  );

  it(
    "shares a server the user adds with every agent, and narrows it to chosen agents",
    asActor(async () => {
      const created = await client().mcp.servers.create({
        transport: "streamable_http",
        slug: "search-console",
        name: "Search Console",
        endpoint: "https://mcp.search-console.test/mcp",
        headers: {},
        enabled: true,
      });
      expect(created.allBots).toBe(true);

      const narrowed = await client().mcp.servers.agents({
        id: created.id,
        allBots: false,
        botIds: [botIds.writer],
      });
      expect(narrowed.server.allBots).toBe(false);
      expect(narrowed.assignments.map((row) => row.botId)).toEqual([botIds.writer]);

      const switched = await client().mcp.servers.agents({
        id: created.id,
        allBots: false,
        botIds: [botIds.chief],
      });
      expect(switched.assignments.map((row) => row.botId)).toEqual([botIds.chief]);

      // Sharing again keeps the choice, so narrowing later starts from it.
      const shared = await client().mcp.servers.agents({ id: created.id, allBots: true });
      expect(shared.server.allBots).toBe(true);
      expect(shared.assignments.map((row) => row.botId)).toEqual([botIds.chief]);
    }),
  );

  it(
    "keeps one bot restricted through Chosen → All → Chosen and grants inherited bots future tools",
    asActor(async () => {
      const config = {
        transport: "streamable_http" as const,
        slug: "tool-access",
        name: "Tool access fixture",
        endpoint: "https://tools.example.test/mcp",
        headers: {},
        enabled: true,
      };
      const membership = client().mcp.servers;
      const server = await membership.createForBots({ config, botIds: [botIds.chief] });
      const [assignment] = (await client().mcp.assignments.list({ botId: botIds.chief })).filter(
        (row) => row.serverId === server.id,
      );
      if (!assignment) throw new Error("Missing fixture assignment");
      let fixtureTools = [
        { name: "read.Notes", inputSchema: { type: "object" } },
        { name: "resume", inputSchema: { type: "object" } },
        { name: "call", inputSchema: { type: "object", properties: { calls: { type: "array" } } } },
      ];
      const mcp = new McpConnector(prisma, secrets, {
        network: {
          resolveHostname: async () => [{ address: "203.0.113.10", family: 4 }],
          fetch: async (input, init) => {
            const request = new Request(input, init);
            const { method, id } = (await request.json()) as { method: string; id?: number };
            const result =
              method === "initialize"
                ? {
                    protocolVersion: "2025-11-25",
                    capabilities: { tools: {} },
                    serverInfo: { name: "executor", version: "1" },
                  }
                : method === "tools/list"
                  ? { tools: fixtureTools, ttlMs: 0 }
                  : null;
            return result
              ? Response.json({ jsonrpc: "2.0", id, result })
              : new Response(null, { status: 202 });
          },
        },
      });
      const rpc = client(actor, mcp).mcp;
      const discover = async (botId: string) =>
        (
          await mcp.discoverTools({
            botId,
            spaceId: actor.spaceId,
            userId: actor.userId,
            operationId: "fixture",
            traceId: "fixture",
            signal: new AbortController().signal,
          })
        ).flatMap(({ route }) => (route?.resourceId === server.id ? [route.toolName] : []));
      const restricted = {
        id: assignment.id,
        allowAllTools: false,
        allowedTools: ["read.Notes", "old-tool"],
      };
      try {
        expect(await rpc.assignments.toolNames({ id: assignment.id })).toEqual([
          "read.Notes",
          "resume",
          "call",
        ]);
        expect(await rpc.servers.tools({ id: server.id })).toMatchObject([
          { name: "read.Notes", approvalKey: "mcp__tool-access__read.Notes" },
        ]);
        await rpc.assignments.setToolAccess(restricted);
        expect(await discover(botIds.chief)).toEqual(["read.Notes"]);
        expect(await discover(botIds.writer)).toEqual([]);

        const all = await membership.agents({ id: server.id, allBots: true });
        expect(all.assignments).toMatchObject([restricted]);
        const noTools = { ...restricted, allowedTools: [] };
        expect(await rpc.assignments.setToolAccess(noTools)).toMatchObject(noTools);
        expect(await discover(botIds.chief)).toEqual([]);
        await rpc.assignments.setToolAccess(restricted);
        fixtureTools = [...fixtureTools, { name: "future-tool", inputSchema: { type: "object" } }];
        expect(await discover(botIds.chief)).toEqual(["read.Notes"]);
        expect(await discover(botIds.writer)).toEqual(
          expect.arrayContaining(["read.Notes", "resume", "call", "future-tool"]),
        );
        expect(
          await prisma.botMcpServer.findMany({ where: { serverId: server.id } }),
        ).toMatchObject([restricted]);

        // The Edit form saves config and chosen membership together.
        const chosen = await membership.save({
          id: server.id,
          config,
          access: { allBots: false, botIds: [botIds.chief] },
        });
        expect(chosen.allBots).toBe(false);
        expect(
          (await rpc.assignments.all()).filter((row) => row.serverId === server.id),
        ).toMatchObject([restricted]);
        expect(await discover(botIds.chief)).toEqual(["read.Notes"]);
        expect(await discover(botIds.writer)).toEqual([]);
      } finally {
        await mcp.close();
      }
    }),
  );

  it(
    "updates only the caller's existing assignment in this Space, without changing sibling policies or server state",
    asActor(async () => {
      const createFor = (slug: string, botIds: string[]) =>
        client().mcp.servers.createForBots({
          config: {
            transport: "streamable_http",
            slug,
            name: slug,
            endpoint: "https://tools.example.test/mcp",
            headers: {},
            enabled: false,
          },
          botIds,
        });
      const target = await createFor("target-policy", [botIds.chief, botIds.writer]);
      const sibling = await createFor("sibling-policy", [botIds.chief]);
      const assigned = () =>
        prisma.botMcpServer.findMany({
          where: { serverId: { in: [target.id, sibling.id] } },
          orderBy: { id: "asc" },
        });
      const rows = await assigned();
      const row = rows.find(
        (entry) => entry.serverId === target.id && entry.botId === botIds.chief,
      );
      if (!row) throw new Error("Missing fixture assignment");
      const policy = {
        id: row.id,
        allowAllTools: false,
        allowedTools: ["Exact.Name", "removed-tool"],
      };
      for (const caller of [
        { ...actor, userId: teammateId },
        { ...actor, spaceId: otherSpaceId },
      ]) {
        await runAsTenant(caller, async () => {
          const { assignments } = client(caller).mcp;
          await expect(assignments.toolNames({ id: row.id })).rejects.toMatchObject({
            code: "NOT_FOUND",
          });
          await expect(assignments.setToolAccess(policy)).rejects.toMatchObject({
            code: "NOT_FOUND",
          });
        });
      }
      await expect(
        client().mcp.assignments.setToolAccess({ ...policy, id: "missing-assignment" }),
      ).rejects.toMatchObject({ code: "NOT_FOUND" });
      const before = await prisma.mcpServer.findUnique({ where: { id: target.id } });
      expect(await assigned()).toEqual(rows);
      const saved = await client().mcp.assignments.setToolAccess(policy);
      expect(saved).toMatchObject(policy);
      expect(await assigned()).toEqual(
        rows.map((entry) =>
          entry.id === row.id
            ? {
                ...entry,
                allowAllTools: policy.allowAllTools,
                allowedTools: policy.allowedTools,
                updatedAt: new Date(saved.updatedAt),
              }
            : entry,
        ),
      );
      expect(await prisma.mcpServer.findUnique({ where: { id: target.id } })).toEqual(before);
    }),
  );

  it(
    "refuses blocked discovery before connecting and preserves saved rules across policy denial",
    asActor(async () => {
      const server = await client().mcp.servers.createForBots({
        config: {
          transport: "streamable_http",
          slug: "space-policy-tools",
          name: "Space policy tools",
          endpoint: "https://tools-policy.example.test/mcp",
          headers: {},
          enabled: true,
        },
        botIds: [botIds.chief],
      });
      const assignment = (await client().mcp.assignments.all()).find(
        (row) => row.serverId === server.id,
      );
      if (!assignment) throw new Error("Missing fixture assignment");
      const stored = await client().mcp.assignments.setToolAccess({
        id: assignment.id,
        allowAllTools: false,
        allowedTools: ["saved-missing"],
      });
      const fetch = vi.fn<typeof globalThis.fetch>();
      fetch.mockImplementation(async (input, init) => {
        const { method, id } = (await new Request(input, init).json()) as {
          method: string;
          id?: number;
        };
        const result =
          method === "initialize"
            ? {
                protocolVersion: "2025-11-25",
                capabilities: { tools: {} },
                serverInfo: { name: "fixture", version: "1" },
              }
            : { tools: [{ name: "available", inputSchema: { type: "object" } }] };
        return id === undefined
          ? new Response(null, { status: 202 })
          : Response.json({ jsonrpc: "2.0", id, result });
      });
      const mcp = new McpConnector(prisma, secrets, {
        network: { resolveHostname: async () => [{ address: "203.0.113.10", family: 4 }], fetch },
      });
      const { assignments, servers } = client(actor, mcp).mcp;
      const spaceId = actor.spaceId;
      try {
        await runAsSystem("restrict MCP in test", () =>
          prisma.spacePolicy.create({ data: { spaceId, restrictTools: true, allowedTools: [] } }),
        );
        await expect(servers.tools({ id: server.id })).rejects.toMatchObject({ code: "FORBIDDEN" });
        await expect(assignments.toolNames({ id: assignment.id })).rejects.toMatchObject({
          code: MCP_DISABLED_BY_SPACE_POLICY,
        });
        await expect(
          assignments.setToolAccess({
            id: assignment.id,
            allowAllTools: true,
            allowedTools: [],
          }),
        ).rejects.toMatchObject({ code: MCP_DISABLED_BY_SPACE_POLICY });
        expect(fetch).not.toHaveBeenCalled();
        expect(await assignments.all()).toContainEqual(stored);

        // The upstream management probe permits owners; the bot policy does not exempt them.
        const { userId } = actor;
        const member = {
          id: randomUUID(),
          organizationId,
          userId,
          role: "owner",
          createdAt: new Date(),
        };
        await runAsSystem("grant fixture owner role", () => prisma.member.create({ data: member }));
        try {
          await expect(assignments.toolNames({ id: assignment.id })).rejects.toMatchObject({
            code: MCP_DISABLED_BY_SPACE_POLICY,
          });
          expect(fetch).not.toHaveBeenCalled();
          expect(await servers.tools({ id: server.id })).toMatchObject([{ name: "available" }]);
          expect(fetch).toHaveBeenCalled();
        } finally {
          await runAsSystem("remove fixture owner role", () =>
            prisma.member.delete({ where: { id: member.id } }),
          );
        }

        await runAsSystem("allow MCP in test", () =>
          prisma.spacePolicy.update({
            where: { spaceId },
            data: { allowedTools: [spaceToolKey("mcp", server.id)] },
          }),
        );
        expect(await assignments.toolNames({ id: assignment.id })).toEqual(["available"]);
        expect(await servers.tools({ id: server.id })).toMatchObject([{ name: "available" }]);
        expect(fetch).toHaveBeenCalled();
        expect(await assignments.all()).toContainEqual(stored);
      } finally {
        await mcp.close();
        await runAsSystem("clear MCP test policy", () =>
          prisma.spacePolicy.deleteMany({ where: { spaceId } }),
        );
      }
    }),
  );

  it(
    "refuses bots outside the Space and servers the user does not own",
    asActor(async () => {
      const [server] = await client().mcp.servers.list();
      for (const botId of ["other-bot", otherSpaceBotId])
        await expect(
          client().mcp.servers.agents({ id: server!.id, allBots: false, botIds: [botId] }),
        ).rejects.toThrow();
      await expect(
        client().mcp.servers.agents({ id: "other-server", allBots: true }),
      ).rejects.toThrow();
      expect((await client().mcp.servers.list())[0]?.allBots).toBe(true);
    }),
  );

  it(
    "lets a teammate's bot in the Space use the server",
    asActor(async () => {
      const [server] = await client().mcp.servers.list();
      const chosen = await client().mcp.servers.agents({
        id: server!.id,
        allBots: false,
        botIds: [teammateBotId],
      });
      expect(chosen.assignments.map((row) => row.botId)).toEqual([teammateBotId]);
    }),
  );

  it(
    "keeps an archived bot's access when the chosen bots change",
    asActor(async () => {
      const [server] = await client().mcp.servers.list();
      await client().mcp.servers.agents({
        id: server!.id,
        allBots: false,
        botIds: [botIds.chief, botIds.writer],
      });
      await runAsSystem("mcp agents fixture", () =>
        prisma.bot.update({ where: { id: botIds.writer }, data: { archivedAt: new Date() } }),
      );
      // Clients list only active bots, so they send the choice without the archived one.
      const changed = await client().mcp.servers.agents({
        id: server!.id,
        allBots: false,
        botIds: [],
      });
      expect(changed.assignments).toEqual([]);
      const kept = await prisma.botMcpServer.findMany({
        where: { serverId: server!.id },
        select: { botId: true },
      });
      expect(kept.map((row) => row.botId)).toEqual([botIds.writer]);

      // A choice loaded before the bot was archived keeps its row but adds none.
      const stale = () =>
        client().mcp.servers.agents({ id: server!.id, allBots: false, botIds: [botIds.writer] });
      expect((await stale()).assignments).toEqual([]);
      expect(await prisma.botMcpServer.count({ where: { serverId: server!.id } })).toBe(1);
      await runAsSystem("mcp agents fixture", () =>
        prisma.botMcpServer.deleteMany({ where: { serverId: server!.id } }),
      );
      expect((await stale()).assignments).toEqual([]);
      expect(await prisma.botMcpServer.count({ where: { serverId: server!.id } })).toBe(0);
    }),
  );

  it(
    "adds a server for chosen agents only, in the same save",
    asActor(async () => {
      const created = await client().mcp.servers.createForBots({
        config: {
          transport: "streamable_http",
          slug: "tickets",
          name: "Tickets",
          endpoint: "https://mcp.tickets.test/mcp",
          headers: {},
          enabled: true,
        },
        botIds: [botIds.chief],
      });
      expect(created.allBots).toBe(false);
      const rows = await prisma.botMcpServer.findMany({ where: { serverId: created.id } });
      expect(rows.map((row) => row.botId)).toEqual([botIds.chief]);
    }),
  );

  it(
    "keeps a server's settings when the access saved with them is refused",
    asActor(async () => {
      const config = {
        transport: "streamable_http" as const,
        slug: "wiki",
        name: "Wiki",
        endpoint: "https://mcp.wiki.test/mcp",
        headers: {},
        enabled: true,
      };
      const server = await client().mcp.servers.create(config);
      await expect(
        client().mcp.servers.save({
          id: server.id,
          config: { ...config, name: "Renamed" },
          access: { allBots: false, botIds: [otherSpaceBotId] },
        }),
      ).rejects.toThrow();
      const kept = (await client().mcp.servers.list()).find((row) => row.id === server.id);
      expect(kept).toMatchObject({ name: "Wiki", allBots: true });
    }),
  );

  it(
    "saves a server's settings and chosen agents in one call",
    asActor(async () => {
      const config = {
        transport: "streamable_http" as const,
        slug: "notes",
        name: "Notes",
        endpoint: "https://mcp.notes.test/mcp",
        headers: {},
        enabled: true,
      };
      const server = await client().mcp.servers.create(config);
      const saved = await client().mcp.servers.save({
        id: server.id,
        config: { ...config, name: "Renamed" },
        access: { allBots: false, botIds: [botIds.chief] },
      });
      expect(saved).toMatchObject({ name: "Renamed", allBots: false });
      const rows = await prisma.botMcpServer.findMany({ where: { serverId: server.id } });
      expect(rows.map((row) => row.botId)).toEqual([botIds.chief]);
    }),
  );
});
