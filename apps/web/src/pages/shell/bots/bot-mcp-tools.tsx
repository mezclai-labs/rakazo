import { Trans, useLingui } from "@lingui/react/macro";
import type { BotMcpToolServer } from "@rakazo/contracts";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
  Spinner,
  Switch,
} from "@rakazo/ui-web";
import { useQuery } from "@tanstack/react-query";
import { ChevronDown } from "lucide-react";
import { useState } from "react";
import { Notice } from "../../../components/Notice";
import { useSave, useSpaceQueries } from "../../../lib/query/query";
import { errorText } from "../../../lib/query/user-error";
import { SettingsCard, SwitchRow } from "./bot-settings-sections";

type ToolSwitches = Pick<BotMcpToolServer, "allowAllTools" | "allowedTools">;

/**
 * One section per MCP server the bot gets in the viewer's runs, under the built-in tools. The
 * switches are the viewer's own: they only change what the bot sees in conversations they start.
 */
export function BotMcpToolSections({
  ids,
  botId,
  needle,
  disabled = false,
}: {
  ids: string;
  botId: string;
  /** The tool search in lowercase. It filters the tools of an open section. */
  needle: string;
  /** For people who can only use the bot: the switches show but cannot change. */
  disabled?: boolean;
}) {
  const { t } = useLingui();
  const queries = useSpaceQueries();
  const servers = useQuery(queries.botMcpTools.servers.queryOptions({ input: { botId } }));
  if (servers.isError)
    return (
      <Notice tone="error">
        {errorText(servers.error, t`Could not load this bot's MCP servers.`)}
      </Notice>
    );
  if (!servers.data?.length) return null;
  return (
    <div data-testid="bot-settings-mcp-tools" className="space-y-2">
      {servers.data.map((server) => (
        <McpServerToolSection
          key={server.serverId}
          ids={ids}
          botId={botId}
          server={server}
          needle={needle}
          disabled={disabled}
        />
      ))}
      <p className="text-body-sm text-muted-foreground">
        <Trans>MCP tool switches apply only to your own conversations with this bot.</Trans>
      </p>
    </div>
  );
}

function McpServerToolSection({
  ids,
  botId,
  server,
  needle,
  disabled,
}: {
  ids: string;
  botId: string;
  server: BotMcpToolServer;
  needle: string;
  disabled: boolean;
}) {
  const { t } = useLingui();
  const queries = useSpaceQueries();
  const save = useSave({
    save: (input: ToolSwitches, rpc) =>
      rpc.botMcpTools.set({ botId, serverId: server.serverId, ...input }),
    stale: [queries.botMcpTools.servers.queryKey({ input: { botId } })],
    failed: t`Could not save the tool switches.`,
  });
  // While a save is running, show what it sends. One save at a time keeps clicks in order.
  const shown: ToolSwitches = save.pending && save.input ? save.input : server;
  const [open, setOpen] = useState(false);
  // With every tool on, there is nothing to choose, so the section stays shut.
  const expanded = open && !shown.allowAllTools;
  const tools = useQuery({
    ...queries.botMcpTools.tools.queryOptions({
      input: { botId, serverId: server.serverId },
    }),
    enabled: expanded,
    // A failure is the server's own, and asking again would launch it a second time.
    retry: false,
  });
  const offered = tools.data ?? [];

  const setAllTools = (on: boolean) => {
    // Off starts with no tools. The user then switches tools on one by one.
    save.run({ allowAllTools: on, allowedTools: [] });
    setOpen(!on);
  };
  const setTool = (name: string, enabled: boolean) => {
    const next = enabled
      ? [...new Set([...shown.allowedTools, name])]
      : shown.allowedTools.filter((tool) => tool !== name);
    // Every tool the server offers now is on (names it no longer offers don't count), so the
    // section goes back to every tool, including ones it adds later.
    if (offered.length && offered.every((tool) => next.includes(tool.name))) {
      setAllTools(true);
      return;
    }
    save.run({ allowAllTools: false, allowedTools: next });
  };

  const visible = needle
    ? offered.filter(
        (tool) =>
          tool.name.toLowerCase().includes(needle) ||
          tool.description.toLowerCase().includes(needle),
      )
    : offered;
  const toggleId = `${ids}-mcp-${server.serverId}`;
  return (
    <Collapsible open={expanded} onOpenChange={setOpen}>
      <div className="flex min-h-10 items-center justify-between gap-3">
        <CollapsibleTrigger
          disabled={shown.allowAllTools}
          className="flex min-w-0 items-center gap-1 rounded-sm text-body font-medium text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-default"
        >
          <span className="truncate">{server.name}</span>
          {shown.allowAllTools ? null : (
            <ChevronDown
              aria-hidden="true"
              className={`size-3.5 text-muted-foreground transition-transform ${expanded ? "rotate-180" : ""}`}
            />
          )}
        </CollapsibleTrigger>
        <Switch
          id={toggleId}
          aria-label={t`Every ${server.name} tool`}
          checked={shown.allowAllTools}
          disabled={disabled || save.pending}
          onCheckedChange={setAllTools}
        />
      </div>
      <CollapsibleContent>
        <SettingsCard>
          {tools.isError ? (
            <p className="py-3 text-body-sm text-muted-foreground">
              <Trans>Tool list unavailable</Trans>
            </p>
          ) : !tools.data ? (
            <div className="py-3">
              <Spinner aria-label={t`Loading tools…`} className="text-muted-foreground" />
            </div>
          ) : !offered.length ? (
            <p className="py-3 text-body-sm text-muted-foreground">
              <Trans>This server offers no tools.</Trans>
            </p>
          ) : !visible.length ? (
            <p className="py-3 text-body-sm text-muted-foreground">
              <Trans>No matches</Trans>
            </p>
          ) : (
            visible.map((tool) => (
              <SwitchRow
                key={tool.name}
                id={`${toggleId}-tool-${tool.name}`}
                label={tool.name}
                checked={shown.allowedTools.includes(tool.name)}
                disabled={disabled || save.pending}
                onChange={(enabled) => setTool(tool.name, enabled)}
              />
            ))
          )}
        </SettingsCard>
      </CollapsibleContent>
    </Collapsible>
  );
}
