import { randomUUID } from "node:crypto";
import { createRouterClient } from "@orpc/server";
import {
  EncryptedSecretStore,
  listBotMcpAssignments,
  withSecretPersistence,
} from "@rakazo/adapters";
import type { Actor } from "@rakazo/contracts";
import type { PrismaClient } from "@rakazo/db";
import { createDb, IsolationError, Prisma, runAsSystem, runAsTenant } from "@rakazo/db";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { RouterDeps } from "../router.js";
import { createRouter } from "../router.js";

const enabled = process.env.VERIFY_DATABASE === "1" && Boolean(process.env.DATABASE_URL);

/** Whether a tool reaches the bot under these switches, as `mcpToolAllowed` decides at run time. */
function reachesBot(assignment: { allowAllTools: boolean; allowedTools: unknown }, tool: string) {
  return (
    assignment.allowAllTools ||
    (Array.isArray(assignment.allowedTools) && assignment.allowedTools.includes(tool))
  );
}

describe.skipIf(!enabled)("Per-bot MCP tool switches (PostgreSQL)", () => {
  let db: ReturnType<typeof createDb>;
  let prisma: PrismaClient;
  const suffix = randomUUID();
  const organizationId = `bot-tools-org-${suffix}`;
  const spaceId = `bot-tools-space-${suffix}`;
  const ownerId = `bot-tools-owner-${suffix}`;
  const memberId = `bot-tools-member-${suffix}`;
  const botId = `bot-tools-bot-${suffix}`;
  const otherBotId = `bot-tools-other-bot-${suffix}`;
  const servers = {
    everyBot: `bot-tools-every-${suffix}`,
    chosen: `bot-tools-chosen-${suffix}`,
    otherBotOnly: `bot-tools-other-only-${suffix}`,
    organization: `bot-tools-org-server-${suffix}`,
  };
  const secrets = new EncryptedSecretStore("fake-bot-mcp-tools-test-encryption-key");
  const probe = vi.fn(async () => ({
    status: "ok" as const,
    message: null,
    toolCount: 3,
    tools: [],
    offered: [
      { name: "send_email", description: "Send an email" },
      { name: "read_inbox", description: "Read the inbox" },
      { name: "batch_execute", description: "Run several actions" },
    ],
  }));
  const actorFor = (userId: string): Actor => ({
    spaceId,
    userId,
    email: `${userId}@example.test`,
    isDeploymentOwner: false,
  });
  const owner = actorFor(ownerId);
  const member = actorFor(memberId);
  const client = (actor: Actor) =>
    createRouterClient(
      createRouter({
        prisma,
        secrets,
        mcp: { probe },
        remoteConnectors: {
          resolveHostname: async () => [{ address: "203.0.113.10", family: 4 }],
        },
        events: { notify: vi.fn() },
        env: { webOrigin: "http://localhost:5173", defaultProvider: "fake", defaultModel: "fake" },
        dataDir: "/tmp/bot-mcp-tools-db-test",
      } as unknown as RouterDeps),
      { context: { actor } },
    );
  const as = (actor: Actor, fn: () => Promise<void>) => () => runAsTenant(actor, fn);
  const rowsFor = (userId: string) =>
    runAsSystem("bot mcp tools fixture", () =>
      prisma.botMcpServer.findMany({
        where: { userId, botId: { in: [botId, otherBotId] } },
        orderBy: [{ botId: "asc" }, { serverId: "asc" }],
        select: { botId: true, serverId: true, allowAllTools: true, allowedTools: true },
      }),
    );

  beforeAll(() =>
    runAsSystem("bot mcp tools fixture", async () => {
      db = createDb(process.env.DATABASE_URL!);
      prisma = withSecretPersistence(db.prisma, secrets);
      const now = new Date();
      for (const id of [ownerId, memberId])
        await prisma.user.create({ data: { id, name: id, email: `${id}@example.test` } });
      await prisma.organization.create({
        data: { id: organizationId, name: "Bot tools", slug: organizationId, createdAt: now },
      });
      await prisma.space.create({
        data: {
          id: spaceId,
          organizationId,
          name: "General",
          isDefault: true,
          createdByUserId: ownerId,
        },
      });
      await prisma.member.createMany({
        data: [
          { id: `${ownerId}-m`, organizationId, userId: ownerId, role: "owner", createdAt: now },
          // An ordinary member, who manages nothing the organization shares.
          { id: `${memberId}-m`, organizationId, userId: memberId, role: "member", createdAt: now },
        ],
      });
      await prisma.spaceMember.createMany({
        data: [
          { id: `${ownerId}-s`, spaceId, organizationId, userId: ownerId, createdAt: now },
          { id: `${memberId}-s`, spaceId, organizationId, userId: memberId, createdAt: now },
        ],
        // Joining the organization may already add them to its default Space.
        skipDuplicates: true,
      });
      await prisma.bot.createMany({
        data: [
          { id: botId, spaceId, userId: ownerId, name: "assistant", color: "blue" },
          { id: otherBotId, spaceId, userId: ownerId, name: "other", color: "green" },
        ],
      });
      const stdio = { transport: "stdio", command: "npx", enabled: true };
      await prisma.mcpServer.createMany({
        data: [
          {
            ...stdio,
            id: servers.everyBot,
            spaceId,
            userId: ownerId,
            slug: "mail",
            name: "Mail",
            allBots: true,
          },
          { ...stdio, id: servers.chosen, spaceId, userId: ownerId, slug: "crm", name: "CRM" },
          {
            ...stdio,
            id: servers.otherBotOnly,
            spaceId,
            userId: ownerId,
            slug: "billing",
            name: "Billing",
          },
          {
            ...stdio,
            id: servers.organization,
            organizationId,
            slug: "wiki",
            name: "Wiki",
            allBots: true,
          },
        ],
      });
    }),
  );

  beforeEach(() =>
    runAsSystem("bot mcp tools fixture", async () => {
      probe.mockClear();
      await prisma.botMcpServer.deleteMany({ where: { botId: { in: [botId, otherBotId] } } });
      await prisma.mcpServer.update({ where: { id: servers.everyBot }, data: { allBots: true } });
      await prisma.mcpServer.update({
        where: { id: servers.organization },
        data: { organizationTools: Prisma.DbNull },
      });
      await prisma.botMcpServer.createMany({
        data: [
          { spaceId, userId: ownerId, botId, serverId: servers.chosen },
          { spaceId, userId: ownerId, botId: otherBotId, serverId: servers.otherBotOnly },
        ],
      });
    }),
  );

  afterAll(() =>
    runAsSystem("bot mcp tools fixture", async () => {
      if (prisma) {
        await prisma.organization.deleteMany({ where: { id: organizationId } });
        await prisma.user.deleteMany({ where: { id: { in: [ownerId, memberId] } } });
        await prisma.$disconnect();
        await db.pool.end();
      }
      await secrets.close();
    }),
  );

  it(
    "lists the servers the bot gets in the viewer's runs: chosen, every-bot and organization, not another bot's",
    as(owner, async () => {
      const listed = await client(owner).botMcpTools.servers({ botId });
      expect(listed).toEqual([
        {
          serverId: servers.chosen,
          name: "CRM",
          organization: false,
          allBots: false,
          allowAllTools: true,
          allowedTools: [],
        },
        {
          serverId: servers.everyBot,
          name: "Mail",
          organization: false,
          allBots: true,
          allowAllTools: true,
          allowedTools: [],
        },
        {
          serverId: servers.organization,
          name: "Wiki",
          organization: true,
          allBots: true,
          allowAllTools: true,
          allowedTools: [],
        },
      ]);
    }),
  );

  it(
    "shows an organization member the organization's server and lists its tools, wrappers included",
    as(member, async () => {
      const listed = await client(member).botMcpTools.servers({ botId });
      expect(listed.map((server) => server.serverId)).toEqual([servers.organization]);
      const tools = await client(member).botMcpTools.tools({
        botId,
        serverId: servers.organization,
      });
      expect(tools.map((tool) => tool.name)).toEqual(["send_email", "read_inbox", "batch_execute"]);
    }),
  );

  it("leaves out the tools an organization admin restricted, as runs do", async () => {
    await runAsSystem("bot mcp tools fixture", () =>
      prisma.mcpServer.update({
        where: { id: servers.organization },
        data: { organizationTools: ["read_inbox", "batch_execute"] },
      }),
    );
    await runAsTenant(member, async () => {
      const tools = await client(member).botMcpTools.tools({
        botId,
        serverId: servers.organization,
      });
      expect(tools.map((tool) => tool.name)).toEqual(["read_inbox", "batch_execute"]);
    });
  });

  it(
    "refuses to list tools of a server the bot does not get, without starting it",
    as(member, async () => {
      // The owner's own server, which the member's runs never reach.
      await expect(
        client(member).botMcpTools.tools({ botId, serverId: servers.everyBot }),
      ).rejects.toThrow("Resource not found");
      expect(probe).not.toHaveBeenCalled();
    }),
  );

  it(
    "hides a switched-off tool from the bot's next run and keeps its other tools",
    as(owner, async () => {
      const saved = await client(owner).botMcpTools.set({
        botId,
        serverId: servers.chosen,
        allowAllTools: false,
        allowedTools: ["read_inbox", "read_inbox"],
      });
      expect(saved).toMatchObject({ allowAllTools: false, allowedTools: ["read_inbox"] });
      // What a run of this person's lists its tools from.
      const run = await listBotMcpAssignments(prisma, { spaceId, userId: ownerId, botId });
      const crm = run.find((assignment) => assignment.serverId === servers.chosen)!;
      expect(reachesBot(crm, "send_email")).toBe(false);
      expect(reachesBot(crm, "read_inbox")).toBe(true);
    }),
  );

  it(
    "saving one server leaves the bot's other servers and other bots as they were",
    as(owner, async () => {
      await client(owner).botMcpTools.set({
        botId,
        serverId: servers.everyBot,
        allowAllTools: false,
        allowedTools: ["send_email"],
      });
      // A second tab that still shows the old state saves another server.
      await client(owner).botMcpTools.set({
        botId,
        serverId: servers.chosen,
        allowAllTools: false,
        allowedTools: [],
      });
      expect(await rowsFor(ownerId)).toEqual(
        [
          { botId, serverId: servers.chosen, allowAllTools: false, allowedTools: [] },
          { botId, serverId: servers.everyBot, allowAllTools: false, allowedTools: ["send_email"] },
          {
            botId: otherBotId,
            serverId: servers.otherBotOnly,
            allowAllTools: true,
            allowedTools: [],
          },
        ].sort((a, b) => a.botId.localeCompare(b.botId) || a.serverId.localeCompare(b.serverId)),
      );
      const everyBot = await runAsSystem("bot mcp tools fixture", () =>
        prisma.mcpServer.findUniqueOrThrow({ where: { id: servers.everyBot } }),
      );
      expect(everyBot.allBots).toBe(true);
    }),
  );

  it(
    "never gives the bot a server chosen only for another bot",
    as(owner, async () => {
      await expect(
        client(owner).botMcpTools.set({
          botId,
          serverId: servers.otherBotOnly,
          allowAllTools: true,
          allowedTools: [],
        }),
      ).rejects.toBeInstanceOf(IsolationError);
      expect(
        (await rowsFor(ownerId)).filter(
          (row) => row.botId === botId && row.serverId === servers.otherBotOnly,
        ),
      ).toEqual([]);
    }),
  );

  it(
    "keeps switching the section back on as a row with every tool, so the bot is ticked if the server later goes to chosen bots",
    as(owner, async () => {
      await client(owner).botMcpTools.set({
        botId,
        serverId: servers.everyBot,
        allowAllTools: false,
        allowedTools: [],
      });
      await client(owner).botMcpTools.set({
        botId,
        serverId: servers.everyBot,
        allowAllTools: true,
        allowedTools: ["ignored"],
      });
      expect(
        (await rowsFor(ownerId)).find(
          (row) => row.botId === botId && row.serverId === servers.everyBot,
        ),
      ).toEqual({ botId, serverId: servers.everyBot, allowAllTools: true, allowedTools: [] });
      // Accepted in the spec (section 3): the row stays, so narrowing to chosen bots keeps it.
      const narrowed = await client(owner).mcp.servers.agents({
        id: servers.everyBot,
        allBots: false,
        botIds: [botId],
      });
      expect(narrowed.assignments.map((row) => row.botId)).toEqual([botId]);
    }),
  );

  it("applies switches only to runs of the person who saved them", async () => {
    // Gian's example: A allows send_email for the bot, B switches it off for the same bot.
    await runAsTenant(owner, () =>
      client(owner).botMcpTools.set({
        botId,
        serverId: servers.organization,
        allowAllTools: false,
        allowedTools: ["send_email"],
      }),
    );
    await runAsTenant(member, () =>
      client(member).botMcpTools.set({
        botId,
        serverId: servers.organization,
        allowAllTools: false,
        allowedTools: ["read_inbox"],
      }),
    );
    const runOf = async (userId: string) =>
      (await listBotMcpAssignments(prisma, { spaceId, userId, botId })).find(
        (assignment) => assignment.serverId === servers.organization,
      )!;
    const ownerRun = await runAsTenant(owner, () => runOf(ownerId));
    const memberRun = await runAsTenant(member, () => runOf(memberId));
    expect(reachesBot(ownerRun, "send_email")).toBe(true);
    expect(reachesBot(memberRun, "send_email")).toBe(false);
    expect(reachesBot(memberRun, "read_inbox")).toBe(true);
    // Each sees only their own switches.
    const shownToMember = await runAsTenant(member, () =>
      client(member).botMcpTools.servers({ botId }),
    );
    expect(shownToMember[0]).toMatchObject({ allowedTools: ["read_inbox"] });
  });

  it("a duplicate bot starts with the switches of the person who duplicated it, and others start with every tool", async () => {
    await runAsTenant(owner, () =>
      client(owner).botMcpTools.set({
        botId,
        serverId: servers.chosen,
        allowAllTools: false,
        allowedTools: ["read_inbox"],
      }),
    );
    await runAsTenant(member, () =>
      client(member).botMcpTools.set({
        botId,
        serverId: servers.organization,
        allowAllTools: false,
        allowedTools: [],
      }),
    );
    const copy = await runAsTenant(owner, () => client(owner).bots.duplicate({ botId }));
    const ownerCopy = await runAsTenant(owner, () =>
      client(owner).botMcpTools.servers({ botId: copy.id }),
    );
    expect(ownerCopy.find((server) => server.serverId === servers.chosen)).toMatchObject({
      allowAllTools: false,
      allowedTools: ["read_inbox"],
    });
    const memberCopy = await runAsTenant(member, () =>
      client(member).botMcpTools.servers({ botId: copy.id }),
    );
    expect(memberCopy).toEqual([
      expect.objectContaining({ serverId: servers.organization, allowAllTools: true }),
    ]);
  });

  it("shows a person who can only use the bot its servers but refuses their switches", async () => {
    const useOnlyBotId = `bot-tools-use-only-${suffix}`;
    await runAsSystem("bot mcp tools fixture", () =>
      prisma.bot.create({
        data: {
          id: useOnlyBotId,
          spaceId,
          userId: ownerId,
          name: "use only",
          color: "blue",
          spaceRole: "user",
        },
      }),
    );
    await runAsTenant(member, async () => {
      const listed = await client(member).botMcpTools.servers({ botId: useOnlyBotId });
      expect(listed.map((server) => server.serverId)).toEqual([servers.organization]);
      await expect(
        client(member).botMcpTools.set({
          botId: useOnlyBotId,
          serverId: servers.organization,
          allowAllTools: false,
          allowedTools: ["read_inbox"],
        }),
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
    });
    const rows = await runAsSystem("bot mcp tools fixture", () =>
      prisma.botMcpServer.count({ where: { botId: useOnlyBotId } }),
    );
    expect(rows).toBe(0);
  });

  it("refuses every switch call for a bot the person cannot see, without starting a server", async () => {
    const hiddenBotId = `bot-tools-hidden-${suffix}`;
    await runAsSystem("bot mcp tools fixture", () =>
      prisma.bot.create({
        data: {
          id: hiddenBotId,
          spaceId,
          userId: ownerId,
          name: "hidden",
          color: "blue",
          access: "selected",
        },
      }),
    );
    await runAsTenant(member, async () => {
      const api = client(member).botMcpTools;
      await expect(api.servers({ botId: hiddenBotId })).rejects.toBeInstanceOf(IsolationError);
      await expect(
        api.tools({ botId: hiddenBotId, serverId: servers.organization }),
      ).rejects.toBeInstanceOf(IsolationError);
      await expect(
        api.set({
          botId: hiddenBotId,
          serverId: servers.organization,
          allowAllTools: false,
          allowedTools: [],
        }),
      ).rejects.toBeInstanceOf(IsolationError);
    });
    expect(probe).not.toHaveBeenCalled();
  });
});
