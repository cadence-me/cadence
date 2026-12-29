"use client";

import { useCallback, useEffect, useId, useRef, useState, useTransition, type ReactNode } from "react";

import type { RecordedActivitySourceV1_1 } from "@cadence/core/types/recorded-activity";
import type { SourceLinkFormState, SourceLinkMode, SourceLinkSaveResult } from "@/lib/services/source-links.service";
import {
  COMPLETION_CONNECTORS,
  completionConnector,
  webSourceLinkCoordinator,
  type CompletionConnectorDescriptor,
  type SourceLinkCoordinator,
} from "@/lib/ui/source-links";

// Tickets 317, 329, 444 and 445 (D28.3, D28.4): general Connectors section for one
// Behavior. Each connected completion source renders as a compact collapsible row
// (matching Connected sources in Settings), showing its icon, name and current state
// while closed, and expanding to configure and save its rule. Adding a future
// completion connector is registering a descriptor in `COMPLETION_CONNECTORS`.

type ConnectorLoad =
  | Readonly<{ kind: "loading" }>
  | Readonly<{ kind: "hidden" }>
  | Readonly<{ kind: "error" }>
  | Readonly<{ kind: "ready"; state: SourceLinkFormState }>;

type ConnectorEntry = Readonly<{
  connector: CompletionConnectorDescriptor;
  load: ConnectorLoad;
}>;

/** Loads form state for every registered completion connector in parallel. */
function useConnectorEntries(
  behaviorId: string,
  coordinator: SourceLinkCoordinator,
  connectors: readonly CompletionConnectorDescriptor[],
): readonly ConnectorEntry[] {
  const [loaded, setLoaded] = useState<Readonly<{ behaviorId: string; entries: readonly ConnectorEntry[] }> | null>(null);

  useEffect(() => {
    let active = true;
    void Promise.all(
      connectors.map(async (connector): Promise<ConnectorEntry> => {
        try {
          const state = await coordinator.getState(behaviorId, connector.source);
          if (!state.available || !state.connected) return { connector, load: { kind: "hidden" } };
          return { connector, load: { kind: "ready", state } };
        } catch (error: unknown) {
          // Signed out, not configured or no network: show nothing, as when not connected.
          const code = error && typeof error === "object" && "code" in error ? String(error.code) : "";
          return { connector, load: code === "provider_unavailable" ? { kind: "error" } : { kind: "hidden" } };
        }
      }),
    ).then((entries) => {
      if (active) setLoaded({ behaviorId, entries });
    });
    return () => { active = false; };
  }, [behaviorId, coordinator, connectors]);

  if (!loaded || loaded.behaviorId !== behaviorId) {
    return connectors.map((connector) => ({ connector, load: { kind: "loading" } }));
  }
  return loaded.entries;
}

function ConnectorsSection({ children }: Readonly<{ children: ReactNode }>) {
  const heading = useId();
  return (
    <section className="border-t border-line pt-4" aria-labelledby={heading}>
      <h3 id={heading} className="text-lg leading-tight">Connectors</h3>
      <div className="mt-2 grid min-w-0 divide-y divide-line">
        {children}
      </div>
    </section>
  );
}

type StatusSummary = Readonly<{ text: string; tone: "off" | "on" | "attention" }>;

export function connectorStatusSummary(
  connector: CompletionConnectorDescriptor,
  state: SourceLinkFormState,
  mode: SourceLinkMode,
  keys: readonly string[],
  fenced: boolean,
): StatusSummary {
  if (fenced && mode !== "off") return { text: "Needs save", tone: "attention" };
  if (mode === "off") return { text: "Off", tone: "off" };
  if (mode === "any") return { text: connector.anyLabel, tone: "on" };
  if (keys.length === 0) return { text: connector.chosenLabel, tone: "off" };
  if (keys.length === 1) {
    const match = state.routines.find((routine) => routine.key === keys[0]);
    return { text: match ? match.title : `1 ${connector.selectorSingular}`, tone: "on" };
  }
  return { text: `${keys.length} ${connector.selectorPlural}`, tone: "on" };
}

function ConnectorRow({
  connector,
  status,
  openByDefault = false,
  children,
}: Readonly<{
  connector: CompletionConnectorDescriptor;
  status: StatusSummary;
  openByDefault?: boolean;
  children: ReactNode;
}>) {
  const details = useRef<HTMLDetailsElement>(null);
  const autoOpened = useRef(false);
  useEffect(() => {
    if (openByDefault && !autoOpened.current && details.current) {
      details.current.open = true;
      autoOpened.current = true;
    }
  }, [openByDefault]);

  return (
    <details ref={details} data-connector-row={connector.source} className="min-w-0">
      <summary className="product-disclosure-trigger flex min-h-11 items-center gap-2 py-2.5">
        <span aria-hidden="true" className="product-disclosure-indicator" />
        {/* Bundled provider mark, matching SettingsSourceIcon (`public/brand/connector-icons-source.md`). */}
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={connector.icon} alt="" width={20} height={20} className="h-5 w-5 shrink-0" />
        <span className="flex min-w-0 flex-1 flex-wrap items-baseline justify-between gap-x-4 gap-y-0.5">
          <h4 className="text-sm font-bold leading-6 text-foreground">{connector.name}</h4>
          <span
            data-connector-status={status.tone}
            className={[
              "text-sm leading-6",
              status.tone === "attention" ? "font-bold text-foreground" : status.tone === "on" ? "text-foreground" : "text-muted-readable",
            ].join(" ")}
          >
            {status.text}
          </span>
        </span>
      </summary>
      <div className="min-w-0 pb-4 pl-6 pt-1">
        {children}
      </div>
    </details>
  );
}

function ConnectorSettingsRow({
  behaviorId,
  connector,
  state,
  coordinator,
}: Readonly<{
  behaviorId: string;
  connector: CompletionConnectorDescriptor;
  state: SourceLinkFormState;
  coordinator: SourceLinkCoordinator;
}>) {
  const id = useId();
  const [mode, setMode] = useState<SourceLinkMode>(state.mode);
  const [keys, setKeys] = useState<readonly string[]>(state.selectorKeys);
  const [fenced, setFenced] = useState(state.fenced);
  const [message, setMessage] = useState<Readonly<{ tone: "status" | "alert"; text: string }> | null>(null);
  const [pending, startTransition] = useTransition();

  const toggle = (key: string) =>
    setKeys((current) => current.includes(key) ? current.filter((value) => value !== key) : [...current, key]);
  const canSave = !pending && (mode !== "routines" || keys.length > 0);
  const status = connectorStatusSummary(connector, state, mode, keys, fenced);

  function save() {
    startTransition(async () => {
      setMessage(null);
      try {
        const result = await coordinator.save({
          behaviorId,
          source: connector.source,
          mode,
          selectorKeys: mode === "routines" ? keys : [],
        });
        if (result.saved) setFenced(false);
        setMessage(saveMessage(result, connector));
      } catch {
        setMessage({ tone: "alert", text: `The ${connector.name} link was not saved. Try again.` });
      }
    });
  }

  return (
    <ConnectorRow connector={connector} status={status} openByDefault={fenced}>
      <div aria-busy={pending} data-source-link={connector.source}>
        <p className="max-w-2xl text-sm leading-6 text-muted-readable">
          A matching {connector.activitySingular} marks this Behavior Completed on its day. Labeled &ldquo;From {connector.name}&rdquo; without changing any status you set.
        </p>
        {fenced ? <p className="mt-2 max-w-2xl text-sm leading-6" role="status">
          This link was saved for a different {connector.name} account. Save it again to use the connected account.
        </p> : null}
        <SourceLinkFields id={id} connector={connector} state={state} mode={mode} keys={keys} pending={pending} onMode={setMode} onToggle={toggle} />
        <div className="mt-3 flex flex-col gap-2 text-sm sm:flex-row sm:items-center sm:gap-5">
          <button type="button" onClick={save} disabled={!canSave}
            className="product-action product-action-secondary min-h-11 justify-self-start px-3 py-2 text-sm font-bold">
            {pending ? `Saving ${connector.name} link…` : `Save ${connector.name} link`}
          </button>
          <p role={message?.tone === "alert" ? "alert" : "status"} className="leading-6">{message?.text ?? ""}</p>
        </div>
      </div>
    </ConnectorRow>
  );
}

export function SourceLinkSettings({
  behaviorId,
  coordinator = webSourceLinkCoordinator,
  connectors = COMPLETION_CONNECTORS,
}: Readonly<{
  behaviorId: string;
  coordinator?: SourceLinkCoordinator;
  connectors?: readonly CompletionConnectorDescriptor[];
}>) {
  const entries = useConnectorEntries(behaviorId, coordinator, connectors);
  const visible = entries.filter((entry) => entry.load.kind === "ready" || entry.load.kind === "error");
  if (visible.length === 0) return null;

  return (
    <ConnectorsSection>
      {visible.map((entry) => {
        if (entry.load.kind === "error") {
          return (
            <ConnectorRow key={entry.connector.source} connector={entry.connector} status={{ text: "Unavailable", tone: "off" }} openByDefault>
              <p role="status" className="text-sm leading-6">
                {entry.connector.name} link settings are unavailable. Tracking is unaffected. Refresh to try again.
              </p>
            </ConnectorRow>
          );
        }
        if (entry.load.kind !== "ready") return null;
        return (
          <ConnectorSettingsRow
            key={`${entry.connector.source}-${behaviorId}`}
            behaviorId={behaviorId}
            connector={entry.connector}
            state={entry.load.state}
            coordinator={coordinator}
          />
        );
      })}
    </ConnectorsSection>
  );
}

/** The mode radios and selector picker, shared by Behavior settings and Behavior creation. */
function SourceLinkFields({ id, connector, state, mode, keys, pending, onMode, onToggle }: Readonly<{
  id: string;
  connector: CompletionConnectorDescriptor;
  state: SourceLinkFormState;
  mode: SourceLinkMode;
  keys: readonly string[];
  pending: boolean;
  onMode: (mode: SourceLinkMode) => void;
  onToggle: (key: string) => void;
}>) {
  const anyTaken = state.anyHolder !== null;
  const chosen = new Set(keys);
  return (
    <fieldset className="mt-3 grid gap-1 border-0 p-0 text-sm">
      <legend className="sr-only">Complete from {connector.name}</legend>
      <label className="flex min-h-11 items-center gap-3">
        <input type="radio" name={`${id}-mode`} checked={mode === "off"} onChange={() => onMode("off")} disabled={pending}
          className="h-4 w-4 accent-[var(--primary)]" />
        Off
      </label>
      <label className="flex min-h-11 items-center gap-3">
        <input type="radio" name={`${id}-mode`} checked={mode === "routines"} onChange={() => onMode("routines")} disabled={pending}
          className="h-4 w-4 accent-[var(--primary)]" />
        {connector.chosenLabel}
      </label>
      {mode === "routines" ? <div className="grid gap-1 pl-7" data-source-link-routines>
        {state.routinesComplete === null ? <p className="text-muted-readable">{connector.name} {connector.selectorPlural} could not be read. Try again later.</p> : null}
        {state.routinesComplete !== null && state.routines.length === 0 ? <p className="text-muted-readable">No {connector.selectorPlural} in {connector.name} yet. Use {connector.anyLabel}, or create a {connector.selectorSingular} in {connector.name}.</p> : null}
        {state.routines.map((routine) => {
          const held = routine.holder !== null;
          return <label key={routine.key} className="flex min-h-11 items-center gap-3">
            <input type="checkbox" checked={chosen.has(routine.key)} disabled={pending || held} onChange={() => onToggle(routine.key)}
              className="h-4 w-4 accent-[var(--primary)]" />
            <span className="min-w-0 break-words">
              {routine.title}
              {held ? <span className="text-muted-readable"> · linked to {routine.holder!.title}</span> : null}
            </span>
          </label>;
        })}
        {state.routinesComplete === false ? <p className="text-muted-readable">Showing the first 200 {connector.selectorPlural} from {connector.name}.</p> : null}
        {state.staleLinkedCount ? <p className="text-muted-readable" data-stale-routines>
          {state.staleLinkedCount === 1
            ? `1 linked ${connector.selectorSingular} is no longer in ${connector.name}.`
            : `${state.staleLinkedCount} linked ${connector.selectorPlural} are no longer in ${connector.name}.`}
        </p> : null}
        {state.anyHolder ? <p className="text-muted-readable" data-any-holder-note>
          A {connector.activitySingular} from these {connector.selectorPlural} also counts for {state.anyHolder.title}, which is linked to any {connector.activitySingular}.
        </p> : null}
      </div> : null}
      <label className="flex min-h-11 items-center gap-3">
        <input type="radio" name={`${id}-mode`} checked={mode === "any"} onChange={() => onMode("any")} disabled={pending || anyTaken}
          className="h-4 w-4 accent-[var(--primary)]" />
        <span>
          {connector.anyLabel}
          {anyTaken ? <span className="text-muted-readable"> · linked to {state.anyHolder!.title}. One Behavior can use any {connector.activitySingular}.</span> : null}
        </span>
      </label>
    </fieldset>
  );
}

function ConnectorCreateRow({
  connector,
  state,
  onChange,
}: Readonly<{
  connector: CompletionConnectorDescriptor;
  state: SourceLinkFormState;
  onChange: (choice: SourceLinkChoice) => void;
}>) {
  const id = useId();
  const [mode, setMode] = useState<SourceLinkMode>("off");
  const [keys, setKeys] = useState<readonly string[]>([]);
  const toggle = (key: string) =>
    setKeys((current) => current.includes(key) ? current.filter((value) => value !== key) : [...current, key]);

  useEffect(() => {
    onChange({ source: connector.source, mode, selectorKeys: mode === "routines" ? keys : [] });
  }, [connector.source, mode, keys, onChange]);

  const status = connectorStatusSummary(connector, state, mode, keys, false);

  return (
    <ConnectorRow connector={connector} status={status}>
      <div data-source-link-create={connector.source}>
        <p className="max-w-2xl text-sm leading-6 text-muted-readable">
          A matching {connector.activitySingular} marks this Behavior Completed on its day. Labeled &ldquo;From {connector.name}&rdquo; without changing any status you set. Saved when you create the Behavior.
        </p>
        <SourceLinkFields id={id} connector={connector} state={state} mode={mode} keys={keys} pending={false} onMode={setMode} onToggle={toggle} />
      </div>
    </ConnectorRow>
  );
}

/**
 * Tickets 329 and 445: Connectors while creating a Behavior. Shown only when at least
 * one completion connector is available and connected. Each non-off choice is saved
 * right after the Behavior is created; rows have no save button of their own.
 */
export function SourceLinkCreateChoice({
  onChange,
  coordinator = webSourceLinkCoordinator,
  connectors = COMPLETION_CONNECTORS,
}: Readonly<{
  onChange: (choices: readonly SourceLinkChoice[]) => void;
  coordinator?: SourceLinkCoordinator;
  connectors?: readonly CompletionConnectorDescriptor[];
}>) {
  const entries = useConnectorEntries("", coordinator, connectors);
  const ready = entries.filter((entry): entry is Readonly<{ connector: CompletionConnectorDescriptor; load: Readonly<{ kind: "ready"; state: SourceLinkFormState }> }> =>
    entry.load.kind === "ready",
  );
  const choicesRef = useRef<Map<RecordedActivitySourceV1_1, SourceLinkChoice>>(new Map());

  const handleRowChange = useCallback((choice: SourceLinkChoice) => {
    choicesRef.current.set(choice.source, choice);
    onChange([...choicesRef.current.values()]);
  }, [onChange]);

  if (ready.length === 0) return null;
  return (
    <ConnectorsSection>
      {ready.map((entry) => (
        <ConnectorCreateRow
          key={entry.connector.source}
          connector={entry.connector}
          state={entry.load.state}
          onChange={handleRowChange}
        />
      ))}
    </ConnectorsSection>
  );
}

export type SourceLinkChoice = Readonly<{
  source: RecordedActivitySourceV1_1;
  mode: SourceLinkMode;
  selectorKeys: readonly string[];
}>;

/** Tickets 329 and 445: the line shown after creating a Behavior with a connector choice. */
export function createLinkMessage(
  result: SourceLinkSaveResult | null,
  connector: CompletionConnectorDescriptor = completionConnector("hevy"),
): string {
  if (result === null) return `Behavior created. The ${connector.name} link was not saved. Set it in this Behavior's settings.`;
  if (result.saved) return result.mode === "off" ? "Behavior created." : `Behavior created and linked to ${connector.name}.`;
  return `Behavior created. ${saveMessage(result, connector).text} Set the ${connector.name} link in this Behavior's settings.`;
}

export function createLinksMessage(
  outcomes: readonly Readonly<{ source: RecordedActivitySourceV1_1; result: SourceLinkSaveResult | null }>[],
): string {
  if (outcomes.length === 0) return "Behavior created.";
  if (outcomes.length === 1) return createLinkMessage(outcomes[0].result, completionConnector(outcomes[0].source));
  const linked = outcomes.filter((entry) => entry.result?.saved && entry.result.mode !== "off").map((entry) => completionConnector(entry.source).name);
  const failed = outcomes.filter((entry) => !entry.result || !entry.result.saved).map((entry) => completionConnector(entry.source).name);
  if (failed.length === 0) {
    return linked.length > 0 ? `Behavior created and linked to ${linked.join(", ")}.` : "Behavior created.";
  }
  const savedPart = linked.length > 0 ? ` Linked to ${linked.join(", ")}.` : "";
  return `Behavior created.${savedPart} Could not save ${failed.join(", ")}. Set ${failed.length === 1 ? "it" : "them"} in this Behavior's settings.`;
}

export function saveMessage(
  result: SourceLinkSaveResult,
  connector: CompletionConnectorDescriptor = completionConnector("hevy"),
): Readonly<{ tone: "status" | "alert"; text: string }> {
  if (result.saved) {
    return {
      tone: "status",
      text: result.mode === "off"
        ? `${connector.name} link turned off. Past completions stay.`
        : `${connector.name} link saved. Matching ${connector.activityPlural} from the last 30 days count on their days.`,
    };
  }
  if (result.reason === "selector_already_linked") {
    return { tone: "alert", text: `A chosen ${connector.selectorSingular} is already linked to ${result.holder?.title ?? "another Behavior"}. A ${connector.selectorSingular} can complete one Behavior.` };
  }
  if (result.reason === "any_link_exists") {
    return { tone: "alert", text: `${result.holder?.title ?? "Another Behavior"} already uses any ${connector.activitySingular}. Use one Behavior with two times instead.` };
  }
  if (result.reason === "source_not_connected") return { tone: "alert", text: `Connect ${connector.name} in Settings first.` };
  return { tone: "alert", text: `Those ${connector.selectorPlural} could not be saved. Choose them again.` };
}
