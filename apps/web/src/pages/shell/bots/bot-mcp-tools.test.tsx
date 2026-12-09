// @vitest-environment jsdom

import type { BotMcpToolServer } from "@rakazo/contracts";
import { flush } from "@rakazo/core/test-async";
import type * as UiWeb from "@rakazo/ui-web";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ComponentProps } from "react";
import { act } from "react";
import type { Root } from "react-dom/client";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../../lib/query/rpc", () => {
  const rpc = {
    botMcpTools: { servers: vi.fn(), tools: vi.fn(), set: vi.fn() },
    // The shared Tool permissions reads, which the panel must never make.
    mcp: { servers: { tools: vi.fn() } },
    approvalRules: { list: vi.fn(), effective: vi.fn() },
  };
  return {
    rpc,
    rpcForSpace: () => rpc,
    createSpaceRpc: () => rpc,
    selectedSpaceId: () => null,
  };
});
vi.mock("@rakazo/ui-web", async (importOriginal) => {
  const original = await importOriginal<typeof UiWeb>();
  return {
    Collapsible: original.Collapsible,
    CollapsibleTrigger: original.CollapsibleTrigger,
    CollapsibleContent: original.CollapsibleContent,
    // SwitchRow lays out each tool with these.
    Field: original.Field,
    FieldLabel: original.FieldLabel,
    Spinner: (props: ComponentProps<"span">) => <span {...props} />,
    toast: { error: vi.fn() },
    Switch: ({
      checked,
      onCheckedChange,
      ...props
    }: Omit<ComponentProps<"button">, "onChange"> & {
      checked?: boolean;
      onCheckedChange?: (checked: boolean) => void;
    }) => (
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        onClick={() => onCheckedChange?.(!checked)}
        {...props}
      />
    ),
  };
});

import { rpc } from "../../../lib/query/rpc";
import { BotMcpToolSections } from "./bot-mcp-tools";

const MAIL: BotMcpToolServer = {
  serverId: "server-mail",
  name: "Mail",
  organization: false,
  allBots: true,
  allowAllTools: true,
  allowedTools: [],
};
const WIKI: BotMcpToolServer = {
  serverId: "server-wiki",
  name: "Wiki",
  organization: true,
  allBots: true,
  allowAllTools: true,
  allowedTools: [],
};
const MAIL_TOOLS = [
  { name: "send_email", description: "Send an email" },
  { name: "read_inbox", description: "Read the inbox" },
];

let container: HTMLDivElement;
let root: Root;
let queryClient: QueryClient;
/** What the API holds, so a save is read back as the panel would after it. */
let saved: BotMcpToolServer[];

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  saved = [MAIL, WIKI];
  vi.mocked(rpc.botMcpTools.servers)
    .mockReset()
    .mockImplementation(async () => saved);
  vi.mocked(rpc.botMcpTools.tools).mockReset().mockResolvedValue(MAIL_TOOLS);
  vi.mocked(rpc.botMcpTools.set)
    .mockReset()
    .mockImplementation(async (input) => {
      const { botId: _botId, ...switches } = input;
      saved = saved.map((server) =>
        server.serverId === input.serverId ? { ...server, ...switches } : server,
      );
      return saved.find((server) => server.serverId === input.serverId)!;
    });
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  queryClient.clear();
});

async function render({ disabled = false } = {}) {
  await act(async () => {
    root.render(
      <QueryClientProvider client={queryClient}>
        <BotMcpToolSections ids="bot" botId="bot-1" needle="" disabled={disabled} />
      </QueryClientProvider>,
    );
  });
  await act(flush);
}

const sectionToggle = (name: string) =>
  container.querySelector<HTMLButtonElement>(`[aria-label="Every ${name} tool"]`)!;
const toolSwitch = (serverId: string, tool: string) =>
  container.querySelector<HTMLButtonElement>(`#bot-mcp-${serverId}-tool-${tool}`);
const heading = (name: string) =>
  [...container.querySelectorAll<HTMLButtonElement>("button")].find(
    (button) => button.textContent === name,
  )!;
async function click(button: HTMLElement) {
  await act(async () => button.click());
  await act(flush);
}

describe("BotMcpToolSections", () => {
  it("shows one section per server the bot gets, each with every tool on and nothing to expand", async () => {
    await render();
    expect(sectionToggle("Mail").getAttribute("aria-checked")).toBe("true");
    expect(sectionToggle("Wiki").getAttribute("aria-checked")).toBe("true");
    expect(heading("Mail").disabled).toBe(true);
    await click(heading("Mail"));
    expect(toolSwitch(MAIL.serverId, "send_email")).toBeNull();
    expect(rpc.botMcpTools.tools).not.toHaveBeenCalled();
    expect(container.textContent).toContain("apply only to your own conversations with this bot");
  });

  it("switching a section off saves no tools for that server only, then opens it with every tool off", async () => {
    await render();
    await click(sectionToggle("Mail"));
    expect(rpc.botMcpTools.set).toHaveBeenCalledExactlyOnceWith({
      botId: "bot-1",
      serverId: MAIL.serverId,
      allowAllTools: false,
      allowedTools: [],
    });
    expect(sectionToggle("Mail").getAttribute("aria-checked")).toBe("false");
    expect(toolSwitch(MAIL.serverId, "send_email")?.getAttribute("aria-checked")).toBe("false");
    expect(toolSwitch(MAIL.serverId, "read_inbox")?.getAttribute("aria-checked")).toBe("false");
    expect(saved.find((server) => server.serverId === WIKI.serverId)).toEqual(WIKI);
  });

  it("switching one tool on saves it as the only tool the bot sees from that server", async () => {
    saved = [{ ...MAIL, allowAllTools: false }, WIKI];
    await render();
    await click(heading("Mail"));
    await click(toolSwitch(MAIL.serverId, "read_inbox")!);
    expect(rpc.botMcpTools.set).toHaveBeenLastCalledWith({
      botId: "bot-1",
      serverId: MAIL.serverId,
      allowAllTools: false,
      allowedTools: ["read_inbox"],
    });
    expect(toolSwitch(MAIL.serverId, "read_inbox")?.getAttribute("aria-checked")).toBe("true");
    expect(toolSwitch(MAIL.serverId, "send_email")?.getAttribute("aria-checked")).toBe("false");
  });

  it("switching on the last tool the server offers turns the section back on and closes it, ignoring a removed tool's saved name", async () => {
    // "old_tool" was saved before the server renamed it. It no longer counts.
    saved = [{ ...MAIL, allowAllTools: false, allowedTools: ["read_inbox", "old_tool"] }, WIKI];
    await render();
    await click(heading("Mail"));
    await click(toolSwitch(MAIL.serverId, "send_email")!);
    expect(rpc.botMcpTools.set).toHaveBeenLastCalledWith({
      botId: "bot-1",
      serverId: MAIL.serverId,
      allowAllTools: true,
      allowedTools: [],
    });
    expect(sectionToggle("Mail").getAttribute("aria-checked")).toBe("true");
    expect(toolSwitch(MAIL.serverId, "send_email")).toBeNull();
  });

  it("says the tool list is unavailable when the server can't list its tools, and its section switch still saves", async () => {
    saved = [{ ...MAIL, allowAllTools: false }, WIKI];
    vi.mocked(rpc.botMcpTools.tools).mockRejectedValue(new Error("Server is down"));
    await render();
    await click(heading("Mail"));
    expect(container.textContent).toContain("Tool list unavailable");
    await click(sectionToggle("Mail"));
    expect(rpc.botMcpTools.set).toHaveBeenLastCalledWith({
      botId: "bot-1",
      serverId: MAIL.serverId,
      allowAllTools: true,
      allowedTools: [],
    });
  });

  it("never reads the shared Tool permissions, so a tool blocked there still has a normal switch", async () => {
    saved = [{ ...MAIL, allowAllTools: false }, WIKI];
    await render();
    await click(heading("Mail"));
    expect(toolSwitch(MAIL.serverId, "send_email")?.disabled).toBe(false);
    expect(rpc.mcp.servers.tools).not.toHaveBeenCalled();
    expect(rpc.approvalRules.list).not.toHaveBeenCalled();
    expect(rpc.approvalRules.effective).not.toHaveBeenCalled();
  });

  it("locks every switch for someone who can only use the bot, and still shows their tools", async () => {
    saved = [{ ...MAIL, allowAllTools: false, allowedTools: ["read_inbox"] }, WIKI];
    await render({ disabled: true });
    expect(sectionToggle("Mail").disabled).toBe(true);
    expect(sectionToggle("Wiki").disabled).toBe(true);
    await click(heading("Mail"));
    expect(toolSwitch(MAIL.serverId, "read_inbox")?.getAttribute("aria-checked")).toBe("true");
    expect(toolSwitch(MAIL.serverId, "read_inbox")?.disabled).toBe(true);
    expect(toolSwitch(MAIL.serverId, "send_email")?.disabled).toBe(true);
    await click(toolSwitch(MAIL.serverId, "send_email")!);
    expect(rpc.botMcpTools.set).not.toHaveBeenCalled();
  });

  it("shows nothing for a bot that gets no MCP server", async () => {
    saved = [];
    await render();
    expect(container.querySelector('[data-testid="bot-settings-mcp-tools"]')).toBeNull();
  });
});
