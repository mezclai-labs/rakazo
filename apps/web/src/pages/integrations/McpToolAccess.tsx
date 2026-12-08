import { Trans, useLingui } from "@lingui/react/macro";
import type { Bot, BotMcpServer, McpServer } from "@rakazo/contracts";
import {
  MCP_DISABLED_BY_SPACE_POLICY,
  mcpServerToolKeys,
  spaceToolAllowed,
} from "@rakazo/contracts";
import { writeSaved } from "@rakazo/core/query";
import {
  Button,
  Checkbox,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  Field,
  FieldLabel,
  OptionSelect,
  Spinner,
  toast,
} from "@rakazo/ui-web";
import { skipToken, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useId, useRef, useState } from "react";
import { ErrorNotice } from "../../components/ErrorNotice";
import { useSave, useSpaceQueries } from "../../lib/query/query";
import { errorCode, errorDetails } from "../../lib/query/user-error";

type ToolPolicy = Pick<BotMcpServer, "allowAllTools" | "allowedTools">;

export function McpToolAccess({
  bots,
  assignments,
  allBots,
  disabled,
  server,
}: {
  bots: Bot[];
  assignments: BotMcpServer[];
  allBots: boolean;
  disabled: boolean;
  server: McpServer;
}) {
  const { t } = useLingui();
  const { revision: serverRevision } = server;
  const [open, setOpen] = useState(false);
  const [botId, setBotId] = useState<string | null>(null);
  const [draft, setDraft] = useState<(ToolPolicy & { id: string; serverRevision: number }) | null>(
    null,
  );
  const fieldId = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const queries = useSpaceQueries();
  const queryClient = useQueryClient();
  const eligible = allBots
    ? bots
    : bots.filter((bot) => assignments.some((row) => row.botId === bot.id));
  const bot = eligible.find((entry) => entry.id === botId);
  const assignment = assignments.find((row) => row.botId === bot?.id);
  const activeDraft =
    draft && draft.id === assignment?.id && draft.serverRevision === serverRevision ? draft : null;
  const policy = activeDraft ?? assignment;
  const policyRead = queries.spacePolicy.get.queryOptions();
  const spacePolicy = useQuery({
    ...policyRead,
    enabled: open,
    staleTime: 0,
  });
  const policyDisallows =
    spacePolicy.data !== undefined &&
    !spaceToolAllowed(spacePolicy.data.allowedTools, mcpServerToolKeys(server));
  const policyReady = spacePolicy.isSuccess && spacePolicy.fetchStatus === "idle";
  const read = queries.mcp.assignments.toolNames.queryOptions({
    input: open && assignment ? { id: assignment.id } : skipToken,
  });
  // A newer policy read supersedes older probes, even if their server response arrives last.
  const policyReads = queryClient.getQueryState(policyRead.queryKey)?.dataUpdateCount;
  const tools = useQuery({
    ...read,
    queryKey: [...read.queryKey, serverRevision, spacePolicy.dataUpdatedAt, policyReads],
    enabled: open && !!assignment && policyReady && !policyDisallows,
    staleTime: 0,
    retry: false,
  });
  const [deniedSavePolicyAt, setDeniedSavePolicyAt] = useState<number | null>(null);
  const save = useSave({
    save: async (input: ToolPolicy & { id: string }, rpc) => {
      const saved = await rpc.mcp.assignments.setToolAccess(input);
      await writeSaved(queryClient, queries.mcp.assignments.all.queryOptions().queryKey, (rows) =>
        rows?.map((row) => (row.id === saved.id ? saved : row)),
      );
    },
    onFailed: (error) => {
      if (errorCode(error) !== MCP_DISABLED_BY_SPACE_POLICY) return;
      setDeniedSavePolicyAt(spacePolicy.dataUpdatedAt);
      void queryClient.invalidateQueries({ queryKey: queries.spacePolicy.get.queryKey() });
    },
    onSaved: () => {
      setDraft(null);
      toast.success(t`Tool access saved`);
    },
  });
  const policyBlocked =
    policyDisallows ||
    (assignment !== undefined && errorCode(tools.error) === MCP_DISABLED_BY_SPACE_POLICY) ||
    (deniedSavePolicyAt !== null && spacePolicy.dataUpdatedAt <= deniedSavePolicyAt);
  useEffect(() => {
    if (policyBlocked) setDraft(null);
  }, [policyBlocked]);
  const catalogReady =
    policyReady && !policyBlocked && tools.isSuccess && tools.fetchStatus === "idle";
  if (eligible.length === 0) return null;

  const names = [...new Set(tools.data)].sort();
  const missing = policy?.allowAllTools
    ? []
    : (policy?.allowedTools ?? []).filter((name) => !names.includes(name));
  const controlsDisabled = disabled || save.pending;

  function edit(allowAllTools: boolean, allowedTools: string[]) {
    if (!assignment || !catalogReady) return;
    save.reset();
    setDraft({ id: assignment.id, serverRevision, allowAllTools, allowedTools });
  }

  return (
    <>
      <Button
        ref={trigger}
        type="button"
        variant="ghost"
        size="sm"
        disabled={disabled}
        onClick={() => setOpen(true)}
      >
        <Trans>Tool access</Trans>
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent
          finalFocus={trigger}
          nestedBackdrop
          className="max-h-[calc(100%-2rem)] overflow-y-auto"
        >
          <DialogHeader className="pe-8">
            <DialogTitle>
              <Trans>Tool access</Trans>
            </DialogTitle>
            <DialogDescription className="truncate">{server.name}</DialogDescription>
          </DialogHeader>
          <Field>
            <FieldLabel htmlFor={`${fieldId}-bot`}>
              <Trans>Bot</Trans>
            </FieldLabel>
            <OptionSelect
              id={`${fieldId}-bot`}
              value={bot?.id ?? null}
              options={eligible.map((entry) => ({ value: entry.id, label: entry.name }))}
              placeholder={t`Choose a bot`}
              disabled={controlsDisabled || activeDraft !== null}
              onValueChange={(id) => {
                setDraft(null);
                save.reset();
                setBotId(id);
              }}
            />
          </Field>
          {bot && policyBlocked ? (
            <p role="status" className="text-label text-muted-foreground">
              <Trans>MCP disabled by space policy</Trans>
            </p>
          ) : null}
          {bot && !policyBlocked && spacePolicy.error ? (
            <ErrorNotice error={errorDetails(spacePolicy.error, t`Could not check space policy`)}>
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={spacePolicy.isFetching}
                onClick={() => void spacePolicy.refetch()}
              >
                <Trans>Retry</Trans>
              </Button>
            </ErrorNotice>
          ) : null}
          {bot && !assignment && policyReady && !policyBlocked ? (
            <p className="text-label text-muted-foreground">
              <Trans>All tools, including future tools (default, read-only here).</Trans>
            </p>
          ) : null}
          {assignment && !policyBlocked && (spacePolicy.isFetching || tools.isFetching) ? (
            <p role="status" className="flex items-center gap-2 text-label text-muted-foreground">
              <Spinner /> <Trans>Loading tools…</Trans>
            </p>
          ) : null}
          {assignment && policyReady && !policyBlocked && tools.error ? (
            <ErrorNotice error={errorDetails(tools.error, t`Could not load tools`)}>
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={tools.isFetching}
                onClick={() => void tools.refetch()}
              >
                <Trans>Retry</Trans>
              </Button>
            </ErrorNotice>
          ) : null}
          {assignment && policy && policyReady && !policyBlocked && tools.data ? (
            <>
              <Field>
                <FieldLabel htmlFor={`${fieldId}-mode`}>
                  <Trans>Allowed tools</Trans>
                </FieldLabel>
                <OptionSelect
                  id={`${fieldId}-mode`}
                  value={policy.allowAllTools ? "all" : "selected"}
                  options={[
                    { value: "all", label: t`All tools, including future tools` },
                    { value: "selected", label: t`Selected tools only` },
                  ]}
                  disabled={controlsDisabled || !catalogReady}
                  onValueChange={(mode) =>
                    edit(
                      mode === "all",
                      policy.allowAllTools && !activeDraft ? names : policy.allowedTools,
                    )
                  }
                />
              </Field>
              {!policy.allowAllTools ? (
                <div className="space-y-2">
                  {names.length === 0 ? (
                    <p className="text-label text-muted-foreground">
                      <Trans>No tools listed by this server.</Trans>
                    </p>
                  ) : null}
                  {[...names, ...new Set(missing)].map((name, index) => {
                    const id = `${fieldId}-tool-${index}`;
                    const checked = policy.allowedTools.includes(name);
                    return (
                      <Field key={name} orientation="horizontal">
                        <Checkbox
                          id={id}
                          checked={checked}
                          disabled={controlsDisabled || !catalogReady}
                          onCheckedChange={(next) =>
                            edit(
                              false,
                              next
                                ? [...policy.allowedTools, name]
                                : policy.allowedTools.filter((item) => item !== name),
                            )
                          }
                        />
                        <FieldLabel htmlFor={id} className="min-w-0 break-all">
                          {name}
                          {index >= names.length ? (
                            <span className="text-muted-foreground">
                              <Trans>Not currently listed</Trans>
                            </span>
                          ) : null}
                        </FieldLabel>
                      </Field>
                    );
                  })}
                </div>
              ) : null}
              {activeDraft &&
              save.error &&
              errorCode(save.error) !== MCP_DISABLED_BY_SPACE_POLICY ? (
                <ErrorNotice error={errorDetails(save.error, t`Could not save tool access`)} />
              ) : null}
              {activeDraft ? (
                <div className="flex flex-wrap gap-2">
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={controlsDisabled || !catalogReady}
                    onClick={() =>
                      save.run({
                        id: activeDraft.id,
                        allowAllTools: activeDraft.allowAllTools,
                        allowedTools: activeDraft.allowAllTools ? [] : activeDraft.allowedTools,
                      })
                    }
                  >
                    {save.pending ? <Trans>Saving…</Trans> : <Trans>Save tool access</Trans>}
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    disabled={save.pending}
                    onClick={() => {
                      setDraft(null);
                      save.reset();
                    }}
                  >
                    <Trans>Cancel</Trans>
                  </Button>
                </div>
              ) : null}
            </>
          ) : null}
        </DialogContent>
      </Dialog>
    </>
  );
}
