import { Trans, useLingui } from "@lingui/react/macro";
import type {
  BuiltinToolName,
  ComputerMode,
  ConversationMode,
  ThinkingLevel,
} from "@rakazo/contracts";
import {
  BOT_COMPUTER_MODES,
  BOT_DESCRIPTION_MAX_LENGTH,
  BUILTIN_TOOL_NAMES,
  disabledBuiltinToolSet,
} from "@rakazo/contracts";
import type { ChatModelChoice, ConnectableCliProvider } from "@rakazo/core";
import { thinkingLevelLabel } from "@rakazo/i18n/thinking-level";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
  Field,
  FieldLabel,
  ListSearchInput,
  OptionSelect,
  SectionHeading,
  Switch,
  Textarea,
  Toggle,
} from "@rakazo/ui-web";
import { ChevronDown } from "lucide-react";
import type { ReactNode, RefObject } from "react";
import { useState } from "react";
import { ConfirmDialog } from "../../../components/ConfirmDialog";
import { ChatModelPicker } from "../chat/chat-model-picker";

export function ComputerModePicker({
  value,
  onChange,
}: {
  value: ComputerMode;
  onChange: (value: ComputerMode) => void;
}) {
  return (
    <div className="grid grid-cols-2 gap-2">
      {BOT_COMPUTER_MODES.map((mode) => (
        <Toggle
          key={mode}
          variant="outline"
          pressed={value === mode}
          onPressedChange={(pressed) => {
            if (pressed) onChange(mode);
          }}
          className="capitalize aria-pressed:border-foreground/40 aria-pressed:text-foreground"
        >
          {mode === "team" ? <Trans>Team</Trans> : <Trans>Private</Trans>}
        </Toggle>
      ))}
    </div>
  );
}

/** A panel section: its label, an optional control beside it, then its content. */
export function PanelSection({
  label,
  action,
  children,
}: {
  label: ReactNode;
  action?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <section>
      <SectionHeading variant="label" className="mb-2 flex min-h-6 items-center justify-between">
        {label}
        {action}
      </SectionHeading>
      {children}
    </section>
  );
}

/** Rows of one card. */
export function SettingsCard({ children }: { children: ReactNode }) {
  return <div className="rounded-xl bg-muted/50 px-4 py-1">{children}</div>;
}

export function SwitchRow({
  id,
  label,
  checked,
  disabled,
  onChange,
}: {
  id: string;
  label: ReactNode;
  checked: boolean;
  disabled?: boolean;
  onChange: (checked: boolean) => void;
}) {
  return (
    <Field orientation="horizontal" className="min-h-12 justify-between gap-3">
      <FieldLabel htmlFor={id} className="cursor-pointer font-normal text-foreground">
        {label}
      </FieldLabel>
      <Switch id={id} checked={checked} disabled={disabled} onCheckedChange={onChange} />
    </Field>
  );
}

function humanizeTool(name: string) {
  const words = name.replaceAll("_", " ");
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** The model row and, when the model offers levels, a thinking row under it. */
export function ModelRow({
  ids,
  containerRef,
  locked,
  choices,
  connectProviders,
  onConnectProvider,
  value,
  onModelChange,
  thinkingOptions,
  thinkingLevel,
  onThinkingLevelChange,
  disabled,
}: {
  ids: string;
  containerRef: RefObject<HTMLDivElement | null>;
  /** The model the Space runs every bot on, shown in place of the bot's own. */
  locked?: string;
  choices: readonly ChatModelChoice[];
  connectProviders?: readonly ConnectableCliProvider[];
  onConnectProvider?: (provider: string) => void;
  value: string;
  onModelChange: (key: string) => void;
  thinkingOptions: ThinkingLevel[];
  /** The level in use, the model's default while none is saved. */
  thinkingLevel: ThinkingLevel;
  onThinkingLevelChange: (level: string) => void;
  disabled?: boolean;
}) {
  return (
    <>
      <div ref={containerRef}>
        <ChatModelPicker
          id={`${ids}-model`}
          choices={choices}
          connectProviders={connectProviders}
          onConnectProvider={onConnectProvider}
          value={value}
          onChange={onModelChange}
          disabled={locked !== undefined || disabled}
          selectedLabel={locked}
        />
      </div>
      {thinkingOptions.length && locked === undefined ? (
        <Field orientation="horizontal" className="min-h-12 justify-between gap-3">
          <FieldLabel htmlFor={`${ids}-thinking`} className="font-normal text-foreground">
            <Trans>Thinking</Trans>
          </FieldLabel>
          <OptionSelect
            id={`${ids}-thinking`}
            className="w-fit max-w-2/3"
            value={thinkingLevel}
            disabled={disabled}
            onValueChange={onThinkingLevelChange}
            options={thinkingOptions.map((level) => ({
              value: level,
              label: thinkingLevelLabel(level),
            }))}
          />
        </Field>
      ) : null}
    </>
  );
}

/** The voice that reads replies aloud. */
export function VoiceRow({
  ids,
  voices,
  voiceId,
  onVoiceIdChange,
  disabled,
}: {
  ids: string;
  voices: ReadonlyArray<{ id: string; label: string }>;
  voiceId: string;
  onVoiceIdChange: (voiceId: string) => void;
  disabled?: boolean;
}) {
  const { t } = useLingui();
  return (
    <Field orientation="horizontal" className="min-h-12 justify-between gap-3">
      <FieldLabel htmlFor={`${ids}-voice`} className="font-normal text-foreground">
        <Trans>Voice</Trans>
      </FieldLabel>
      <OptionSelect
        id={`${ids}-voice`}
        className="w-fit max-w-2/3"
        value={voiceId}
        disabled={disabled}
        onValueChange={onVoiceIdChange}
        options={[
          { value: "", label: t`Account default` },
          ...voices.map((voice) => ({ value: voice.id, label: voice.label })),
        ]}
      />
    </Field>
  );
}

/** Whether the Space shares one chat with the bot, or each member gets a private one. */
export function ConversationModeRow({
  ids,
  mode,
  disabled,
  onModeChange,
}: {
  ids: string;
  mode: ConversationMode;
  disabled: boolean;
  onModeChange: (mode: ConversationMode) => void;
}) {
  const { t } = useLingui();
  // A switch changes where every member's next message goes, so it is confirmed once here.
  const [confirming, setConfirming] = useState<ConversationMode | null>(null);
  return (
    <div className="py-2">
      <Field orientation="horizontal" className="min-h-10 justify-between gap-3">
        <FieldLabel htmlFor={`${ids}-conversations`} className="font-normal text-foreground">
          <Trans>Conversations</Trans>
        </FieldLabel>
        <OptionSelect
          id={`${ids}-conversations`}
          className="w-fit max-w-2/3"
          value={mode}
          disabled={disabled}
          onValueChange={(next) => {
            if (next !== mode) setConfirming(next);
          }}
          options={[
            { value: "shared", label: t`Shared` },
            { value: "private", label: t`Private per member` },
          ]}
        />
      </Field>
      {confirming ? (
        <ConfirmDialog
          variant="default"
          onCancel={() => setConfirming(null)}
          title={confirming === "private" ? t`Make chats private?` : t`Make chats shared?`}
          description={
            confirming === "private"
              ? t`Each member gets their own chat and computer.`
              : t`Private chats stay private.`
          }
          confirmLabel={confirming === "private" ? t`Make private` : t`Make shared`}
          onConfirm={() => {
            setConfirming(null);
            onModeChange(confirming);
          }}
        />
      ) : null}
    </div>
  );
}

export function DescriptionGroup({
  ids,
  description,
  onDescriptionChange,
  onCommit,
  disabled,
}: {
  ids: string;
  description: string;
  onDescriptionChange: (description: string) => void;
  /** Saves the description when the field loses focus. */
  onCommit: () => void;
  disabled?: boolean;
}) {
  const { t } = useLingui();
  return (
    <PanelSection label={t`How other bots see it`}>
      <Textarea
        id={`${ids}-description`}
        aria-label={t`How other bots see it`}
        value={description}
        maxLength={BOT_DESCRIPTION_MAX_LENGTH}
        disabled={disabled}
        onChange={(e) => onDescriptionChange(e.target.value)}
        onBlur={onCommit}
        placeholder={t`What this bot is for`}
        rows={2}
        className="min-h-16 max-h-96 resize-none field-sizing-content"
      />
    </PanelSection>
  );
}

/**
 * Every built-in tool with its own switch, in a foldable group under one tool search, and below
 * it whatever `after` renders for the same search (the bot's MCP servers).
 */
export function ToolsGroup({
  ids,
  disabledBuiltinTools,
  onToolChange,
  disabled,
  after,
}: {
  ids: string;
  disabledBuiltinTools: readonly string[];
  onToolChange: (name: BuiltinToolName, enabled: boolean) => void;
  /** For people who can only use the bot: the switches show but cannot change. */
  disabled?: boolean;
  after?: (needle: string) => ReactNode;
}) {
  const { t } = useLingui();
  const [query, setQuery] = useState("");
  const off = disabledBuiltinToolSet(disabledBuiltinTools);
  // Tool names and labels are ASCII. A locale-aware lowercase would turn "I" into Turkish "ı".
  const needle = query.trim().toLowerCase();
  const shown = needle
    ? BUILTIN_TOOL_NAMES.filter(
        (name) => name.includes(needle) || humanizeTool(name).toLowerCase().includes(needle),
      )
    : BUILTIN_TOOL_NAMES;
  return (
    <PanelSection label={t`Tools`}>
      <div data-testid="bot-settings-tools" className="space-y-2">
        <ListSearchInput
          query={query}
          setQuery={setQuery}
          label={t`Search tools`}
          placeholder={t`Search`}
        />
        <ToolList label={<Trans>Built-in tools</Trans>} searching={needle !== ""}>
          {shown.length ? (
            shown.map((name) => (
              <SwitchRow
                key={name}
                id={`${ids}-tool-${name}`}
                label={humanizeTool(name)}
                checked={!off.has(name)}
                disabled={disabled}
                onChange={(enabled) => onToolChange(name, enabled)}
              />
            ))
          ) : (
            <p className="py-3 text-body-sm text-muted-foreground">
              <Trans>No matches</Trans>
            </p>
          )}
        </ToolList>
        {after?.(needle)}
      </div>
    </PanelSection>
  );
}

/** One foldable group of tools. A search opens it so its matches are never hidden. */
function ToolList({
  label,
  searching,
  children,
}: {
  label: ReactNode;
  searching: boolean;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(true);
  const [wasSearching, setWasSearching] = useState(searching);
  if (searching !== wasSearching) {
    setWasSearching(searching);
    if (searching) setOpen(true);
  }
  return (
    <Collapsible open={open} onOpenChange={setOpen}>
      <CollapsibleTrigger className="flex min-h-10 w-full items-center gap-1 rounded-sm text-body font-medium text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring">
        {label}
        <ChevronDown
          aria-hidden="true"
          className={`size-3.5 text-muted-foreground transition-transform ${open ? "rotate-180" : ""}`}
        />
      </CollapsibleTrigger>
      <CollapsibleContent hiddenUntilFound>
        <SettingsCard>{children}</SettingsCard>
      </CollapsibleContent>
    </Collapsible>
  );
}
