// @vitest-environment jsdom

import type { BotMcpServer, McpServer, SpacePolicyView } from "@rakazo/contracts";
import {
  MCP_DISABLED_BY_SPACE_POLICY,
  MCP_OAUTH_CLIENT_REQUIRED,
  NO_SPACE_POLICY,
} from "@rakazo/contracts";
import { deferred, flush } from "@rakazo/core/test-async";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactElement, KeyboardEvent as ReactKeyboardEvent, ReactNode } from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { beforeEach, expect, it, vi } from "vitest";
import { connectMcpOauth } from "../../lib/integrations/mcp-connect";
import { spaceChanged } from "../../lib/query/space-changes";
import { SpaceRpcProvider } from "../../lib/query/space-rpc";
import { McpServersOverlay } from "./McpServersOverlay";

const mocks = vi.hoisted(() => ({
  list: vi.fn(),
  create: vi.fn(),
  createForBots: vi.fn(),
  createForOrganization: vi.fn(),
  test: vi.fn(),
  tools: vi.fn(),
  update: vi.fn(),
  save: vi.fn(),
  agents: vi.fn(),
}));
const access = vi.hoisted(() => ({
  all: vi.fn(),
  bots: vi.fn(),
  toolNames: vi.fn(),
  setToolAccess: vi.fn(),
}));
const api = vi.hoisted(() => ({
  mcp: { servers: mocks, assignments: access, oauth: { disconnect: vi.fn() } },
  bots: { list: access.bots },
  spacePolicy: { get: vi.fn() },
  me: vi.fn(),
}));
// One space, so no "Available in" choice appears.
vi.mock("../../components/integrations/space-availability", () => ({
  AvailabilityControl: () => null,
  AvailabilityLabel: () => null,
  reachesOtherSpaces: () => false,
  useOwnSpaces: () => [],
}));

const organizations = vi.hoisted(() => ({
  current: {
    organizations: [] as Array<{
      id: string;
      name: string;
      role: string;
      memberCount: number;
      spaceIds?: string[];
    }>,
    activeOrganizationId: null as string | null,
  },
}));
vi.mock("../../lib/spaces/organizations", () => ({
  useOrganizations: () => organizations.current,
}));

vi.mock("../../lib/query/rpc", () => ({
  rpc: api,
  rpcForSpace: () => api,
  createSpaceRpc: () => api,
  selectedSpaceId: () => null,
}));
vi.mock("../../lib/integrations/mcp-connect", () => ({
  MCP_OAUTH_CHANNEL: "test",
  mcpOAuthRedirectUri: () => "https://app.example.test/mcp/oauth/callback",
  connectMcpOauth: vi.fn(),
}));
vi.mock("../../lib/copy-text", () => ({
  useCopyText: () => [false, vi.fn()] as const,
}));
vi.mock("@rakazo/ui-web", async () => {
  const { cloneElement, createElement } = await import("react");
  const container = ({ children }: { children: ReactNode }) => createElement("div", null, children);
  return Object.fromEntries([
    [
      "Dialog",
      ({
        children,
        open,
        onOpenChange,
      }: {
        children: ReactNode;
        open?: boolean;
        onOpenChange?: (open: boolean) => void;
      }) =>
        open === false
          ? null
          : createElement(
              "div",
              {
                role: "dialog",
                onKeyDown: (event: ReactKeyboardEvent) => {
                  if (event.key !== "Escape") return;
                  event.stopPropagation();
                  onOpenChange?.(false);
                },
              },
              children,
            ),
    ],
    ["BotAvatar", () => null],
    ...[
      "AlertDialog",
      "AlertDialogContent",
      "AlertDialogDescription",
      "AlertDialogFooter",
      "AlertDialogHeader",
      "AlertDialogTitle",
      "AlertDialogCancel",
      "DialogClose",
      "DialogContent",
      "DialogDescription",
      "DialogHeader",
      "DialogTitle",
      "DropdownMenu",
      "DropdownMenuContent",
      "DropdownMenuSeparator",
      "Field",
      "FieldError",
      "FieldGroup",
      "FieldTitle",
      "SectionHeading",
      "Spinner",
      "Tabs",
      "TabsList",
      "TabsTrigger",
      "Toggle",
    ].map((name) => [name, container]),
    [
      "Button",
      ({
        children,
        onClick,
        disabled,
        "aria-label": label,
      }: {
        children: ReactNode;
        onClick: () => void;
        disabled: boolean;
        "aria-label"?: string;
      }) => createElement("button", { onClick, disabled, "aria-label": label }, children),
    ],
    [
      "DropdownMenuTrigger",
      ({ children, render }: { children: ReactNode; render: ReactElement }) =>
        cloneElement(render, {}, children),
    ],
    ...["AlertDialogAction", "DropdownMenuItem"].map((name) => [
      name,
      ({
        children,
        onClick,
        disabled,
      }: {
        children: ReactNode;
        onClick: () => void;
        disabled?: boolean;
      }) => createElement("button", { onClick, disabled }, children),
    ]),
    [
      "DropdownMenuCheckboxItem",
      ({
        children,
        checked,
        disabled,
        onCheckedChange,
      }: {
        children: ReactNode;
        checked: boolean;
        disabled?: boolean;
        onCheckedChange: (checked: boolean) => void;
      }) =>
        createElement(
          "button",
          { "aria-checked": checked, disabled, onClick: () => onCheckedChange(!checked) },
          children,
        ),
    ],
    [
      "Input",
      ({
        id,
        value,
        placeholder,
        onChange,
        "aria-label": label,
      }: {
        id?: string;
        value?: string;
        placeholder?: string;
        onChange?: () => void;
        "aria-label"?: string;
      }) =>
        createElement("input", {
          id,
          value,
          placeholder,
          onChange,
          readOnly: !onChange,
          "aria-label": label,
        }),
    ],
    [
      "FieldLabel",
      ({ children, htmlFor }: { children: ReactNode; htmlFor?: string }) =>
        createElement("label", { htmlFor }, children),
    ],
    ["Textarea", () => null],
    [
      "OptionSelect",
      ({
        options,
        disabled,
        onValueChange,
      }: {
        options: Array<{ value: string; label: string }>;
        disabled?: boolean;
        onValueChange: (value: string) => void;
      }) =>
        createElement(
          "div",
          null,
          options.map((option) =>
            createElement(
              "button",
              { key: option.value, disabled, onClick: () => onValueChange(option.value) },
              option.label,
            ),
          ),
        ),
    ],
    [
      "Checkbox",
      ({
        id,
        checked,
        onCheckedChange,
      }: {
        id?: string;
        checked?: boolean;
        onCheckedChange?: (checked: boolean) => void;
      }) =>
        createElement("button", {
          id,
          type: "button",
          "aria-pressed": String(checked === true),
          onClick: () => onCheckedChange?.(!checked),
        }),
    ],
    ["toast", { success: vi.fn(), error: vi.fn() }],
  ]);
});

let client: QueryClient;
beforeEach(() => {
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  api.spacePolicy.get.mockReset().mockResolvedValue({ ...NO_SPACE_POLICY, canEdit: true });
  access.all.mockReset().mockResolvedValue([]);
  access.toolNames.mockReset();
  access.setToolAccess.mockReset();
  mocks.agents.mockReset();
  mocks.save.mockReset();
  access.bots.mockReset().mockResolvedValue([]);
  organizations.current = { organizations: [], activeOrganizationId: null };
});

function overlay(editServerId?: string, stdioEnabled = true) {
  return (
    <QueryClientProvider client={client}>
      <McpServersOverlay
        editServerId={editServerId}
        stdioEnabled={stdioEnabled}
        onClose={() => {}}
      />
    </QueryClientProvider>
  );
}

function server(id: string, status = "unknown") {
  return {
    id,
    name: id,
    transport: "stdio",
    oauthStatus: "none",
    health: { status },
    enabled: true,
  } as McpServer;
}

function oauthServer(id: string) {
  return {
    id,
    name: id,
    transport: "streamable_http",
    endpoint: "https://provider.example.com/mcp",
    oauthStatus: "connected",
    health: { status: "ok" },
    enabled: true,
  } as McpServer;
}

it("disconnecting also empties the server's own sign-in browser", async () => {
  const clear = vi.fn().mockResolvedValue(undefined);
  window.rakazoDesktop = {
    platform: "darwin",
    mcpBrowser: { clear, onOAuthCallback: () => () => {} },
  } as unknown as NonNullable<Window["rakazoDesktop"]>;
  mocks.list.mockReset().mockResolvedValue([oauthServer("Mobbin")]);
  api.mcp.oauth.disconnect.mockReset().mockResolvedValue({ ok: true });
  const host = document.createElement("div");
  const root = createRoot(host);
  try {
    await act(async () => root.render(overlay()));
    await vi.waitFor(() => expect(host.textContent).toContain("Disconnect"));
    const item = Array.from(host.querySelectorAll("button")).find(
      (button) => button.textContent === "Disconnect",
    );
    await act(async () => item?.click());
    await vi.waitFor(() => expect(clear).toHaveBeenCalledWith("Mobbin"));
    expect(api.mcp.oauth.disconnect).toHaveBeenCalledWith({ serverId: "Mobbin" });
  } finally {
    await act(async () => root.unmount());
    delete window.rakazoDesktop;
  }
});

it("offers stdio only where the deployment runs it, and still shows existing stdio servers", async () => {
  mocks.list
    .mockReset()
    .mockResolvedValue([
      { ...server("files"), hasArgs: false, envKeys: [], fileKeys: [], headerKeys: [] },
    ]);
  const host = document.createElement("div");
  const root = createRoot(host);
  try {
    await act(async () => root.render(overlay(undefined, false)));
    await vi.waitFor(() => expect(host.textContent).toContain("files"));
    expect(host.textContent).not.toContain("STDIO");

    // Editing an existing stdio server keeps its tab until the edit ends.
    await act(async () => root.render(overlay("files", false)));
    await vi.waitFor(() => expect(host.textContent).toContain("STDIO"));
    const button = (label: string) =>
      Array.from(host.querySelectorAll("button")).find((item) => item.textContent === label);
    const back = () => host.querySelector<HTMLButtonElement>('button[aria-label="Back"]');
    await act(async () => back()?.click());
    expect(host.textContent).not.toContain("STDIO");

    await act(async () => root.render(overlay()));
    await act(async () => button("Add server")?.click());
    expect(host.textContent).toContain("STDIO");
  } finally {
    await act(async () => root.unmount());
  }
});

it("keeps each concurrent connection test busy until its own request finishes", async () => {
  const servers = ["one", "two"].map(
    (id) =>
      ({
        id,
        name: id,
        transport: "stdio",
        oauthStatus: "none",
        health: { status: "unknown" },
        enabled: true,
      }) as McpServer,
  );
  mocks.list.mockResolvedValue(servers);
  const finish = new Map<string, (server: McpServer) => void>();
  mocks.test.mockImplementation(
    ({ id }: { id: string }) => new Promise((resolve) => finish.set(id, resolve)),
  );
  const host = document.createElement("div");
  const root = createRoot(host);
  try {
    await act(async () => root.render(overlay()));
    await vi.waitFor(() => expect(host.textContent).toContain("Test connection"));
    const buttons = Array.from(host.querySelectorAll("button")).filter((button) =>
      button.textContent?.includes("Test connection"),
    );
    expect(buttons).toHaveLength(2);
    await act(async () => {
      buttons[0]?.click();
      buttons[1]?.click();
    });
    expect(buttons.every((button) => button.disabled)).toBe(true);
    await act(async () => finish.get("two")?.(servers[1] as McpServer));
    expect(buttons[0]?.disabled).toBe(true);
    expect(buttons[1]?.disabled).toBe(false);
    await act(async () => finish.get("one")?.(servers[0] as McpServer));
    expect(buttons.every((button) => !button.disabled)).toBe(true);
  } finally {
    await act(async () => root.unmount());
  }
});

it.each([
  [403, 2],
  [404, 2],
  [503, 5],
])("after a %i install poll, list requests total %i", async (status, requests) => {
  vi.useFakeTimers();
  const installing = {
    id: "one",
    name: "one",
    transport: "stdio",
    oauthStatus: "none",
    health: { status: "installing" },
    enabled: true,
  } as McpServer;
  mocks.list
    .mockReset()
    .mockResolvedValueOnce([installing])
    .mockRejectedValueOnce(Object.assign(new Error("Refused"), { status }))
    .mockResolvedValue([installing]);
  const host = document.createElement("div");
  const root = createRoot(host);
  try {
    await act(async () => root.render(overlay()));
    await act(async () => vi.advanceTimersByTimeAsync(10_000));
    expect(mocks.list).toHaveBeenCalledTimes(requests);
  } finally {
    await act(async () => root.unmount());
    vi.useRealTimers();
  }
});

it("opens a server's form and saves it in place, sending blank values to keep what is stored", async () => {
  const server = {
    id: "srv_1",
    slug: "docs",
    name: "docs",
    description: "",
    transport: "streamable_http",
    endpoint: "https://mcp.example.test/mcp",
    command: null,
    hasArgs: false,
    envKeys: [],
    fileKeys: [],
    headerKeys: ["Authorization", "X-Team"],
    oauthStatus: "none",
    oauthClientId: null,
    hasSecret: false,
    health: { status: "unknown" },
    enabled: true,
  } as unknown as McpServer;
  mocks.list.mockReset().mockResolvedValue([server]);
  mocks.update.mockReset().mockResolvedValue(server);
  const host = document.createElement("div");
  const root = createRoot(host);
  try {
    await act(async () => root.render(overlay("srv_1")));
    const save = await vi.waitFor(() => {
      const button = Array.from(host.querySelectorAll("button")).find(
        (item) => item.textContent === "Save",
      );
      expect(button).toBeDefined();
      return button;
    });
    await act(async () => save?.click());
    expect(mocks.update).toHaveBeenCalledWith({
      id: "srv_1",
      config: expect.objectContaining({
        slug: "docs",
        transport: "streamable_http",
        endpoint: "https://mcp.example.test/mcp",
        headers: { Authorization: "", "X-Team": "" },
      }),
    });
  } finally {
    await act(async () => root.unmount());
  }
});

it("saves a server that must keep tool results whole", async () => {
  const server = {
    id: "srv_1",
    slug: "docs",
    name: "docs",
    description: "",
    transport: "streamable_http",
    endpoint: "https://mcp.example.test/mcp",
    command: null,
    hasArgs: false,
    envKeys: [],
    fileKeys: [],
    headerKeys: [],
    oauthStatus: "none",
    oauthClientId: null,
    hasSecret: false,
    health: { status: "unknown" },
    enabled: true,
  } as unknown as McpServer;
  mocks.list.mockReset().mockResolvedValue([server]);
  mocks.update.mockReset().mockResolvedValue(server);
  const host = document.createElement("div");
  const root = createRoot(host);
  try {
    await act(async () => root.render(overlay("srv_1")));
    await vi.waitFor(() =>
      expect(host.querySelector<HTMLInputElement>("#mcp-name")?.value).toBe("docs"),
    );
    const box = host.querySelector<HTMLButtonElement>("#mcp-verbatim-results");
    expect(box?.getAttribute("aria-pressed")).toBe("false");
    await act(async () => box?.click());
    await vi.waitFor(() =>
      expect(host.querySelector("#mcp-verbatim-results")?.getAttribute("aria-pressed")).toBe(
        "true",
      ),
    );
    const save = Array.from(host.querySelectorAll("button")).find(
      (item) => item.textContent === "Save",
    );
    await act(async () => save?.click());
    expect(mocks.update).toHaveBeenCalledWith({
      id: "srv_1",
      config: expect.objectContaining({ verbatimResults: true }),
    });
  } finally {
    await act(async () => root.unmount());
  }
});

it("points a server that cannot register a client at the client ID fields", async () => {
  const remote = {
    id: "srv_1",
    slug: "docs",
    name: "docs",
    description: "",
    transport: "streamable_http",
    endpoint: "https://mcp.example.test/mcp",
    command: null,
    hasArgs: false,
    envKeys: [],
    fileKeys: [],
    headerKeys: [],
    oauthStatus: "none",
    oauthClientId: null,
    hasSecret: false,
    health: { status: "unknown" },
    enabled: true,
  } as unknown as McpServer;
  const needsClient = {
    ...remote,
    health: { status: "error", code: MCP_OAUTH_CLIENT_REQUIRED },
  } as unknown as McpServer;
  mocks.list.mockReset().mockResolvedValueOnce([remote]).mockResolvedValue([needsClient]);
  vi.mocked(connectMcpOauth).mockRejectedValueOnce(
    Object.assign(new Error("Incompatible auth server"), { code: MCP_OAUTH_CLIENT_REQUIRED }),
  );
  const host = document.createElement("div");
  const root = createRoot(host);
  const button = (label: string) =>
    Array.from(host.querySelectorAll("button")).find((item) => item.textContent === label);
  const advancedOpen = () =>
    host.querySelector('[data-slot="disclosure"]')?.hasAttribute("data-open") ?? false;
  try {
    await act(async () => root.render(overlay()));
    await vi.waitFor(() => expect(button("Connect OAuth")).toBeDefined());
    expect(advancedOpen()).toBe(false);

    await act(async () => button("Connect OAuth")?.click());
    expect(host.querySelector('[role="alert"]')?.textContent).toBe("Needs an OAuth client ID");
    expect(button("Save")).toBeDefined();
    expect(advancedOpen()).toBe(true);

    await act(async () =>
      host.querySelector<HTMLButtonElement>('button[aria-label="Back"]')?.click(),
    );
    // The server now says why, and a sign-in that cannot work is no longer offered.
    await vi.waitFor(() =>
      expect(host.querySelector('[data-testid="mcp-health"]')?.textContent).toContain(
        "Needs an OAuth client ID",
      ),
    );
    expect(button("Connect OAuth")).toBeUndefined();
    await act(async () => button("Edit")?.click());
    expect(advancedOpen()).toBe(true);
  } finally {
    await act(async () => root.unmount());
  }
});

it("never shows stored stdio arguments and sends none back when they were not edited", async () => {
  const server = {
    id: "srv_2",
    slug: "files",
    name: "files",
    description: "",
    transport: "stdio",
    endpoint: null,
    command: "npx",
    hasArgs: true,
    envKeys: [],
    fileKeys: [],
    headerKeys: [],
    oauthStatus: "none",
    oauthClientId: null,
    hasSecret: false,
    health: { status: "unknown" },
    enabled: true,
  } as unknown as McpServer;
  mocks.list.mockReset().mockResolvedValue([server]);
  mocks.update.mockReset().mockResolvedValue(server);
  const host = document.createElement("div");
  const root = createRoot(host);
  try {
    await act(async () => root.render(overlay("srv_2")));
    const save = await vi.waitFor(() => {
      const button = Array.from(host.querySelectorAll("button")).find(
        (item) => item.textContent === "Save",
      );
      expect(button).toBeDefined();
      return button;
    });
    const args = host.querySelector<HTMLInputElement>("#mcp-args");
    expect(args?.value).toBe("");
    expect(args?.placeholder).toBe("Stored encrypted");
    await act(async () => save?.click());
    expect(mocks.update).toHaveBeenCalledWith({
      id: "srv_2",
      config: expect.objectContaining({ args: [] }),
    });
  } finally {
    await act(async () => root.unmount());
  }
});

it("keeps a stored OAuth client it shows when the edit leaves it alone", async () => {
  const server = {
    id: "srv_3",
    slug: "mail",
    name: "mail",
    description: "",
    transport: "stdio",
    endpoint: null,
    command: "npx",
    hasArgs: false,
    envKeys: ["TOKEN"],
    fileKeys: [],
    headerKeys: [],
    oauthStatus: "connected",
    oauthClientId: "client-placeholder",
    oauthAuthorizationServer: "https://issuer.example.test/",
    hasSecret: true,
    health: { status: "unknown" },
    enabled: true,
  } as unknown as McpServer;
  mocks.list.mockReset().mockResolvedValue([server]);
  mocks.update.mockReset().mockResolvedValue(server);
  const host = document.createElement("div");
  const root = createRoot(host);
  try {
    await act(async () => root.render(overlay("srv_3")));
    const advanced = await vi.waitFor(() => {
      const button = Array.from(host.querySelectorAll("button")).find(
        (item) => item.textContent === "Advanced",
      );
      expect(button).toBeDefined();
      return button;
    });
    await act(async () => advanced?.click());
    expect(host.querySelector<HTMLInputElement>("#mcp-oauth-client-id")?.value).toBe(
      "client-placeholder",
    );
    const save = Array.from(host.querySelectorAll("button")).find(
      (item) => item.textContent === "Save",
    );
    await act(async () => save?.click());
    expect(mocks.update).toHaveBeenCalledTimes(1);
    expect(mocks.update.mock.calls[0]?.[0].config.oauthClient).toBeUndefined();
  } finally {
    await act(async () => root.unmount());
  }
});

it("asks for a stdio client's authorization server instead of sending it blank", async () => {
  const server = {
    id: "srv_4",
    slug: "mail",
    name: "mail",
    description: "",
    transport: "stdio",
    endpoint: null,
    command: "npx",
    hasArgs: false,
    envKeys: [],
    fileKeys: [],
    headerKeys: [],
    oauthStatus: "connected",
    oauthClientId: "client-placeholder",
    oauthAuthorizationServer: "https://issuer.example.test/",
    hasSecret: true,
    health: { status: "unknown" },
    enabled: true,
  } as unknown as McpServer;
  mocks.list.mockReset().mockResolvedValue([server]);
  mocks.update.mockReset().mockResolvedValue(server);
  const host = document.createElement("div");
  const root = createRoot(host);
  const button = (label: string) =>
    Array.from(host.querySelectorAll("button")).find((item) => item.textContent === label);
  try {
    await act(async () => root.render(overlay("srv_4")));
    await vi.waitFor(() => expect(button("Advanced")).toBeDefined());
    await act(async () => button("Advanced")?.click());
    await act(async () => {
      const input = host.querySelector<HTMLInputElement>("#mcp-oauth-authorization-server")!;
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => button("Save")?.click());
    expect(mocks.update).not.toHaveBeenCalled();
    expect(host.textContent).toContain("Add the OAuth client's authorization server.");
  } finally {
    await act(async () => root.unmount());
  }
});

it("reopens with cached servers and refreshes them in the background", async () => {
  mocks.list.mockReset().mockResolvedValue([server("cached")]);
  const host = document.createElement("div");
  const first = createRoot(host);
  await act(async () => first.render(overlay()));
  await vi.waitFor(() => expect(host.textContent).toContain("cached"));
  await act(async () => first.unmount());
  await client.invalidateQueries();

  const finish = deferred<McpServer[]>();
  mocks.list.mockImplementationOnce(() => finish.promise);
  const second = createRoot(host);
  try {
    await act(async () => second.render(overlay()));
    // Painted from the cache while the refresh is still out.
    expect(host.textContent).toContain("cached");
    expect(mocks.list).toHaveBeenCalledTimes(2);
    await act(async () => finish.resolve([server("cached"), server("added")]));
    await vi.waitFor(() => expect(host.textContent).toContain("added"));
  } finally {
    await act(async () => second.unmount());
  }
});

it("keeps a test result when an older list read lands after it", async () => {
  mocks.list.mockReset().mockResolvedValue([server("one")]);
  const host = document.createElement("div");
  const first = createRoot(host);
  await act(async () => first.render(overlay()));
  await act(async () => first.unmount());
  await client.invalidateQueries();

  const finishRead = deferred<McpServer[]>();
  mocks.list.mockImplementationOnce(() => finishRead.promise);
  mocks.test.mockReset().mockResolvedValue(server("one", "ok"));
  const second = createRoot(host);
  try {
    await act(async () => second.render(overlay()));
    const testButton = Array.from(host.querySelectorAll("button")).find((button) =>
      button.textContent?.includes("Test connection"),
    );
    await act(async () => testButton?.click());
    // The read started before the test and must not bring back its older health.
    await act(async () => finishRead.resolve([server("one")]));
    await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
    const cached = client
      .getQueryCache()
      .findAll({ predicate: (query) => JSON.stringify(query.queryKey).includes('"servers"') })
      .map((query) => query.state.data as McpServer[] | undefined);
    expect(cached[0]?.[0]?.health.status).toBe("ok");
  } finally {
    await act(async () => second.unmount());
  }
});

it.each([
  ["still loading", () => new Promise(() => undefined)],
  ["failed", () => Promise.reject(new Error("offline"))],
])("keeps agent access unchangeable while assignments are %s", async (state, read) => {
  mocks.list.mockReset().mockResolvedValue([server("docs")]);
  access.bots.mockResolvedValue([{ id: "bot_1", name: "Ada" }]);
  access.all.mockImplementation(read);
  const host = document.createElement("div");
  const root = createRoot(host);
  try {
    await act(async () => root.render(overlay()));
    const trigger = () =>
      Array.from(host.querySelectorAll("button")).find((item) => item.textContent === "No bots");
    await vi.waitFor(() => expect(trigger()?.disabled).toBe(true));
    for (const item of host.querySelectorAll("button[aria-checked]"))
      await act(async () => (item as HTMLButtonElement).click());
    expect(mocks.agents).not.toHaveBeenCalled();
    if (state === "failed") {
      await vi.waitFor(() => expect(host.textContent).toContain("Could not load MCP servers"));
    }
  } finally {
    await act(async () => root.unmount());
  }
});

it("waits for one bot access change before taking the next", async () => {
  // Each change sends the whole list, so a second one built on the old list would undo the first.
  mocks.list.mockReset().mockResolvedValue([server("docs")]);
  mocks.agents.mockReturnValue(deferred().promise);
  access.bots.mockResolvedValue([
    { id: "bot_1", name: "Ada", color: "#F97316" },
    { id: "bot_2", name: "Grace", color: "#6366F1" },
  ]);
  access.all.mockResolvedValue(
    ["bot_1", "bot_2"].map((botId) => ({
      botId,
      serverId: "docs",
      allowAllTools: true,
      allowedTools: [],
    })),
  );
  const host = document.createElement("div");
  const root = createRoot(host);
  try {
    await act(async () => root.render(overlay()));
    const option = (name: string) =>
      Array.from(host.querySelectorAll<HTMLButtonElement>("button[aria-checked]")).find(
        (item) => item.textContent === name,
      );
    await vi.waitFor(() => expect(option("Ada")?.getAttribute("aria-checked")).toBe("true"));
    await act(async () => option("Ada")!.click());
    await act(async () => option("Grace")!.click());
    expect(mocks.agents.mock.calls).toEqual([[{ id: "docs", allBots: false, botIds: ["bot_2"] }]]);
  } finally {
    await act(async () => root.unmount());
  }
});

it("says that a bot access change failed and takes another", async () => {
  mocks.list.mockReset().mockResolvedValue([{ ...server("docs"), allBots: true }]);
  mocks.agents.mockRejectedValue(new Error("offline"));
  access.bots.mockResolvedValue([
    { id: "bot_1", name: "Ada", color: "#F97316" },
    { id: "bot_2", name: "Grace", color: "#6366F1" },
  ]);
  const host = document.createElement("div");
  const root = createRoot(host);
  try {
    await act(async () => root.render(overlay()));
    const option = () =>
      Array.from(host.querySelectorAll<HTMLButtonElement>("button[aria-checked]")).find(
        (item) => item.textContent === "Ada",
      );
    await vi.waitFor(() => expect(option()?.disabled).toBe(false));
    await act(async () => option()!.click());
    await vi.waitFor(() => expect(host.textContent).toContain("offline"));
    await act(async () => option()!.click());
    expect(mocks.agents).toHaveBeenCalledTimes(2);
  } finally {
    await act(async () => root.unmount());
  }
});

it("narrows a server shared with every agent to the ones left selected", async () => {
  const shared = { ...server("docs"), allBots: true };
  mocks.list.mockReset().mockResolvedValue([shared]);
  mocks.agents.mockResolvedValue({ server: { ...shared, allBots: false }, assignments: [] });
  access.bots.mockResolvedValue([
    { id: "bot_1", name: "Ada", color: "#F97316" },
    { id: "bot_2", name: "Grace", color: "#6366F1" },
  ]);
  access.all.mockResolvedValue([
    { botId: "bot_1", serverId: "other", allowAllTools: true, allowedTools: [] },
  ]);
  const host = document.createElement("div");
  const root = createRoot(host);
  try {
    await act(async () => root.render(overlay()));
    const option = (name: string) =>
      Array.from(host.querySelectorAll<HTMLButtonElement>("button[aria-checked]")).find(
        (item) => item.textContent === name,
      );
    const trigger = () =>
      Array.from(host.querySelectorAll("button")).find(
        (item) => !item.hasAttribute("aria-checked") && item.textContent === "All bots",
      );
    await vi.waitFor(() => expect(trigger()?.disabled).toBe(false));
    expect(option("Grace")?.getAttribute("aria-checked")).toBe("true");
    mocks.list.mockResolvedValue([{ ...shared, allBots: false }]);
    await act(async () => option("Ada")!.click());
    expect(mocks.agents).toHaveBeenCalledWith({ id: "docs", allBots: false, botIds: ["bot_2"] });
    await vi.waitFor(() => expect(option("All bots")?.getAttribute("aria-checked")).toBe("false"));
    await act(async () => option("All bots")!.click());
    expect(mocks.agents).toHaveBeenLastCalledWith({ id: "docs", allBots: true, botIds: [] });
  } finally {
    await act(async () => root.unmount());
  }
});

it("says when reopening could not refresh, while still showing the cached servers", async () => {
  mocks.list.mockReset().mockResolvedValue([server("cached")]);
  const host = document.createElement("div");
  const first = createRoot(host);
  await act(async () => first.render(overlay()));
  await vi.waitFor(() => expect(host.textContent).toContain("cached"));
  await act(async () => first.unmount());
  await client.invalidateQueries();

  mocks.list.mockRejectedValue(new Error("offline"));
  const second = createRoot(host);
  try {
    await act(async () => second.render(overlay()));
    await vi.waitFor(() => expect(host.textContent).toContain("Could not load MCP servers"));
    expect(host.textContent).toContain("cached");
  } finally {
    await act(async () => second.unmount());
  }
});

it("keeps the first server's form open until saving it has finished", async () => {
  const created = {
    ...server("docs"),
    transport: "streamable_http",
    endpoint: "https://mcp.example.test/mcp",
    hasArgs: false,
    envKeys: [],
    fileKeys: [],
    headerKeys: [],
  } as McpServer;
  mocks.list.mockReset().mockResolvedValueOnce([]).mockResolvedValue([created]);
  mocks.create.mockReset().mockResolvedValue(created);
  mocks.test.mockReset().mockResolvedValue(created);
  let releaseBots = () => {};
  access.bots
    .mockResolvedValueOnce([])
    .mockImplementationOnce(() => new Promise((resolve) => (releaseBots = () => resolve([]))));
  const host = document.createElement("div");
  const root = createRoot(host);
  const type = (selector: string, value: string) => {
    const input = host.querySelector<HTMLInputElement>(selector)!;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  };
  const addServer = () =>
    Array.from(host.querySelectorAll("button")).find((item) => item.textContent === "Add server");
  try {
    await act(async () => root.render(overlay()));
    await vi.waitFor(() => expect(host.querySelector("#mcp-name")).not.toBeNull());
    await act(async () => {
      type("#mcp-name", "docs");
      type("#mcp-endpoint", "https://mcp.example.test/mcp");
    });
    await act(async () => addServer()?.click());
    const listed = () =>
      client
        .getQueryCache()
        .getAll()
        .some((query) => (query.state.data as McpServer[] | undefined)?.[0]?.id === "docs");
    await vi.waitFor(() => expect(listed()).toBe(true));
    await act(() => new Promise((resolve) => setTimeout(resolve, 10)));
    // The list arrives before the rest of the refresh; the form must not give way to it yet,
    // or an "Add server" click there is undone when the save finishes.
    expect(host.querySelector("#mcp-name")).not.toBeNull();

    await act(async () => releaseBots());
    await vi.waitFor(() => expect(host.querySelector("#mcp-name")).toBeNull());
    await act(async () => addServer()?.click());
    await act(async () => {});
    expect(host.querySelector<HTMLInputElement>("#mcp-name")?.value).toBe("");
  } finally {
    await act(async () => root.unmount());
  }
});

it("links callback mismatches in MCP settings to the shared recovery guide", async () => {
  mocks.list.mockReset().mockResolvedValue([
    {
      ...server("remote"),
      transport: "streamable_http",
      endpoint: "https://mcp.example.test/mcp",
    },
  ]);
  vi.mocked(connectMcpOauth).mockRejectedValueOnce(
    Object.assign(new Error("Sign-in configuration mismatch"), {
      code: "MCP_OAUTH_REDIRECT_MISMATCH",
    }),
  );
  const host = document.createElement("div");
  const root = createRoot(host);
  const connectButton = () =>
    Array.from(host.querySelectorAll("button")).find(
      (item) => item.textContent === "Connect OAuth",
    );
  try {
    await act(async () => root.render(overlay()));
    await vi.waitFor(() => expect(connectButton()).toBeDefined());
    await act(async () => connectButton()?.click());
    expect(host.querySelector('[role="alert"] a')?.getAttribute("href")).toBe(
      "https://rakazo.com/docs/troubleshooting/#mcp-oauth-redirect-mismatch",
    );
    expect(connectButton()?.disabled).toBe(false);
  } finally {
    await act(async () => root.unmount());
  }
});

it("keeps Save off while a stored header is renamed without a new value", async () => {
  const server = {
    id: "srv_1",
    slug: "docs",
    name: "docs",
    description: "",
    transport: "streamable_http",
    endpoint: "https://mcp.example.test/mcp",
    command: null,
    hasArgs: false,
    envKeys: [],
    fileKeys: [],
    headerKeys: ["X-Api-Key"],
    oauthStatus: "none",
    oauthClientId: null,
    hasSecret: false,
    health: { status: "unknown" },
    enabled: true,
  } as unknown as McpServer;
  mocks.list.mockReset().mockResolvedValue([server]);
  const host = document.createElement("div");
  const root = createRoot(host);
  const type = (label: string, value: string) => {
    const input = host.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)!;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  };
  const saveButton = () =>
    Array.from(host.querySelectorAll("button")).find((item) => item.textContent === "Save");
  try {
    await act(async () => root.render(overlay("srv_1")));
    const advanced = await vi.waitFor(() => {
      const button = Array.from(host.querySelectorAll("button")).find(
        (item) => item.textContent === "Advanced",
      );
      expect(button).toBeDefined();
      return button;
    });
    await act(async () => advanced?.click());
    await vi.waitFor(() =>
      expect(host.querySelector('input[aria-label="Header name"]')).not.toBeNull(),
    );
    await act(async () => type("Header name", "X-Key"));
    expect(saveButton()?.disabled).toBe(true);
    await act(async () => type("Header value", "new"));
    expect(saveButton()?.disabled).toBe(false);
  } finally {
    await act(async () => root.unmount());
  }
});

it("adds a server for chosen bots in one call that an older API refuses", async () => {
  const created = { ...server("docs"), allBots: false } as McpServer;
  mocks.list.mockReset().mockResolvedValue([]);
  mocks.list.mockResolvedValueOnce([]).mockResolvedValue([created]);
  mocks.create.mockReset();
  mocks.createForBots.mockReset().mockResolvedValue(created);
  mocks.agents.mockReset();
  mocks.test.mockReset().mockResolvedValue(created);
  access.bots.mockResolvedValue([
    { id: "bot_1", name: "Ada", color: "#F97316" },
    { id: "bot_2", name: "Grace", color: "#6366F1" },
  ]);
  access.all.mockResolvedValue([]);
  const host = document.createElement("div");
  const root = createRoot(host);
  const type = (selector: string, value: string) => {
    const input = host.querySelector<HTMLInputElement>(selector)!;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  };
  const option = (name: string) =>
    Array.from(host.querySelectorAll<HTMLButtonElement>("button[aria-checked]")).find(
      (item) => item.textContent === name,
    );
  try {
    await act(async () => root.render(overlay()));
    await vi.waitFor(() => expect(host.querySelector("#mcp-name")).not.toBeNull());
    await vi.waitFor(() => expect(option("Ada")?.disabled).toBe(false));
    await act(async () => {
      type("#mcp-name", "docs");
      type("#mcp-endpoint", "https://mcp.example.test/mcp");
    });
    await act(async () => option("Ada")!.click());
    const addServer = Array.from(host.querySelectorAll("button")).find(
      (item) => item.textContent === "Add server",
    );
    await act(async () => addServer?.click());
    await vi.waitFor(() =>
      expect(mocks.createForBots).toHaveBeenCalledWith(
        expect.objectContaining({ botIds: ["bot_2"] }),
      ),
    );
    // The form closes once the save has finished, with no error.
    await vi.waitFor(() => expect(host.querySelector("#mcp-name")).toBeNull());
    expect(host.textContent).not.toContain("Could not add MCP server");
    expect(mocks.create).not.toHaveBeenCalled();
    expect(mocks.agents).not.toHaveBeenCalled();
  } finally {
    await act(async () => root.unmount());
  }
});

it("shows an organization server the member cannot manage without its actions", async () => {
  mocks.list
    .mockReset()
    .mockResolvedValue([
      { ...oauthServer("Shared"), organization: true, manageable: false, oauthStatus: "reconnect" },
    ]);
  const host = document.createElement("div");
  const root = createRoot(host);
  try {
    await act(async () => root.render(overlay("Shared")));
    await vi.waitFor(() => expect(host.textContent).toContain("Organization"));
    expect(host.textContent).toContain("https://provider.example.com/mcp");
    expect(host.querySelector("#mcp-name")).toBeNull();
    expect(host.querySelector('button[aria-label="Actions for Shared"]')).toBeNull();
    expect(host.textContent).not.toContain("Reconnect OAuth");
  } finally {
    await act(async () => root.unmount());
  }
});

it.each([
  ["its shell's Space", "space_1"],
  ["the Space a shell without a saved one acts in", null],
])("lets an organization admin add a server for the organization of %s", async (_, bound) => {
  // Another tab selected a Space in Globex; this overlay saves to space_1, in Acme.
  api.me.mockReset().mockResolvedValue({ spaceId: "space_1" });
  organizations.current = {
    organizations: [
      { id: "org_1", name: "Acme", role: "admin", memberCount: 3, spaceIds: ["space_1"] },
      { id: "org_2", name: "Globex", role: "admin", memberCount: 3, spaceIds: ["space_2"] },
    ],
    activeOrganizationId: "org_2",
  };
  const created = { ...server("docs"), organization: true } as McpServer;
  mocks.list.mockReset().mockResolvedValueOnce([]).mockResolvedValue([created]);
  mocks.create.mockReset();
  mocks.createForOrganization.mockReset().mockResolvedValue(created);
  mocks.test.mockReset().mockResolvedValue(created);
  access.bots.mockResolvedValue([
    { id: "bot_1", name: "Ada", color: "#F97316" },
    { id: "bot_2", name: "Grace", color: "#6366F1" },
  ]);
  const host = document.createElement("div");
  const root = createRoot(host);
  const type = (selector: string, value: string) => {
    const input = host.querySelector<HTMLInputElement>(selector)!;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  };
  const button = (label: string) =>
    Array.from(host.querySelectorAll("button")).find((item) => item.textContent === label);
  try {
    await act(async () =>
      root.render(<SpaceRpcProvider spaceId={bound}>{overlay()}</SpaceRpcProvider>),
    );
    await vi.waitFor(() => expect(button("Ada")).toBeDefined());
    await vi.waitFor(() => expect(button("Acme")).toBeDefined());
    expect(button("Globex")).toBeUndefined();
    await act(async () => {
      type("#mcp-name", "docs");
      type("#mcp-endpoint", "https://mcp.example.test/mcp");
    });
    await act(async () => button("Acme")?.click());
    // Every agent can use an organization server, so there is no agent choice.
    expect(button("Ada")).toBeUndefined();
    await act(async () => button("Add server")?.click());
    await vi.waitFor(() =>
      expect(mocks.createForOrganization).toHaveBeenCalledWith(
        expect.objectContaining({ name: "docs", endpoint: "https://mcp.example.test/mcp" }),
      ),
    );
    expect(mocks.create).not.toHaveBeenCalled();
  } finally {
    await act(async () => root.unmount());
  }
});

it("shows the Redirect URI inside Advanced before a client ID is typed and links known issuers", async () => {
  const srv = {
    ...server("gmail"),
    envKeys: [],
    fileKeys: [],
    headerKeys: [],
    oauthClientId: null,
    oauthAuthorizationServer: "https://accounts.google.com",
    oauthRedirectUri: "https://deploy.example.test/mcp/oauth/callback",
  } as McpServer;
  mocks.list.mockReset().mockResolvedValue([srv]);
  const host = document.createElement("div");
  const root = createRoot(host);
  try {
    await act(async () => root.render(overlay(srv.id)));
    const advanced = await vi.waitFor(() => {
      const button = Array.from(host.querySelectorAll("button")).find(
        (item) => item.textContent === "Advanced",
      );
      expect(button).toBeDefined();
      return button;
    });
    await act(async () => advanced?.click());
    expect(host.querySelector<HTMLInputElement>("#mcp-oauth-client-id")?.value).toBe("");
    expect(host.querySelector<HTMLInputElement>("#mcp-oauth-redirect-uri")?.value).toBe(
      "https://deploy.example.test/mcp/oauth/callback",
    );
    const link = host.querySelector("a");
    expect(link?.textContent).toContain("Create Google OAuth client");
  } finally {
    await act(async () => root.unmount());
  }
});

async function toolEditorFixtures(
  allowedTools: string[],
  allowAllTools = false,
  assignmentsPending?: Promise<void>,
) {
  const chosen = { id: "chosen", name: "Editor" };
  const inherited = { id: "inherited", name: "Reader" };
  const savedServer = {
    ...oauthServer("Notes"),
    allBots: true,
    revision: 1,
    envKeys: [],
    fileKeys: [],
    headerKeys: [],
  };
  mocks.list.mockReset().mockResolvedValue([savedServer]);
  access.bots.mockResolvedValue([chosen, inherited]);
  const assignment: BotMcpServer = {
    id: "notes-editor",
    botId: chosen.id,
    serverId: "Notes",
    allowedTools,
    allowAllTools,
    createdAt: "2026-10-30T00:00:00.000Z",
    updatedAt: "2026-10-30T00:00:00.000Z",
  };
  access.all.mockResolvedValue([assignment]);
  if (assignmentsPending) {
    access.all.mockImplementationOnce(async () => {
      await assignmentsPending;
      return [assignment];
    });
  }
  access.toolNames.mockResolvedValue(["read.Notes", "resume"]);
  access.setToolAccess.mockImplementation(async (input) => ({ ...assignment, ...input }));
  const host = document.createElement("div");
  const root = createRoot(host);
  const toolDialog = () => host.querySelector("[role=dialog] [role=dialog]");
  const button = (label: string) =>
    Array.from((toolDialog() ?? host).querySelectorAll("button")).find(
      (item) => item.textContent === label,
    );
  const closeToolAccess = () =>
    act(async () => {
      toolDialog()!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
  const click = async (label: string) => {
    await vi.waitFor(() => expect(button(label)?.disabled).toBe(false));
    await act(async () => button(label)!.click());
  };
  const toggle = async (name: string) => {
    const checkbox = await vi.waitFor(() => {
      const label = Array.from(host.querySelectorAll("label")).find((item) =>
        item.textContent?.startsWith(name),
      );
      const control = Array.from(
        host.querySelectorAll<HTMLButtonElement>("button[aria-pressed]"),
      ).find((item) => item.id === label?.htmlFor);
      expect(control?.disabled).toBe(false);
      return control!;
    });
    await act(async () => checkbox.click());
  };
  await act(async () => root.render(overlay("Notes")));
  return {
    assignment,
    savedServer,
    host,
    button,
    click,
    closeToolAccess,
    toggle,
    unmount: () => act(async () => root.unmount()),
  };
}

it("shows the all-tools default as read-only and keeps unlisted tools and unsaved edits after retries", async () => {
  const ui = await toolEditorFixtures(["read.Notes", "old-tool"]);
  access.toolNames.mockRejectedValueOnce(new Error("Fixture discovery failed"));
  access.setToolAccess.mockRejectedValueOnce(new Error("Fixture save failed"));
  try {
    await ui.click("Tool access");
    await ui.click("Reader");
    expect(ui.host.textContent).toContain(
      "All tools, including future tools (default, read-only here).",
    );
    expect(access.toolNames).not.toHaveBeenCalled();
    await ui.click("Editor");
    await ui.click("Retry");
    expect(access.toolNames.mock.calls.map(([input]) => input)).toEqual([
      { id: ui.assignment.id },
      { id: ui.assignment.id },
    ]);
    await vi.waitFor(() => expect(ui.host.textContent).toContain("Not currently listed"));
    await ui.toggle("resume");
    await ui.closeToolAccess();
    access.toolNames.mockRejectedValueOnce(new Error("Fixture refresh failed"));
    await ui.click("Tool access");
    await ui.click("Retry");
    await ui.click("Save tool access");
    await vi.waitFor(() => expect(ui.host.querySelector("[role=alert]")).not.toBeNull());
    await ui.click("Save tool access");
    const policy = {
      id: ui.assignment.id,
      allowAllTools: false,
      allowedTools: ["read.Notes", "old-tool", "resume"],
    };
    expect(access.setToolAccess.mock.calls).toEqual([[policy], [policy]]);
    expect(mocks.agents).not.toHaveBeenCalled();
  } finally {
    await ui.unmount();
  }
});

it("saves selecting every listed tool, selecting none, and allowing future tools as distinct rules", async () => {
  const ui = await toolEditorFixtures([], true);
  try {
    await ui.click("Tool access");
    await ui.click("Editor");
    await ui.click("Selected tools only");
    await ui.click("Save tool access");
    await vi.waitFor(() => expect(ui.host.textContent).not.toContain("Save tool access"));
    await ui.toggle("read.Notes");
    await ui.toggle("resume");
    await ui.click("Save tool access");
    await vi.waitFor(() => expect(ui.host.textContent).not.toContain("Save tool access"));
    await ui.click("All tools, including future tools");
    await ui.click("Save tool access");
    expect(access.setToolAccess.mock.calls).toEqual([
      [{ id: ui.assignment.id, allowAllTools: false, allowedTools: ["read.Notes", "resume"] }],
      [{ id: ui.assignment.id, allowAllTools: false, allowedTools: [] }],
      [{ id: ui.assignment.id, allowAllTools: true, allowedTools: [] }],
    ]);
  } finally {
    await ui.unmount();
  }
});

it("waits for saved bot assignments before switching from All bots to Chosen bots", async () => {
  const assignments = deferred<void>();
  const ui = await toolEditorFixtures(["read.Notes"], false, assignments.promise);
  const option = (label: string) =>
    Array.from(ui.host.querySelectorAll<HTMLButtonElement>("button[aria-checked]")).find(
      (item) => item.textContent === label,
    );
  mocks.save.mockResolvedValue({ ...ui.savedServer, allBots: false, revision: 2 });
  try {
    await vi.waitFor(() => expect(option("All bots")?.disabled).toBe(true));
    await act(async () => option("All bots")!.click());
    expect(option("All bots")?.getAttribute("aria-checked")).toBe("true");

    await act(async () => assignments.resolve());
    await vi.waitFor(() => expect(option("All bots")?.disabled).toBe(false));
    await act(async () => option("All bots")!.click());
    expect(option("Editor")?.getAttribute("aria-checked")).toBe("true");
    expect(option("Reader")?.getAttribute("aria-checked")).toBe("false");
    await ui.click("Save");
    expect(mocks.save.mock.calls).toEqual([
      [expect.objectContaining({ id: "Notes", access: { allBots: false, botIds: ["chosen"] } })],
    ]);
    expect(access.setToolAccess).not.toHaveBeenCalled();
  } finally {
    await ui.unmount();
  }
});

it("waits for the current tool list before letting the user choose tools after a server URL change", async () => {
  const ui = await toolEditorFixtures([], true);
  const endpoint = "https://updated.example.test/mcp";
  const updated = { ...ui.savedServer, endpoint, revision: 2 };
  mocks.update.mockReset().mockImplementation(async () => {
    mocks.list.mockResolvedValue([updated]);
    return updated;
  });
  const current = deferred<string[]>();
  const refresh = deferred<string[]>();
  access.toolNames
    .mockResolvedValueOnce(["previous-tool"])
    .mockReturnValueOnce(current.promise)
    .mockReturnValueOnce(refresh.promise);
  try {
    await ui.click("Tool access");
    await ui.click("Editor");
    // Warm the first catalog without saving a tool policy.
    await ui.click("Selected tools only");
    expect(ui.host.textContent).toContain("previous-tool");
    await ui.click("Cancel");
    await ui.closeToolAccess();
    const input = ui.host.querySelector<HTMLInputElement>("#mcp-endpoint")!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
        input,
        endpoint,
      );
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    const saveServer = Array.from(ui.host.querySelectorAll("button")).find(
      (item) => item.textContent === "Save",
    );
    await act(async () => saveServer!.click());
    await vi.waitFor(() => expect(ui.host.querySelector("#mcp-name")).toBeNull());
    expect(mocks.update).toHaveBeenCalledWith(
      expect.objectContaining({ config: expect.objectContaining({ endpoint }) }),
    );

    await ui.click("Edit");
    await ui.click("Tool access");
    await ui.click("Editor");
    await vi.waitFor(() => expect(access.toolNames).toHaveBeenCalledTimes(2));
    expect(ui.button("Selected tools only")).toBeUndefined();
    expect(ui.host.textContent).toContain("Loading tools");
    await act(async () => current.resolve(["current-tool"]));
    await vi.waitFor(() => expect(ui.button("Selected tools only")?.disabled).toBe(false));
    // Switch bots to start another read with cached names for this revision.
    await ui.click("Reader");
    await ui.click("Editor");
    await vi.waitFor(() => expect(access.toolNames).toHaveBeenCalledTimes(3));
    expect(ui.button("Selected tools only")?.disabled).toBe(true);
    await act(async () => ui.button("Selected tools only")!.click());
    expect(ui.button("Save tool access")).toBeUndefined();
    await act(async () => refresh.resolve(["current-tool", "resume"]));
    await ui.click("Selected tools only");
    expect(ui.host.textContent).not.toContain("previous-tool");
    await ui.click("Save tool access");
    expect(access.setToolAccess.mock.calls).toEqual([
      [{ id: ui.assignment.id, allowAllTools: false, allowedTools: ["current-tool", "resume"] }],
    ]);
  } finally {
    await ui.unmount();
  }
});

it("keeps saved rules but drops unsaved tool edits after saving a new server URL, even if the server list fails to reload", async () => {
  const ui = await toolEditorFixtures(["saved-missing"]);
  const endpoint = "https://updated.example.test/mcp";
  const updated = { ...ui.savedServer, endpoint, revision: 2 };
  mocks.update.mockReset().mockResolvedValue(updated);
  const refresh = new Error("Fixture list refresh failed");
  access.toolNames.mockResolvedValueOnce(["previous-tool"]).mockResolvedValue(["current-tool"]);
  try {
    await ui.click("Tool access");
    await ui.click("Editor");
    await vi.waitFor(() => expect(ui.host.textContent).toContain("previous-tool"));
    await ui.toggle("previous-tool");
    await ui.toggle("saved-missing");
    expect(ui.button("Save tool access")?.disabled).toBe(false);
    await ui.closeToolAccess();

    const input = ui.host.querySelector<HTMLInputElement>("#mcp-endpoint")!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
        input,
        endpoint,
      );
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    mocks.list.mockRejectedValueOnce(refresh);
    await ui.click("Save");
    await vi.waitFor(() => expect(ui.host.textContent).toContain(refresh.message));
    expect(mocks.update).toHaveBeenCalledWith(
      expect.objectContaining({ config: expect.objectContaining({ endpoint }) }),
    );
    expect(ui.host.querySelector("#mcp-endpoint")).toBe(input);

    await ui.click("Tool access");
    await vi.waitFor(() => expect(ui.host.textContent).toContain("current-tool"));
    expect(ui.button("Save tool access")).toBeUndefined();
    expect(ui.host.textContent).not.toContain("previous-tool");
    expect(ui.host.textContent).toContain("saved-missing");
    expect(ui.host.textContent).toContain("Not currently listed");
    expect(access.setToolAccess).not.toHaveBeenCalled();

    await ui.toggle("current-tool");
    await ui.click("Save tool access");
    expect(access.setToolAccess.mock.calls).toEqual([
      [
        {
          id: ui.assignment.id,
          allowAllTools: false,
          allowedTools: ["saved-missing", "current-tool"],
        },
      ],
    ]);
  } finally {
    await ui.unmount();
  }
});

it("skips loading tools and hides rules while Space policy blocks the server, then restores saved rules", async () => {
  const ui = await toolEditorFixtures(["saved-missing"]);
  const block: SpacePolicyView = { ...NO_SPACE_POLICY, allowedTools: [], canEdit: true };
  const allow: SpacePolicyView = { ...block, allowedTools: ["mcp:Notes"] };
  api.spacePolicy.get.mockResolvedValue(block);
  try {
    await ui.click("Tool access");
    await ui.click("Editor");
    const expectBlocked = () => {
      expect(ui.host.textContent).toContain("MCP disabled by space policy");
      expect(ui.host.textContent).not.toContain("Allowed tools");
      expect(ui.host.textContent).not.toContain("saved-missing");
      expect(ui.host.textContent).not.toContain("read.Notes");
      expect(ui.button("Save tool access")).toBeUndefined();
    };
    await vi.waitFor(expectBlocked);
    expect(access.toolNames).not.toHaveBeenCalled();

    const changePolicy = async (policy: SpacePolicyView) => {
      api.spacePolicy.get.mockResolvedValue(policy);
      await act(async () => spaceChanged("capabilities", client));
    };
    await changePolicy(allow);
    await ui.toggle("saved-missing");
    expect(ui.button("Save tool access")?.disabled).toBe(false);

    const probes = access.toolNames.mock.calls.length;
    await changePolicy(block);
    await vi.waitFor(expectBlocked);
    expect(access.toolNames).toHaveBeenCalledTimes(probes);
    expect(access.setToolAccess).not.toHaveBeenCalled();

    await changePolicy(allow);
    await vi.waitFor(() => {
      expect(ui.host.textContent).toContain("saved-missing");
      expect(ui.host.textContent).toContain("Not currently listed");
    });
    expect(ui.button("Save tool access")).toBeUndefined();
  } finally {
    await ui.unmount();
  }
});

it("reloads tools as soon as Space policy allows the server and keeps rules editable after an older denial arrives", async () => {
  const ui = await toolEditorFixtures(["saved-missing"]);
  const oldDiscovery = deferred<string[]>();
  access.toolNames.mockReturnValueOnce(oldDiscovery.promise);
  const allow: SpacePolicyView = { ...NO_SPACE_POLICY, canEdit: true };
  api.spacePolicy.get.mockResolvedValue(allow);
  try {
    await ui.click("Tool access");
    await ui.click("Editor");
    await vi.waitFor(() => expect(access.toolNames).toHaveBeenCalledTimes(1));

    api.spacePolicy.get.mockResolvedValue({ ...allow, allowedTools: [] });
    await act(async () => spaceChanged("capabilities", client));
    await vi.waitFor(() => expect(ui.host.textContent).toContain("MCP disabled by space policy"));
    expect(access.toolNames).toHaveBeenCalledTimes(1);
    expect(ui.host.textContent).not.toContain("Allowed tools");

    api.spacePolicy.get.mockResolvedValue(allow);
    await act(async () => spaceChanged("capabilities", client));
    await vi.waitFor(() => {
      expect(access.toolNames).toHaveBeenCalledTimes(2);
      expect(ui.host.textContent).toContain("saved-missing");
    });

    await act(async () => {
      oldDiscovery.reject(
        Object.assign(new Error("fixture policy denial"), { code: MCP_DISABLED_BY_SPACE_POLICY }),
      );
      await flush();
    });
    expect(ui.host.textContent).not.toContain("MCP disabled by space policy");
    expect(ui.host.textContent).toContain("saved-missing");
    expect(ui.button("Save tool access")).toBeUndefined();
    await ui.toggle("read.Notes");
    expect(ui.button("Save tool access")?.disabled).toBe(false);
    expect(access.setToolAccess).not.toHaveBeenCalled();
  } finally {
    oldDiscovery.resolve([]);
    await ui.unmount();
  }
});

it.each(["discovery", "save"] as const)(
  "hides the tool list, saved rules, and Save button when %s reports a Space policy block",
  async (operation) => {
    const ui = await toolEditorFixtures(["saved-missing"]);
    const denial = Object.assign(new Error("fixture policy denial"), {
      code: MCP_DISABLED_BY_SPACE_POLICY,
    });
    try {
      await ui.click("Tool access");
      await ui.click("Editor");
      await ui.toggle("read.Notes");
      if (operation === "discovery") {
        access.toolNames.mockRejectedValueOnce(denial);
        await ui.closeToolAccess();
        await ui.click("Tool access");
      } else {
        const policy = deferred<SpacePolicyView>();
        api.spacePolicy.get.mockReturnValueOnce(policy.promise);
        access.setToolAccess.mockRejectedValueOnce(denial);
        await ui.click("Save tool access");
      }
      await vi.waitFor(() => {
        expect(ui.host.textContent).toContain("MCP disabled by space policy");
        expect(ui.host.textContent).not.toContain("fixture policy denial");
        expect(ui.host.textContent).not.toContain("saved-missing");
        expect(ui.host.textContent).not.toContain("read.Notes");
        expect(ui.button("Save tool access")).toBeUndefined();
      });
    } finally {
      await ui.unmount();
    }
  },
);
