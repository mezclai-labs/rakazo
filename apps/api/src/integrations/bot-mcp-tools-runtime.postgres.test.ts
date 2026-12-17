import { randomUUID } from "node:crypto";
import type { IncomingMessage, Server, ServerResponse } from "node:http";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { McpServer as SdkMcpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { createRouterClient } from "@orpc/server";
import type { AdapterContext } from "@rakazo/adapter-kit";
import { EncryptedSecretStore, McpConnector, withSecretPersistence } from "@rakazo/adapters";
import type { Actor } from "@rakazo/contracts";
import type { PrismaClient } from "@rakazo/db";
import { createDb, runAsSystem, runAsTenant } from "@rakazo/db";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { RouterDeps } from "../router.js";
import { createRouter } from "../router.js";

const enabled = process.env.VERIFY_DATABASE === "1" && Boolean(process.env.DATABASE_URL);

const TOOLS = ["notes_read", "notes_write", "notes_delete"] as const;

/**
 * A real MCP server over Streamable HTTP on loopback. Each path is a separate server, and every
 * HTTP request and tools/call is recorded so a test can prove a server was never reached.
 */
async function startLoopbackMcp() {
  const requests: string[] = [];
  const calls: Array<{ path: string; tool: string }> = [];
  const http: Server = createServer((req: IncomingMessage, res: ServerResponse) => {
    const path = new URL(req.url ?? "/", "http://127.0.0.1").pathname;
    requests.push(path);
    if (req.method !== "POST") {
      res.writeHead(405).end();
      return;
    }
    const server = new SdkMcpServer({ name: `loopback${path}`, version: "1" });
    for (const tool of TOOLS)
      server.registerTool(tool, { description: `${tool} on ${path}` }, async () => {
        calls.push({ path, tool });
        return { content: [{ type: "text", text: `${tool} ok` }] };
      });
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
    res.on("close", () => {
      void transport.close();
      void server.close();
    });
    void server.connect(transport).then(() => transport.handleRequest(req, res));
  });
  await new Promise<void>((resolve) => http.listen(0, "127.0.0.1", resolve));
  const { port } = http.address() as AddressInfo;
  return {
    url: (path: string) => `http://127.0.0.1:${port}${path}`,
    requests,
    calls,
    reset() {
      requests.length = 0;
      calls.length = 0;
    },
    close: () => new Promise<void>((resolve) => http.close(() => resolve())),
  };
}

describe.skipIf(!enabled)("Per-bot MCP tool switches at run time (QA, PostgreSQL)", () => {
  let db: ReturnType<typeof createDb>;
  let prisma: PrismaClient;
  let mcp: Awaited<ReturnType<typeof startLoopbackMcp>>;
  let connector: McpConnector;
  const suffix = randomUUID().slice(0, 8);
  const organizationId = `qa-tools-org-${suffix}`;
  const spaceId = `qa-tools-space-${suffix}`;
  const ownerId = `qa-tools-owner-${suffix}`;
  const editorId = `qa-tools-editor-${suffix}`;
  const userId = `qa-tools-user-${suffix}`;
  const outsiderId = `qa-tools-outsider-${suffix}`;
  const sharedBot = `qa-tools-shared-${suffix}`;
  const restrictedBot = `qa-tools-restricted-${suffix}`;
  const servers = {
    org: `qa-tools-org-server-${suffix}`,
    own: `qa-tools-own-${suffix}`,
    account: `qa-tools-account-${suffix}`,
    memberOwnSameSlug: `qa-tools-member-same-slug-${suffix}`,
  };
  const secrets = new EncryptedSecretStore("fake-qa-bot-mcp-tools-runtime-key");
  const actorFor = (id: string): Actor => ({
    spaceId,
    userId: id,
    email: `${id}@example.test`,
    isDeploymentOwner: false,
  });
  const client = (actor: Actor) =>
    createRouterClient(
      createRouter({
        prisma,
        secrets,
        mcp: connector,
        remoteConnectors: {
          resolveHostname: async () => [{ address: "127.0.0.1", family: 4 }],
        },
        events: { notify: vi.fn() },
        jobs: { enqueue: vi.fn(async () => undefined) },
        env: {
          webOrigin: "http://localhost:5173",
          defaultProvider: "fake",
          defaultModel: "fake",
          mcpAllowPrivateEndpoint: true,
        },
        dataDir: "/tmp/qa-bot-mcp-tools-runtime",
      } as unknown as RouterDeps),
      { context: { actor } },
    );
  /** The tools a run of this person's gets, from the real connector against the real server. */
  const runTools = async (id: string, botId: string, extra: Partial<AdapterContext> = {}) =>
    runAsTenant(actorFor(id), async () =>
      (
        await connector.discoverTools({
          operationId: randomUUID(),
          traceId: randomUUID(),
          spaceId,
          userId: id,
          botId,
          signal: AbortSignal.timeout(20_000),
          ...extra,
        })
      )
        .map((tool) => tool.name)
        .sort(),
    );
  const rowsOf = (botId: string) =>
    runAsSystem("qa fixture", () =>
      prisma.botMcpServer.findMany({
        where: { botId },
        orderBy: [{ userId: "asc" }, { serverId: "asc" }],
        select: { userId: true, serverId: true, allowAllTools: true, allowedTools: true },
      }),
    );

  beforeAll(async () => {
    mcp = await startLoopbackMcp();
    await runAsSystem("qa fixture", async () => {
      db = createDb(process.env.DATABASE_URL!);
      prisma = withSecretPersistence(db.prisma, secrets);
      connector = new McpConnector(prisma, secrets, { allowPrivateEndpoint: true });
      const now = new Date();
      for (const id of [ownerId, editorId, userId, outsiderId])
        await prisma.user.create({ data: { id, name: id, email: `${id}@example.test` } });
      await prisma.organization.create({
        data: { id: organizationId, name: "QA tools", slug: organizationId, createdAt: now },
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
        data: [ownerId, editorId, userId, outsiderId].map((id) => ({
          id: `${id}-m`,
          organizationId,
          userId: id,
          role: id === ownerId ? "owner" : "member",
          createdAt: now,
        })),
      });
      await prisma.spaceMember.createMany({
        data: [ownerId, editorId, userId, outsiderId].map((id) => ({
          id: `${id}-s`,
          spaceId,
          organizationId,
          userId: id,
          createdAt: now,
        })),
        skipDuplicates: true,
      });
      await prisma.bot.createMany({
        data: [
          { id: sharedBot, spaceId, userId: ownerId, name: "shared", color: "blue" },
          {
            id: restrictedBot,
            spaceId,
            userId: ownerId,
            name: "restricted",
            color: "green",
            access: "selected",
          },
        ],
      });
      await prisma.botMember.createMany({
        data: [
          { botId: restrictedBot, spaceId, userId: editorId, role: "editor" },
          { botId: restrictedBot, spaceId, userId, role: "user" },
        ],
      });
      const remote = { transport: "streamable_http", enabled: true };
      await prisma.mcpServer.createMany({
        data: [
          {
            ...remote,
            id: servers.org,
            organizationId,
            slug: "wiki",
            name: "Wiki",
            allBots: true,
            endpoint: mcp.url("/org"),
          },
          {
            ...remote,
            id: servers.own,
            spaceId,
            userId: ownerId,
            slug: "notes",
            name: "Notes",
            allBots: true,
            endpoint: mcp.url("/own"),
          },
        ],
      });
      // Shaped like mcp.servers.addAccount: same address, own slug, accountOfId, parent's bots.
      await prisma.mcpServer.create({
        data: {
          ...remote,
          id: servers.account,
          spaceId,
          userId: ownerId,
          slug: "notes_work",
          name: "Notes (Work)",
          allBots: true,
          accountOfId: servers.own,
          endpoint: mcp.url("/own"),
        },
      });
    });
  });

  beforeEach(() =>
    runAsSystem("qa fixture", async () => {
      mcp.reset();
      await prisma.botMcpServer.deleteMany({
        where: { botId: { in: [sharedBot, restrictedBot] } },
      });
      await prisma.mcpServer.update({
        where: { id: servers.org },
        data: { organizationTools: null as never },
      });
      await prisma.bot.update({ where: { id: sharedBot }, data: { spaceRole: "editor" } });
    }),
  );

  afterAll(async () => {
    await connector?.close();
    await mcp?.close();
    await runAsSystem("qa fixture", async () => {
      if (prisma) {
        await prisma.organization.deleteMany({ where: { id: organizationId } });
        await prisma.user.deleteMany({
          where: { id: { in: [ownerId, editorId, userId, outsiderId] } },
        });
        await prisma.$disconnect();
        await db.pool.end();
      }
    });
    await secrets.close();
  });

  it("case 1: switches saved before demotion to use-only still apply, but a new save is refused", async () => {
    const member = actorFor(userId);
    // While the bot lets everyone in the Space edit it, the member narrows the org server.
    await runAsTenant(member, () =>
      client(member).botMcpTools.set({
        botId: sharedBot,
        serverId: servers.org,
        allowAllTools: false,
        allowedTools: ["notes_read"],
      }),
    );
    // The bot's owner makes it use-only for the Space.
    await runAsSystem("qa fixture", () =>
      prisma.bot.update({ where: { id: sharedBot }, data: { spaceRole: "user" } }),
    );
    const listed = await runAsTenant(member, () =>
      client(member).botMcpTools.servers({ botId: sharedBot }),
    );
    expect(listed).toEqual([
      expect.objectContaining({
        serverId: servers.org,
        allowAllTools: false,
        allowedTools: ["notes_read"],
      }),
    ]);
    const tools = await runAsTenant(member, () =>
      client(member).botMcpTools.tools({ botId: sharedBot, serverId: servers.org }),
    );
    expect(tools.map((tool) => tool.name)).toEqual([...TOOLS]);
    const before = await rowsOf(sharedBot);
    await expect(
      runAsTenant(member, () =>
        client(member).botMcpTools.set({
          botId: sharedBot,
          serverId: servers.org,
          allowAllTools: true,
          allowedTools: [],
        }),
      ),
    ).rejects.toThrow();
    expect(await rowsOf(sharedBot)).toEqual(before);
    // The run still honours the saved switches: only notes_read of the org server.
    expect(await runTools(userId, sharedBot)).toEqual(["mcp__wiki__notes_read"]);
    // The owner's runs of the same bot are unaffected.
    expect(await runTools(ownerId, sharedBot)).toEqual(
      [
        ...TOOLS.map((tool) => `mcp__notes__${tool}`),
        ...TOOLS.map((tool) => `mcp__notes_work__${tool}`),
        ...TOOLS.map((tool) => `mcp__wiki__${tool}`),
      ].sort(),
    );
  });

  it("case 1b: a selected-access member with role user can see but not save", async () => {
    const member = actorFor(userId);
    const listed = await runAsTenant(member, () =>
      client(member).botMcpTools.servers({ botId: restrictedBot }),
    );
    expect(listed.map((server) => server.serverId)).toEqual([servers.org]);
    await expect(
      runAsTenant(member, () =>
        client(member).botMcpTools.set({
          botId: restrictedBot,
          serverId: servers.org,
          allowAllTools: false,
          allowedTools: [],
        }),
      ),
    ).rejects.toThrow();
    expect(await rowsOf(restrictedBot)).toEqual([]);
    // A selected-access editor can save.
    const editor = actorFor(editorId);
    await runAsTenant(editor, () =>
      client(editor).botMcpTools.set({
        botId: restrictedBot,
        serverId: servers.org,
        allowAllTools: false,
        allowedTools: ["notes_write"],
      }),
    );
    expect(await runTools(editorId, restrictedBot)).toEqual(["mcp__wiki__notes_write"]);
  });

  it("case 2: an outsider of a restricted bot is refused by servers, tools and set, and no server is reached", async () => {
    const outsider = actorFor(outsiderId);
    const api = () => client(outsider).botMcpTools;
    await expect(
      runAsTenant(outsider, () => api().servers({ botId: restrictedBot })),
    ).rejects.toThrow();
    await expect(
      runAsTenant(outsider, () => api().tools({ botId: restrictedBot, serverId: servers.org })),
    ).rejects.toThrow();
    await expect(
      runAsTenant(outsider, () =>
        api().set({
          botId: restrictedBot,
          serverId: servers.org,
          allowAllTools: false,
          allowedTools: [],
        }),
      ),
    ).rejects.toThrow();
    expect(mcp.requests).toEqual([]);
    expect(await rowsOf(restrictedBot)).toEqual([]);
  });

  it("case 3: an org admin's tool restriction limits the switches, the auto-flip and the run", async () => {
    await runAsSystem("qa fixture", () =>
      prisma.mcpServer.update({
        where: { id: servers.org },
        data: { organizationTools: ["notes_read", "notes_write"] },
      }),
    );
    const editor = actorFor(editorId);
    const tools = await runAsTenant(editor, () =>
      client(editor).botMcpTools.tools({ botId: sharedBot, serverId: servers.org }),
    );
    expect(tools.map((tool) => tool.name)).toEqual(["notes_read", "notes_write"]);
    expect(await runTools(editorId, sharedBot)).toEqual([
      "mcp__wiki__notes_read",
      "mcp__wiki__notes_write",
    ]);
    await runAsTenant(editor, () =>
      client(editor).botMcpTools.set({
        botId: sharedBot,
        serverId: servers.org,
        allowAllTools: false,
        allowedTools: ["notes_read"],
      }),
    );
    expect(await runTools(editorId, sharedBot)).toEqual(["mcp__wiki__notes_read"]);
    // A saved name the admin left out never reaches the run.
    await runAsTenant(editor, () =>
      client(editor).botMcpTools.set({
        botId: sharedBot,
        serverId: servers.org,
        allowAllTools: false,
        allowedTools: ["notes_read", "notes_delete"],
      }),
    );
    expect(await runTools(editorId, sharedBot)).toEqual(["mcp__wiki__notes_read"]);
    // What the panel saves once every listed tool is on.
    await runAsTenant(editor, () =>
      client(editor).botMcpTools.set({
        botId: sharedBot,
        serverId: servers.org,
        allowAllTools: true,
        allowedTools: [],
      }),
    );
    expect(await runTools(editorId, sharedBot)).toEqual([
      "mcp__wiki__notes_read",
      "mcp__wiki__notes_write",
    ]);
    // A call to the excluded tool is refused before it reaches the server.
    const events: unknown[] = [];
    await runAsTenant(editor, async () => {
      for await (const event of connector.execute(
        {
          tool: "mcp__wiki__notes_delete",
          args: {},
          executionId: randomUUID(),
          route: { connectorId: "mcp", toolName: "notes_delete", resourceId: servers.org },
        },
        {
          operationId: randomUUID(),
          traceId: randomUUID(),
          spaceId,
          userId: editorId,
          botId: sharedBot,
          signal: AbortSignal.timeout(20_000),
        },
      ))
        events.push(event);
    });
    expect(events).toEqual([{ type: "error", message: "MCP tool is not assigned to this bot" }]);
    expect(mcp.calls).toEqual([]);
  });

  it("case 4: each account of a server has its own switches, matching the run and a pinned watch", async () => {
    const owner = actorFor(ownerId);
    const listed = await runAsTenant(owner, () =>
      client(owner).botMcpTools.servers({ botId: sharedBot }),
    );
    expect(listed.map((server) => server.name)).toEqual(["Notes", "Notes (Work)", "Wiki"]);
    await runAsTenant(owner, () =>
      client(owner).botMcpTools.set({
        botId: sharedBot,
        serverId: servers.account,
        allowAllTools: false,
        allowedTools: ["notes_write"],
      }),
    );
    const shown = await runAsTenant(owner, () =>
      client(owner).botMcpTools.servers({ botId: sharedBot }),
    );
    expect(shown.find((server) => server.serverId === servers.account)).toMatchObject({
      allowAllTools: false,
      allowedTools: ["notes_write"],
    });
    expect(shown.find((server) => server.serverId === servers.own)).toMatchObject({
      allowAllTools: true,
    });
    const expected = [
      ...TOOLS.map((tool) => `mcp__notes__${tool}`),
      "mcp__notes_work__notes_write",
      ...TOOLS.map((tool) => `mcp__wiki__${tool}`),
    ].sort();
    expect(await runTools(ownerId, sharedBot)).toEqual(expected);
    expect(await runTools(ownerId, sharedBot, { pinnedWatch: true })).toEqual(expected);
    // The account's tools in the panel are the account's own server's.
    const tools = await runAsTenant(owner, () =>
      client(owner).botMcpTools.tools({ botId: sharedBot, serverId: servers.account }),
    );
    expect(tools.map((tool) => tool.name)).toEqual([...TOOLS]);
  });

  it("case 4b: with a member's own server using the org server's slug, the panel matches the run", async () => {
    await runAsSystem("qa fixture", () =>
      prisma.mcpServer.create({
        data: {
          id: servers.memberOwnSameSlug,
          transport: "streamable_http",
          enabled: true,
          spaceId,
          userId: editorId,
          slug: "wiki",
          name: "My wiki",
          allBots: true,
          endpoint: mcp.url("/member-wiki"),
        },
      }),
    );
    try {
      const editor = actorFor(editorId);
      const listed = await runAsTenant(editor, () =>
        client(editor).botMcpTools.servers({ botId: sharedBot }),
      );
      // Runs leave out the organization's same-slug server, and so does the panel.
      expect(listed.map((server) => server.name)).toEqual(["My wiki"]);
      expect(await runTools(editorId, sharedBot)).toEqual(
        TOOLS.map((tool) => `mcp__wiki__${tool}`).sort(),
      );
      expect(mcp.requests.every((path) => path === "/member-wiki")).toBe(true);
    } finally {
      await runAsSystem("qa fixture", () =>
        prisma.mcpServer.delete({ where: { id: servers.memberOwnSameSlug } }),
      );
    }
  });

  it("case 5: an editor's MCP switch is what the run gets, and other people are unaffected", async () => {
    const editor = actorFor(editorId);
    await runAsTenant(editor, () =>
      client(editor).botMcpTools.set({
        botId: sharedBot,
        serverId: servers.org,
        allowAllTools: false,
        allowedTools: ["notes_read", "notes_delete"],
      }),
    );
    expect(await runTools(editorId, sharedBot)).toEqual([
      "mcp__wiki__notes_delete",
      "mcp__wiki__notes_read",
    ]);
    expect(await runTools(userId, sharedBot)).toEqual(
      TOOLS.map((tool) => `mcp__wiki__${tool}`).sort(),
    );
  });
});
