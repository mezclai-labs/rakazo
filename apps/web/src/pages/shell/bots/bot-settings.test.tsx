// @vitest-environment jsdom

import type { Bot } from "@rakazo/contracts";
import { BUILTIN_TOOL_NAMES } from "@rakazo/contracts";
import type { Deferred } from "@rakazo/core/test-async";
import { deferred, flush } from "@rakazo/core/test-async";
import type * as UiWeb from "@rakazo/ui-web";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ComponentProps, ReactNode } from "react";
import { act } from "react";
import type { Root } from "react-dom/client";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setLabs } from "../../../lib/bootstrap";
import { subscribeComposerOffer } from "../../../lib/composer/composer-draft";

vi.mock("../../../lib/query/rpc", () => {
  const rpc = {
    // No earlier versions of the computer's files to restore.
    computer: { homeVersions: vi.fn(async () => []) },
    botAvatars: { generation: vi.fn(async () => ({ available: false })) },
    voice: { voices: vi.fn(async () => []) },
    models: {
      credentials: vi.fn(async () => []),
      list: vi.fn(async () => []),
    },
    me: vi.fn(async () => ({})),
    spacePolicy: {
      get: vi.fn(async () => ({
        model: null,
        membersCreateBots: true,
        allowedTools: null,
        canEdit: true,
      })),
    },
    // This server receives no email, so the panel offers no address.
    bots: {
      browserEgress: vi.fn(async () => ({ available: false, setting: null })),
      emailAddress: vi.fn(async () => null),
      get: vi.fn(async () => bot),
    },
    // The bot gets no MCP server, so only built-in tools have switches.
    botMcpTools: { servers: vi.fn(async () => []) },
  };
  return {
    rpc,
    rpcForSpace: () => rpc,
    createSpaceRpc: () => rpc,
    selectedSpaceId: () => null,
  };
});
vi.mock("@rakazo/ui-web", async (importOriginal) => ({
  ...pick(await importOriginal<typeof UiWeb>(), [
    "OptionSelect",
    "ListSearchInput",
    "Collapsible",
    "CollapsibleTrigger",
    "CollapsibleContent",
  ]),
  SectionHeading: ({ variant, ...props }: ComponentProps<"h3"> & { variant?: string }) => (
    <h3 data-variant={variant} {...props} />
  ),
  Button: ({
    variant: _variant,
    size: _size,
    ...props
  }: ComponentProps<"button"> & { variant?: string; size?: string }) => <button {...props} />,
  Input: (props: ComponentProps<"input">) => <input {...props} />,
  Textarea: (props: ComponentProps<"textarea">) => <textarea {...props} />,
  Switch: ({
    checked,
    onCheckedChange,
    ...props
  }: ComponentProps<"button"> & {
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
  DropdownMenu: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  DropdownMenuTrigger: ({ children }: { children: ReactNode }) => (
    <button type="button">{children}</button>
  ),
  DropdownMenuContent: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  DropdownMenuItem: ({
    variant: _variant,
    ...props
  }: ComponentProps<"button"> & { variant?: string }) => <button type="button" {...props} />,
  Popover: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  PopoverTrigger: (props: ComponentProps<"button">) => <button type="button" {...props} />,
  PopoverContent: () => null,
  Field: ({ children, ...props }: ComponentProps<"div"> & { orientation?: string }) => (
    <div {...props}>{children}</div>
  ),
  FieldLabel: ({ children, htmlFor, ...props }: ComponentProps<"label">) => (
    <label htmlFor={htmlFor} {...props}>
      {children}
    </label>
  ),
}));

function pick<T extends object, K extends keyof T>(source: T, keys: readonly K[]) {
  return Object.fromEntries(keys.map((key) => [key, source[key]])) as Pick<T, K>;
}
vi.mock("./memory-suggestions-section", () => ({ MemorySuggestionsSection: () => null }));
vi.mock("../../space/ScratchpadSection", () => ({ ScratchpadSection: () => null }));
vi.mock("../../space/KnowledgeSection", () => ({ KnowledgeSection: () => null }));
vi.mock("./avatar-studio-popover", () => ({
  AvatarStudioPopover: ({ onGenerate }: { onGenerate?: () => void }) =>
    onGenerate ? (
      <button type="button" onClick={onGenerate}>
        Generate
      </button>
    ) : null,
}));
vi.mock("../../../components/pages/PagesList", () => ({ PagesList: () => null }));

import { BotSettings } from "./bot-panel";

const bot = {
  id: "bot-1",
  spaceId: "space-1",
  name: "Ada",
  title: "Helper",
  description: "Helps",
  instructions: "Helps",
  color: "ink",
  notifyOnFinish: true,
  pinned: false,
  sectionId: null,
  archivedAt: null,
  unread: false,
  parentBotId: null,
  memoryScope: null,
  threadId: "thread-1",
  preview: "",
  status: "idle",
  computerMode: "dedicated",
  fleetManagement: true,
  updatedAt: "2026-09-01T00:00:00.000Z",
  createdAt: "2026-09-01T00:00:00.000Z",
  voiceId: null,
  autoSpeak: false,
  modelProvider: null,
  modelId: null,
  thinkingLevel: null,
  teamChatAmbientEnabled: false,
  teamChatRules: "",
  disabledBuiltinTools: ["remember"],
  webhookConfigured: false,
  spawnKey: null,
} as Bot;

let container: HTMLDivElement;
let root: Root;
let queryClient: QueryClient;

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
});

afterEach(() => {
  act(() => {
    root.unmount();
  });
  queryClient.clear();
  container.remove();
});

type SavePatch = {
  disabledBuiltinTools?: string[];
  name?: string;
  title?: string;
  fleetManagement?: boolean;
};

function setField(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
  setter?.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

function toolSwitch(name: string) {
  const toggle = container.querySelector<HTMLButtonElement>(`[role="switch"][id$="-tool-${name}"]`);
  if (!toggle) throw new Error(`Missing switch for ${name}`);
  return toggle;
}

function toolIsOn(name: string) {
  return toolSwitch(name).getAttribute("aria-checked") === "true";
}

async function flipTool(name: string) {
  await act(async () => toolSwitch(name).click());
  await act(flush);
}

function searchTools(value: string) {
  const input = container.querySelector<HTMLInputElement>('input[aria-label="Search tools"]');
  if (!input) throw new Error("Missing tool search");
  act(() => setField(input, value));
}

async function renderSettings(onSave: (patch: SavePatch) => Promise<void>, currentBot = bot) {
  await act(async () => {
    root.render(
      <QueryClientProvider client={queryClient}>
        <BotSettings
          focusModel={1}
          bot={currentBot}
          onSave={onSave}
          onExport={async () => undefined}
          onClear={() => undefined}
        />
      </QueryClientProvider>,
    );
  });
  await act(flush);
}

describe("BotSettings rarely changed settings", () => {
  const rows = [
    "-auto-speak",
    "-daily-check-ins",
    "-cross-space",
    "-fleet-management",
    "-brief-updates",
  ];

  it("hides them while the bot keeps the defaults", async () => {
    await renderSettings(
      vi.fn(async () => undefined),
      { ...bot, disabledBuiltinTools: [] },
    );
    for (const row of rows) expect(container.querySelector(`[id$="${row}"]`)).toBeNull();
  });

  it("shows each one the bot has changed, and keeps it after it is put back", async () => {
    const onSave = vi.fn<(patch: SavePatch) => Promise<void>>(async () => undefined);
    await renderSettings(onSave, {
      ...bot,
      autoSpeak: true,
      dailyCheckIns: false,
      crossSpaceCommunication: false,
      fleetManagement: false,
    });
    const speechToggle = container.querySelector<HTMLButtonElement>('[id$="-auto-speak"]');
    const speechRow = container.querySelector<HTMLLabelElement>(
      `label[for="${speechToggle?.id ?? ""}"]`,
    );
    expect(speechRow?.htmlFor).toBe(speechToggle?.id);
    expect(speechRow?.textContent).toBe("Read replies aloud");
    expect(container.querySelector('label[for$="-daily-check-ins"]')?.textContent?.trim()).toBe(
      "Daily check-ins on unfinished work",
    );
    for (const [row, patch] of [
      ["-fleet-management", { fleetManagement: true }],
      ["-cross-space", { crossSpaceCommunication: true }],
      ["-daily-check-ins", { dailyCheckIns: true }],
    ] as const) {
      const toggle = container.querySelector<HTMLButtonElement>(`[id$="${row}"]`)!;
      expect(toggle.getAttribute("aria-checked")).toBe("false");
      await act(async () => toggle.click());
      await flush();
      expect(onSave).toHaveBeenLastCalledWith(patch);
      expect(container.querySelector(`[id$="${row}"]`)?.getAttribute("aria-checked")).toBe("true");
    }
  });

  it("offers short texts as soon as the account turns that lab on", async () => {
    const onSave = vi.fn<(patch: SavePatch) => Promise<void>>(async () => undefined);
    await renderSettings(onSave);
    expect(container.querySelector('[id$="-brief-updates"]')).toBeNull();
    await act(async () => setLabs(["brief_updates"]));
    const toggle = container.querySelector<HTMLButtonElement>('[id$="-brief-updates"]')!;
    expect(toggle.getAttribute("aria-checked")).toBe("false");
    await act(async () => toggle.click());
    await flush();
    expect(onSave).toHaveBeenLastCalledWith({ replyMode: "messages" });
    setLabs([]);
  });
});

describe("BotSettings built-in tool switches", () => {
  it("shows every built-in tool switched on, each labelled with its readable name, for a bot that never turned one off", async () => {
    await renderSettings(
      vi.fn(async () => undefined),
      { ...bot, disabledBuiltinTools: [] },
    );
    const switches = container.querySelectorAll(
      '[data-testid="bot-settings-tools"] [role="switch"]',
    );
    expect(switches).toHaveLength(BUILTIN_TOOL_NAMES.length);
    for (const name of BUILTIN_TOOL_NAMES) {
      expect(toolIsOn(name)).toBe(true);
      const label = container.querySelector(`label[for="${toolSwitch(name).id}"]`)?.textContent;
      const readable = name.replaceAll("_", " ");
      expect(label, name).toBe(readable.charAt(0).toUpperCase() + readable.slice(1));
    }
    expect(
      container.querySelector(`label[for="${toolSwitch("web_search").id}"]`)?.textContent,
    ).toBe("Web search");
  });

  it("leaves the tool list out of a save for another setting", async () => {
    const onSave = vi.fn<(patch: SavePatch) => Promise<void>>(async () => undefined);
    await renderSettings(onSave);

    await act(async () =>
      container.querySelector<HTMLButtonElement>('[role="switch"][id$="-notify-finish"]')!.click(),
    );
    await act(flush);

    expect(onSave).toHaveBeenCalledTimes(1);
    expect(onSave.mock.calls[0]?.[0]).not.toHaveProperty("disabledBuiltinTools");
  });

  it("saves the list without a tool when its switch is turned back on", async () => {
    const onSave = vi.fn<(patch: SavePatch) => Promise<void>>(async () => undefined);
    await renderSettings(onSave);
    expect(toolIsOn("remember")).toBe(false);

    await flipTool("remember");

    expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ disabledBuiltinTools: [] }));
    expect(toolIsOn("remember")).toBe(true);
  });

  it("adds a tool to the saved list when its switch is turned off", async () => {
    const onSave = vi.fn<(patch: SavePatch) => Promise<void>>(async () => undefined);
    await renderSettings(onSave);

    await flipTool("web_search");

    expect(onSave.mock.calls[0]?.[0].disabledBuiltinTools).toEqual(["remember", "web_search"]);
    expect(toolIsOn("web_search")).toBe(false);
  });

  it("turns Service call on by also clearing the retired service_search entry", async () => {
    const onSave = vi.fn<(patch: SavePatch) => Promise<void>>(async () => undefined);
    await renderSettings(onSave, { ...bot, disabledBuiltinTools: ["service_search"] });
    expect(toolIsOn("service_call")).toBe(false);

    await flipTool("service_call");

    expect(onSave.mock.calls[0]?.[0].disabledBuiltinTools).toEqual([]);
    expect(toolIsOn("service_call")).toBe(true);
  });

  it("shows a change made elsewhere and builds the next switch change on it", async () => {
    const onSave = vi.fn<(patch: SavePatch) => Promise<void>>(async () => undefined);
    await renderSettings(onSave);
    await renderSettings(onSave, { ...bot, disabledBuiltinTools: ["web_fetch"] });
    expect(toolIsOn("remember")).toBe(true);
    expect(toolIsOn("web_fetch")).toBe(false);

    await flipTool("web_search");
    expect(onSave.mock.calls[0]?.[0].disabledBuiltinTools).toEqual(["web_fetch", "web_search"]);
    await flipTool("web_fetch");
    expect(onSave.mock.calls[1]?.[0].disabledBuiltinTools).toEqual(["web_search"]);
  });

  it.each([false, true])(
    "keeps a change made elsewhere during an in-flight switch save (save rejected: %s)",
    async (reject) => {
      let release: Deferred | undefined;
      const onSave = vi
        .fn<(patch: SavePatch) => Promise<void>>()
        .mockImplementationOnce(async () => {
          release = deferred();
          await release.promise;
          if (reject) throw new Error("Network failed");
        })
        .mockResolvedValue(undefined);
      await renderSettings(onSave);
      await flipTool("web_search");
      await renderSettings(onSave, { ...bot, disabledBuiltinTools: ["web_fetch"] });
      await act(async () => {
        release?.resolve();
      });
      await act(flush);
      expect(toolIsOn("remember")).toBe(true);
      expect(toolIsOn("web_fetch")).toBe(false);
      if (reject) {
        expect(toolIsOn("web_search")).toBe(true);
        await flipTool("web_search");
      }
      expect(onSave.mock.calls[1]?.[0].disabledBuiltinTools).toEqual(["web_fetch", "web_search"]);
      expect(toolIsOn("web_search")).toBe(false);
    },
  );

  it("applies queued switch changes on top of a change made elsewhere during a save", async () => {
    let release: Deferred | undefined;
    const onSave = vi
      .fn<(patch: SavePatch) => Promise<void>>()
      .mockImplementationOnce(async () => {
        release = deferred();
        await release.promise;
      })
      .mockResolvedValue(undefined);
    await renderSettings(onSave);
    await flipTool("remember");
    await flipTool("web_search");
    await renderSettings(onSave, { ...bot, disabledBuiltinTools: ["remember", "web_fetch"] });
    await act(async () => {
      release?.resolve();
    });
    await act(flush);
    expect(onSave.mock.calls.map(([patch]) => patch.disabledBuiltinTools)).toEqual([
      [],
      ["web_fetch"],
      ["web_fetch", "web_search"],
    ]);
    expect(toolIsOn("remember")).toBe(true);
    expect(toolIsOn("web_fetch")).toBe(false);
    expect(toolIsOn("web_search")).toBe(false);
  });

  it("shows a refreshed server list even when it matches the list the panel opened with", async () => {
    const onSave = vi.fn<(patch: SavePatch) => Promise<void>>(async () => undefined);
    await renderSettings(onSave);
    await flipTool("remember");
    expect(toolIsOn("remember")).toBe(true);
    await renderSettings(onSave, { ...bot, disabledBuiltinTools: ["remember"] });
    expect(toolIsOn("remember")).toBe(false);
    await flipTool("web_search");
    expect(onSave.mock.calls[1]?.[0].disabledBuiltinTools).toEqual(["remember", "web_search"]);
  });

  it("puts a switch back on when turning the tool off fails, so it can be turned off again", async () => {
    let fail = true;
    const onSave = vi.fn<(patch: SavePatch) => Promise<void>>(async () => {
      if (fail) throw new Error("Network failed");
    });
    await renderSettings(onSave);

    await flipTool("web_search");

    expect(container.textContent).toContain("Network failed");
    expect(toolIsOn("remember")).toBe(false);
    expect(toolIsOn("web_search")).toBe(true);

    fail = false;
    await flipTool("web_search");

    expect(onSave).toHaveBeenCalledTimes(2);
    expect(onSave.mock.calls[1]?.[0]).toEqual(
      expect.objectContaining({ disabledBuiltinTools: ["remember", "web_search"] }),
    );
    expect(toolIsOn("web_search")).toBe(false);
    expect(container.textContent).not.toContain("Network failed");
  });

  it("puts a switch back off when turning the tool on fails", async () => {
    const onSave = vi.fn<(patch: SavePatch) => Promise<void>>(async () => {
      throw new Error("Network failed");
    });
    await renderSettings(onSave);

    await flipTool("remember");

    expect(container.textContent).toContain("Network failed");
    expect(toolIsOn("remember")).toBe(false);
    expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ disabledBuiltinTools: [] }));
  });

  it("keeps a later switch change when an earlier save fails", async () => {
    let releaseFirst: Deferred | undefined;
    const onSave = vi.fn<(patch: SavePatch) => Promise<void>>(async (patch) => {
      const tools = patch.disabledBuiltinTools ?? [];
      if (tools.includes("web_search") && !tools.includes("web_fetch")) {
        releaseFirst = deferred();
        await releaseFirst.promise;
        throw new Error("Network failed");
      }
    });
    await renderSettings(onSave);

    await flipTool("web_search");
    expect(releaseFirst).toBeDefined();
    await flipTool("web_fetch");

    expect(toolIsOn("web_search")).toBe(false);
    expect(toolIsOn("web_fetch")).toBe(false);

    await act(async () => {
      releaseFirst?.resolve();
    });
    await act(flush);
    await act(flush);

    expect(onSave).toHaveBeenCalledTimes(2);
    expect(onSave.mock.calls[1]?.[0]).toEqual(
      expect.objectContaining({
        disabledBuiltinTools: ["remember", "web_search", "web_fetch"],
      }),
    );
    expect(toolIsOn("web_search")).toBe(false);
    expect(toolIsOn("web_fetch")).toBe(false);
    expect(container.textContent).not.toContain("Network failed");
  });

  it("returns every switch to the last saved list when the queued saves all fail", async () => {
    let releaseFirst: Deferred | undefined;
    const onSave = vi.fn<(patch: SavePatch) => Promise<void>>(async (patch) => {
      const tools = patch.disabledBuiltinTools ?? [];
      if (tools.includes("web_search") && !tools.includes("web_fetch")) {
        releaseFirst = deferred();
        await releaseFirst.promise;
      }
      throw new Error("Network failed");
    });
    await renderSettings(onSave);

    await flipTool("web_search");
    await flipTool("web_fetch");
    await act(async () => {
      releaseFirst?.resolve();
    });
    await act(flush);
    await act(flush);

    expect(container.textContent).toContain("Network failed");
    expect(toolIsOn("remember")).toBe(false);
    expect(toolIsOn("web_search")).toBe(true);
    expect(toolIsOn("web_fetch")).toBe(true);
  });

  it("narrows the switches to tools whose label or name matches the search, and says when none do", async () => {
    await renderSettings(vi.fn(async () => undefined));
    const shownTools = () =>
      [...container.querySelectorAll('[data-testid="bot-settings-tools"] [role="switch"]')].map(
        (toggle) => toggle.id.split("-tool-")[1],
      );

    searchTools("Web s");
    expect(shownTools()).toEqual(["web_search"]);
    searchTools("web_fe");
    expect(shownTools()).toEqual(["web_fetch"]);
    searchTools("no tool has this name");
    expect(shownTools()).toEqual([]);
    expect(container.querySelector('[data-testid="bot-settings-tools"]')?.textContent).toContain(
      "No matches",
    );
    searchTools("");
    expect(shownTools()).toHaveLength(BUILTIN_TOOL_NAMES.length);
  });

  it("finds list_files when LIST is typed in a Turkish-locale browser", async () => {
    const lowerInLocale = String.prototype.toLocaleLowerCase;
    // Act as a Turkish browser: locale-default lowercasing turns "I" into dotless "ı".
    const turkish = vi.spyOn(String.prototype, "toLocaleLowerCase").mockImplementation(function (
      this: string,
      locales?: Intl.LocalesArgument,
    ) {
      return lowerInLocale.call(this, locales ?? "tr-TR");
    });
    try {
      expect("LIST".toLocaleLowerCase()).toBe("lıst");
      await renderSettings(vi.fn(async () => undefined));

      searchTools("LIST");

      const shown = [
        ...container.querySelectorAll('[data-testid="bot-settings-tools"] [role="switch"]'),
      ].map((toggle) => toggle.id.split("-tool-")[1]);
      expect(shown).toContain("list_files");
    } finally {
      turkish.mockRestore();
    }
  });

  it("folds the built-in tools under their heading and opens them again when searching", async () => {
    await renderSettings(vi.fn(async () => undefined));
    const heading = [
      ...container.querySelectorAll<HTMLButtonElement>('[data-testid="bot-settings-tools"] button'),
    ].find((button) => button.textContent === "Built-in tools");
    if (!heading) throw new Error("Missing Built-in tools heading");
    expect(heading.getAttribute("aria-expanded")).toBe("true");

    await act(async () => heading.click());
    expect(heading.getAttribute("aria-expanded")).toBe("false");

    searchTools("web");
    expect(heading.getAttribute("aria-expanded")).toBe("true");
  });
});

it("omits projected identity values on unrelated saves but commits explicit inline edits", async () => {
  const onSave = vi.fn<(patch: SavePatch) => Promise<void>>(async () => undefined);
  await renderSettings(onSave, { ...bot, name: "Бот" });
  await act(async () =>
    container.querySelector<HTMLButtonElement>('[id$="-notify-finish"]')!.click(),
  );
  expect(onSave.mock.calls[0]?.[0]).not.toHaveProperty("name");
  await act(async () =>
    container.querySelector<HTMLButtonElement>('[aria-label="Edit name"]')!.click(),
  );
  const input = container.querySelector<HTMLInputElement>('[aria-label="Name"]')!;
  await act(async () => setField(input, "SupportBot2026"));
  await act(async () =>
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })),
  );
  expect(onSave.mock.calls[1]?.[0]).toMatchObject({ name: "SupportBot2026" });
});

it("puts the picture request in the chat's composer and closes the panel", async () => {
  const { rpc } = (await import("../../../lib/query/rpc")) as unknown as {
    rpc: { botAvatars: Record<string, ReturnType<typeof vi.fn>> };
  };
  rpc.botAvatars.generation!.mockResolvedValueOnce({ available: true });
  const offered = vi.fn();
  const unsubscribe = subscribeComposerOffer(`bot:${bot.id}`, offered);
  const onClose = vi.fn();
  await act(async () => {
    root.render(
      <QueryClientProvider client={queryClient}>
        <BotSettings
          focusModel={1}
          bot={bot}
          onSave={vi.fn(async () => undefined)}
          onExport={async () => undefined}
          onClear={() => undefined}
          onClose={onClose}
        />
      </QueryClientProvider>,
    );
  });
  await act(flush);
  const generate = [...document.querySelectorAll("button")].find(
    (button) => button.textContent?.trim() === "Generate",
  );
  await act(async () => generate!.click());
  await act(flush);
  unsubscribe();
  expect(offered).toHaveBeenCalledWith(expect.stringContaining("profile picture"));
  expect(onClose).toHaveBeenCalled();
});

it("offers Share as template only to the member who made the bot", async () => {
  const { rpc } = (await import("../../../lib/query/rpc")) as unknown as {
    rpc: { me: ReturnType<typeof vi.fn> };
  };
  rpc.me.mockResolvedValue({ userId: "user-1", templateSharingEnabled: true });
  const offered = () =>
    [...document.querySelectorAll("button, [role='menuitem']")].some(
      (item) => item.textContent?.trim() === "Share as template",
    );

  await renderSettings(
    vi.fn(async () => undefined),
    { ...bot, ownerId: "user-2" },
  );
  expect(offered()).toBe(false);
  await act(async () => root.unmount());
  root = createRoot(container);
  await renderSettings(
    vi.fn(async () => undefined),
    { ...bot, ownerId: "user-1" },
  );
  expect(offered()).toBe(true);
  rpc.me.mockResolvedValue({});
});
