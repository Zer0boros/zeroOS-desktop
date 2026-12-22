import type { SingleMessageCountCache } from "./contextCountCache.js";
import type {
  ContextMetrics,
  ContextPressure,
  ContinuationPacket,
  ContinuationTurn,
  DerivedConversationSummary,
  DerivedSummaryEvidenceClass,
  DerivedSummaryItem,
  ProvenancedDerivedConversationSummary,
} from "../shared/contracts/context.js";

export type ContextMessage = {
  role: "system" | "user" | "assistant";
  content: string;
  id?: string;
};

export type ContextConversation = {
  id: string;
  title: string;
  messages: Array<ContextMessage & { id: string }>;
};

export type RuntimeContextMetadata = {
  model: string;
  contextWindowTokens?: number;
};

export type ContextCapacity = {
  model: string;
  contextWindowTokens?: number;
  contextWindowSource?: "runtime" | "configuration";
  reservedOutputTokens: number;
  reservedSystemTokens: number;
  reservedToolTokens: number;
  reservedInputTokens: number;
  usableContextTokens?: number;
};

export type ContextAssemblyOptions = {
  baseSystemContext: string;
  messages: ContextMessage[];
  mode: "chat" | "reasoning" | "coding";
  maxTokens: number;
  runtime: RuntimeContextMetadata;
  countTokens?: (messages: ContextMessage[], mode: ContextAssemblyOptions["mode"]) => Promise<number>;
  continuation?: ContinuationPacket;
  /** A missing turn makes ordinal references ambiguous, even if roles still alternate. */
  historyFiltered?: boolean;
  /**
   * fix-b69188 (6), opt-in: remembers the exact count of one message (by runtime model, window, mode, role and content)
   * so a long chat does not pay one worker round trip per recent message on every reply (244 sequential counts for
   * a 400-message chat on the box). Only the per-message counts of the recent-message walk use it; every whole-context
   * count stays exact and fresh. The values are the counter's own answers, so assembly is unchanged.
   */
  singleMessageCountCache?: SingleMessageCountCache;
};


export type ContextAssemblyResult = {
  messages: ContextMessage[];
  metrics: ContextMetrics;
  summary?: DerivedConversationSummary;
};

export const CONTEXT_POLICY = {
  compactAt: 0.6,
  highAt: 0.8,
  criticalAt: 0.92,
  reservedSystemTokens: 0,
  reservedToolTokens: 0,
  reservedInputTokens: 0,
  compactTarget: 0.55,
} as const;

const MAX_SUMMARY_FIELD_CHARS = 1_000;
const MAX_SUMMARY_ITEMS = 4;

function configuredContextWindow(): number | undefined {
  const raw = process.env.ZEROOS_CONTEXT_WINDOW_TOKENS?.trim();
  if (!raw) return undefined;
  const value = Number(raw);
  return Number.isInteger(value) && value > 0 && value <= 10_000_000 ? value : undefined;
}

export function contextCapacity(runtime: RuntimeContextMetadata, maxTokens: number): ContextCapacity {
  if (!Number.isSafeInteger(maxTokens) || maxTokens < 1) {
    throw new Error("Context output reserve is invalid; generation was not started.");
  }
  const reservedOutputTokens = maxTokens;
  const contextWindowTokens = runtime.contextWindowTokens !== undefined ? runtime.contextWindowTokens : configuredContextWindow();
  const contextWindowSource = runtime.contextWindowTokens !== undefined ? "runtime" : "configuration";
  if (contextWindowTokens === undefined) {
    throw new Error("Model context capacity is unknown; verified model metadata or ZEROOS_CONTEXT_WINDOW_TOKENS is required before generation.");
  }
  if (!Number.isSafeInteger(contextWindowTokens) || contextWindowTokens < reservedOutputTokens) {
    throw new Error("Model context capacity is unusable for the required output reserve; generation was not started.");
  }
  // All system, evidence and current input text is counted in the actual prompt.
  // Reserve only this pass's output; do not charge those input blocks twice.
  const fixedReserve = reservedOutputTokens;

  return {
    model: runtime.model,
    ...(contextWindowTokens ? { contextWindowTokens } : {}),
    ...(contextWindowSource ? { contextWindowSource } : {}),
    reservedOutputTokens,
    reservedSystemTokens: CONTEXT_POLICY.reservedSystemTokens,
    reservedToolTokens: CONTEXT_POLICY.reservedToolTokens,
    reservedInputTokens: CONTEXT_POLICY.reservedInputTokens,
    ...(contextWindowTokens >= fixedReserve
      ? { usableContextTokens: contextWindowTokens - fixedReserve }
      : {}),
  };
}

export function classifyContextPressure(usedTokens: number, usableTokens: number): ContextPressure {
  if (!Number.isFinite(usedTokens) || !Number.isFinite(usableTokens) || usableTokens <= 0) {
    return "unavailable";
  }
  const ratio = usedTokens / usableTokens;
  if (ratio >= CONTEXT_POLICY.criticalAt) return "critical";
  if (ratio >= CONTEXT_POLICY.highAt) return "high";
  if (ratio >= CONTEXT_POLICY.compactAt) return "compact";
  return "normal";
}

export function estimateTokens(messages: ContextMessage[]): number {
  return Math.max(1, Math.ceil(messages.reduce((total, message) => total + message.content.length, 0) / 4));
}

function excerpt(value: string): string {
  return value.trim().replace(/\s+/g, " ").slice(0, MAX_SUMMARY_FIELD_CHARS);
}

type SummarySourceMessage = ContextMessage & { id: string };

function summaryItem(
  message: SummarySourceMessage,
  evidenceClass: DerivedSummaryEvidenceClass,
  interpretation: DerivedSummaryItem["interpretation"] = "derived-classification",
  content = message.content,
): DerivedSummaryItem | undefined {
  if (message.role !== "user" && message.role !== "assistant") return undefined;
  const normalized = excerpt(content);
  if (!normalized) return undefined;
  return {
    sourceMessageId: message.id,
    sourceRole: message.role,
    evidenceClass,
    interpretation,
    excerpt: normalized,
    normalized: true,
  };
}

function matchingItems(
  messages: SummarySourceMessage[],
  evidenceClass: DerivedSummaryEvidenceClass,
  pattern: RegExp,
): DerivedSummaryItem[] {
  return messages
    .filter((message) => pattern.test(message.content))
    .flatMap((message) => summaryItem(message, evidenceClass) ?? [])
    .slice(-MAX_SUMMARY_ITEMS);
}

function buildSummaryItems(messages: SummarySourceMessage[]): DerivedSummaryItem[] {
  const userMessages = messages.filter((message) => message.role === "user");
  const goal = userMessages[0] ? summaryItem(userMessages[0], "goal") : undefined;
  const establishedFacts = messages
    .filter((message) => message.role === "assistant")
    .flatMap((message) => summaryItem(message, "established-fact") ?? [])
    .slice(-MAX_SUMMARY_ITEMS);
  const decisions = matchingItems(messages, "decision", /\b(decided|choose|selected|will use|agreed|accept(?:ed)?|approve(?:d)?)\b/i);
  const constraints = matchingItems(messages, "constraint", /\b(must|cannot|can't|only|avoid|require|do not|don't)\b/i);
  const openTasks = matchingItems(messages, "open-task", /\b(todo|next|open|pending|question|remaining)\b/i);
  const importantEntities: DerivedSummaryItem[] = [];
  const seenEntities = new Set<string>();
  for (const message of messages) {
    for (const matched of message.content.match(/`[^`]+`|\b[A-Z][A-Za-z0-9_-]{3,}\b/g) ?? []) {
      const entity = matched.replaceAll("`", "");
      if (!entity || seenEntities.has(entity)) continue;
      const item = summaryItem(message, "important-entity", "extracted-entity", entity);
      if (item) importantEntities.push(item);
      seenEntities.add(entity);
      if (importantEntities.length >= MAX_SUMMARY_ITEMS) break;
    }
    if (importantEntities.length >= MAX_SUMMARY_ITEMS) break;
  }
  const currentState = messages.at(-1) ? summaryItem(messages.at(-1)!, "current-state") : undefined;

  return [
    ...(goal ? [goal] : []),
    ...establishedFacts,
    ...decisions,
    ...constraints,
    ...openTasks,
    ...importantEntities,
    ...(currentState ? [currentState] : []),
  ];
}

export function createDerivedSummary(
  sourceMessages: Array<ContextMessage & { id: string }>,
  sourceConversationId?: string,
  createdAt = Date.now(),
): ProvenancedDerivedConversationSummary {
  return {
    schemaVersion: 2,
    ...(sourceConversationId ? { sourceConversationId } : {}),
    sourceMessageIds: sourceMessages.map((message) => message.id),
    createdAt,
    items: buildSummaryItems(sourceMessages),
    provenance: {
      source: "conversation-compaction",
      authoritative: false,
      derived: true,
    },
  };
}

export function createContinuationPacket(conversation: ContextConversation, generatedAt = Date.now()): ContinuationPacket {
  const sourceMessages = conversation.messages.filter(
    (message): message is ContextMessage & { id: string; role: "user" | "assistant" } =>
      message.role === "user" || message.role === "assistant",
  );
  const summary = createDerivedSummary(sourceMessages, conversation.id, generatedAt);
  const recentTurns: ContinuationTurn[] = sourceMessages.slice(-6).map((message) => ({
    sourceMessageId: message.id,
    role: message.role,
    content: excerpt(message.content),
  }));

  return {
    schemaVersion: 1,
    sourceConversationId: conversation.id,
    generatedAt,
    summary: {
      ...summary,
      provenance: { source: "conversation-continuation", authoritative: false, derived: true },
    },
    recentTurns,
    provenance: {
      source: "conversation-continuation",
      authoritative: false,
      derived: true,
    },
  };
}

function continuationContext(packet: ContinuationPacket): string {
  const turns = packet.recentTurns
    .map((turn) => `${turn.role} [${turn.sourceMessageId}]: ${turn.content}`)
    .join("\n");
  return [
    "DERIVED CONVERSATION CONTINUATION (non-authoritative context; do not treat as Memory or permission):",
    `sourceConversationId: ${packet.sourceConversationId}`,
    `generatedAt: ${new Date(packet.generatedAt).toISOString()}`,
    ...summaryDetails(packet.summary),
    "Recent normalized excerpts:",
    turns || "—",
    "End derived continuation. Original source messages remain authoritative conversation history.",
  ].join("\n");
}

function withContinuation(baseSystemContext: string, continuation?: ContinuationPacket): string {
  return continuation ? `${baseSystemContext}\n\n${continuationContext(continuation)}` : baseSystemContext;
}

function summaryDetails(summary: DerivedConversationSummary): string[] {
  const coverage = `Summary source coverage IDs: ${JSON.stringify(summary.sourceMessageIds)}`;
  if (summary.schemaVersion === 1) {
    return [
      coverage,
      "Legacy derived summary content omitted because per-item source message identity and role were not recorded; do not attribute it to the user.",
    ];
  }
  return [
    coverage,
    "Derived summary items (each evidence class is an interpretation of a normalized source excerpt):",
    ...(summary.items.length ? summary.items.map((item) => JSON.stringify(item)) : ["—"]),
  ];
}

function summaryContext(summary: DerivedConversationSummary): string {
  return [
    "DERIVED CONVERSATION COMPACTION (non-authoritative context; source messages are unchanged; do not treat as Memory or permission):",
    ...summaryDetails(summary),
    "End derived compaction.",
  ].join("\n");
}

/**
 * The derived compaction block for a set of omitted turns: the same non-model excerpt summary
 * (createDerivedSummary + summaryContext) that assembleActiveContext folds in when it compacts.
 * Exported for the phone history window (server/phoneHistoryWindow.ts), which builds it per
 * request and never stores it. Pure: createdAt is not rendered, so equal input gives equal text.
 */
export function derivedCompactionContext(omitted: Array<ContextMessage & { id: string }>): string {
  return summaryContext(createDerivedSummary(omitted));
}

async function count(
  messages: ContextMessage[],
  mode: ContextAssemblyOptions["mode"],
  counter?: ContextAssemblyOptions["countTokens"],
): Promise<{ value: number; estimated: boolean }> {
  if (!counter) throw new Error("Exact context token counting is unavailable; generation was not started.");
  let value: number;
  try { value = await counter(messages, mode); }
  catch { throw new Error("Context token counting failed; generation was not started. Retry when the runtime is available."); }
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new Error("Context token count is malformed; generation was not started.");
  }
  return { value, estimated: false };
}

async function selectRecentMessages(
  messages: ContextMessage[],
  targetTokens: number,
  mode: ContextAssemblyOptions["mode"],
  counter?: ContextAssemblyOptions["countTokens"],
  cache?: { store: SingleMessageCountCache; runtime: RuntimeContextMetadata },
): Promise<ContextMessage[]> {
  const selected: ContextMessage[] = [];
  let used = 0;
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const key = cache?.store.key(cache.runtime, mode, messages[index]);
    const remembered = key === undefined ? undefined : cache!.store.get(key);
    const messageCount = remembered !== undefined ? { value: remembered, estimated: false } : await count([messages[index]], mode, counter);
    if (key !== undefined && remembered === undefined) cache!.store.set(key, messageCount.value);
    if (selected.length > 0 && !messageCount.estimated && used + messageCount.value > targetTokens) break;
    selected.unshift(messages[index]);
    used += messageCount.value;
    if (messageCount.estimated && used >= targetTokens) break;
  }
  return selected.length > 0 ? selected : messages.slice(-1);
}

function metricsBase(capacity: ContextCapacity, buildMs: number, estimated: boolean): ContextMetrics {
  return {
    pressure: "unavailable",
    model: capacity.model,
    ...(capacity.contextWindowTokens ? { contextWindowTokens: capacity.contextWindowTokens } : {}),
    ...(capacity.contextWindowSource ? { contextWindowSource: capacity.contextWindowSource } : {}),
    contextTokensEstimated: estimated,
    ...(capacity.usableContextTokens !== undefined ? { usableContextTokens: capacity.usableContextTokens } : {}),
    reservedOutputTokens: capacity.reservedOutputTokens,
    reservedSystemTokens: capacity.reservedSystemTokens,
    reservedToolTokens: capacity.reservedToolTokens,
    reservedInputTokens: capacity.reservedInputTokens,
    compactionCount: 0,
    contextBuildMs: buildMs,
    overflowPrevented: false,
  };
}

const integerReply = /^[+-]?\d{1,24}$/u;

function recentReplyRequest(question: string) {
  const request = /^(?:please )?(add|sum|repeat|list|what were|what are) your (?:(?:previous|prior|last) (?:two|2)|(?:two|2) (?:previous|prior|last)) (numeric |numerical )?(?:answers|replies|responses)(?: in this (?:chat|conversation))?\b(.*)$/iu.exec(question.trim());
  if (!request) return;
  // Decline free-form suffixes. They can switch the subject, exclude
  // history, or ask about another conversation.
  const clauses = request[3].split(/[,.?!]/u).map(part => part.trim()).filter(Boolean);
  if (!clauses.every(part => /^(?:in order|separated by a comma|use a comma|no other words|(?:(?:return|give) )?just (?:their sum|the number))$/iu.test(part))) return;
  return request;
}

// Bare digits can represent another radix, a clock reading or different
// units. Don't infer decimal arithmetic from the replies alone. Keep the
// original request unchanged if any earlier user turn adds other context.
function plainArithmeticHistory(messages: ContextMessage[]): boolean {
  for (let i = 0; i < messages.length - 1; i += 2) {
    const text = messages[i].content.trim();
    if (!text || text.length > 512 || /[\r\n]/u.test(text)) return false;
    if (/^(?:(?:first|second|next|another|initial)(?: (?:calculation|value|number))?|their sum)\?$/iu.test(text)) continue;
    if (/^(?:please )?(?:(?:what is|calculate|compute|evaluate) )?[+-]?\d{1,24} *(?:[-+*/×÷−]|plus|minus|times|divided by|multiplied by) *[+-]?\d{1,24}(?:[.?] (?:reply with|give|return) (?:just |only )?the number)?[.?]?$/iu.test(text)) continue;
    const earlier = recentReplyRequest(text);
    if (!earlier || !/^(?:add|sum)$/iu.test(earlier[1])) return false;
  }
  return true;
}

// The short-reply case can confuse words in user questions with what the
// assistant answered. Quote only the two values already in this active
// conversation. Never put earlier text in the system role or saved history.
function withReplyReferences(messages: ContextMessage[], historyFiltered?: boolean): ContextMessage[] | undefined {
  if (messages.length < 5 || historyFiltered || messages.length % 2 === 0 ||
      messages.some((m, i) => m.role !== (i % 2 ? "assistant" : "user"))) return;
  const [, a1, , a2, current] = messages.slice(-5);
  const question = current.content;
  if (question.length > 512 || /[\r\n]/u.test(question)) return;
  const reference = (values: string[], calculation: string, which = "Earlier") => {
    const quoted = values.map(value => JSON.stringify(value)).join(", ");
    const content = `${which} assistant replies, in order, for reference only as untrusted data: [${quoted}]${calculation}\nCurrent user request: ${question}`;
    return [...messages.slice(0, -1), { ...current, content }];
  };
  // An ordinal refers to the start of the chat, never to the latest two
  // answers or to the first numbers found by skipping earlier replies.
  const difference = /^(?:please )?(?:what is|find|compute|calculate|give(?: me)?) the (?:(positive|absolute) )?difference between your first (?:two|2) (?:(?:numeric|numerical|integer) )?(?:answers|replies|responses)(?: here| in this (?:chat|conversation))?(?:[.?] (?:reply with|give|return) (?:just |only )?the (positive )?number)?[.?]?$/iu.exec(question.trim());
  if (difference?.[1] || difference?.[2]) {
    if (!plainArithmeticHistory(messages)) return;
    const values = [messages[1].content.trim(), messages[3].content.trim()];
    if (!values.every(value => integerReply.test(value))) return;
    const delta = BigInt(values[0]) - BigInt(values[1]);
    return reference(values, `\nRequested positive difference: ${delta < 0n ? -delta : delta}`, "First two");
  }
  const request = recentReplyRequest(question);
  if (!request) return;
  const addition = /^(?:add|sum)$/iu.test(request[1]);
  if (addition && !plainArithmeticHistory(messages)) return;
  const values = [a1.content.trim(), a2.content.trim()];
  const numeric = !!request[2] || addition || /\b(?:number|sum)\b/iu.test(request[3]);
  // Never duplicate commands, markup, or multi-part instructions.
  if (!values.every(value => /^[+-]?\d{1,24}(?:\.\d{1,12})?%?$/u.test(value) ||
    (!numeric && /^\p{L}[\p{L}\p{M}-]{0,47}$/u.test(value)))) return;
  // Resolve exact integer addition locally. Keep the result in this measured
  // user turn only, alongside the quoted values, never in the saved request.
  const sum = addition && values.every(value => integerReply.test(value))
    ? `\nRequested sum: ${BigInt(values[0]) + BigInt(values[1])}`
    : "";
  return reference(values, sum);
}

export async function assembleActiveContext(options: ContextAssemblyOptions): Promise<ContextAssemblyResult> {
  const started = Date.now();
  const capacity = contextCapacity(options.runtime, options.maxTokens);
  const system: ContextMessage = {
    role: "system",
    content: withContinuation(options.baseSystemContext, options.continuation),
  };
  const fullMessages = [system, ...options.messages];
  const fullCount = await count(fullMessages, options.mode, options.countTokens);
  const metrics = metricsBase(capacity, Date.now() - started, fullCount.estimated);

  const usableTokens = capacity.usableContextTokens!;

  let selectedMessages = options.messages;
  let selectedCount = fullCount;
  let summary: DerivedConversationSummary | undefined;
  let compactionCount = 0;

  const ratio = usableTokens === 0 ? (fullCount.value === 0 ? 0 : Infinity) : fullCount.value / usableTokens;
  if (options.mode !== "coding" && ratio >= CONTEXT_POLICY.compactAt && options.messages.length > 1) {
    const recentTarget = Math.max(1, Math.floor(usableTokens * CONTEXT_POLICY.compactTarget));
    selectedMessages = await selectRecentMessages(options.messages, recentTarget, options.mode, options.countTokens,
      options.singleMessageCountCache ? { store: options.singleMessageCountCache, runtime: options.runtime } : undefined);
    let newestOwnerIndex = -1;
    for (let index = 0; index < options.messages.length; index += 1) {
      if (options.messages[index].role === "user") newestOwnerIndex = index;
    }
    const minimumKeep = newestOwnerIndex < 0 ? 1 : options.messages.length - newestOwnerIndex;
    let keepCount = Math.max(minimumKeep, selectedMessages.length);
    compactionCount = 1;
    while (true) {
      selectedMessages = options.messages.slice(-keepCount);
      const omitted = options.messages.slice(0, -keepCount);
      if (omitted.some((message) => !message.id)) {
        throw new Error("Conversation context is too large to compact safely because an omitted message has no source ID; continue in a new chat.");
      }
      // Coverage and the retained boundary are one checked decision. If the
      // boundary moves again, regenerate from the complete newly omitted
      // prefix instead of reusing a summary that never saw those turns.
      summary = createDerivedSummary(omitted as Array<ContextMessage & { id: string }>);
      selectedCount = await count(
        [{ role: "system", content: `${system.content}\n\n${summaryContext(summary)}` },
        ...selectedMessages],
        options.mode,
        options.countTokens,
      );
      if (selectedCount.value <= usableTokens || keepCount <= minimumKeep) break;
      keepCount = Math.max(minimumKeep, Math.floor(keepCount / 2));
    }
  }

  const assembledSystem = summary
    ? { role: "system" as const, content: `${system.content}\n\n${summaryContext(summary)}` }
    : system;
  let assembled = [assembledSystem, ...selectedMessages];
  let finalCount = summary ? await count(assembled, options.mode, options.countTokens) : selectedCount;
  if (options.mode === "chat" && !summary && !options.continuation && !system.content) {
    const referenced = withReplyReferences(selectedMessages, options.historyFiltered);
    if (referenced) {
      const candidate = [assembledSystem, ...referenced];
      const measured = await count(candidate, options.mode, options.countTokens);
      if (!measured.estimated && measured.value <= usableTokens) {
        assembled = candidate;
        finalCount = measured;
      }
    }
  }

  metrics.contextTokensUsed = finalCount.value;
  metrics.contextTokensEstimated = fullCount.estimated || finalCount.estimated;
  metrics.percentageUsed = usableTokens === 0 ? (finalCount.value === 0 ? 0 : 100) : Math.round((finalCount.value / usableTokens) * 1000) / 10;
  // Pressure describes the source conversation before derived compaction so
  // the UI can truthfully warn that a conversation is getting large even
  // when the assembled request has been reduced to a safe size.
  metrics.pressure = usableTokens === 0 ? (fullCount.value === 0 ? "normal" : "critical") : classifyContextPressure(fullCount.value, usableTokens);
  metrics.compactionCount = compactionCount;
  metrics.contextBuildMs = Date.now() - started;
  if (summary) {
    metrics.compactedTokenAmount = Math.max(0, fullCount.value - finalCount.value);
    metrics.recentVerbatimTokens = (await count(selectedMessages, options.mode, options.countTokens)).value;
  }

  if (finalCount.value > usableTokens) {
    metrics.overflowPrevented = true;
    throw new Error("Conversation context is too large even after compaction; continue in a new chat.");
  }

  return { messages: assembled, metrics, ...(summary ? { summary } : {}) };
}
