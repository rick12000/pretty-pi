import path from "node:path";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { folderLabelFromPath } from "../shared/content.js";
import type { SessionDetailResponse } from "../shared/contracts.js";
import { getDefaultLocalModel } from "./local-models.js";
import { RuntimeError } from "./runtime/errors.js";
import type { SessionRuntimeManager } from "./runtime/runtime-manager.js";
import { getProjectTrustInfo } from "./security.js";
import {
  getIdleRuntime,
  invalidateSessionFileCache,
  readNoCommandGateFlag,
  readNoWebAccessFlag,
  readSingleSessionSummary,
  resolveSessionFilePath,
} from "./sessions/session-files.js";
import { parseTodoStateFromBranch } from "./sessions/todo-state.js";
import { buildSessionTranscript } from "./sessions/transcript.js";

export async function buildSessionDetail(
  runtime: SessionRuntimeManager,
  sessionId: string,
  requestedLeafId?: string | null,
): Promise<SessionDetailResponse> {
  const live = runtime.getLiveSession(sessionId);
  const staleOnDisk = live ? live.hasExternalDiskChange() : false;
  let manager: SessionManager;
  let filePath = "";

  if (live && !staleOnDisk) {
    manager = live.session.sessionManager;
    filePath = live.sessionFile;
  } else {
    const resolved = live?.sessionFile || resolveSessionFilePath(sessionId);
    if (!resolved) throw new RuntimeError(`Session "${sessionId}" not found`, 404);
    filePath = resolved;
    invalidateSessionFileCache(resolved);
    manager = SessionManager.open(resolved, path.dirname(resolved));
    if (live && staleOnDisk) {
      void runtime.reloadExternalSession(sessionId).catch(() => {});
    }
  }

  const liveSnapshot = live && !staleOnDisk ? live.getSnapshot() : null;
  let transcriptMessages = liveSnapshot?.messages ?? [];
  let transcriptLeafId = liveSnapshot?.leafId ?? null;
  let transcriptModel = liveSnapshot?.model ?? null;
  let transcriptThinking = liveSnapshot?.thinkingLevel ?? "low";
  let todos = liveSnapshot?.todos ?? null;

  if (!liveSnapshot || (requestedLeafId && requestedLeafId !== liveSnapshot.leafId)) {
    const transcript = buildSessionTranscript(
      manager,
      requestedLeafId,
      live?.getRoundDurationsMap(),
    );
    transcriptMessages = transcript.messages;
    transcriptLeafId = transcript.leafId;
    if (!liveSnapshot) {
      transcriptModel = transcript.model;
      transcriptThinking = transcript.thinkingLevel;
    }
    todos = parseTodoStateFromBranch(manager, requestedLeafId);
  }

  const liveStatus = runtime.getRuntimeStatus(sessionId);
  const isEphemeral = Boolean(live?.ephemeral);
  const noWebAccess = live && !staleOnDisk ? live.noWebAccess : readNoWebAccessFlag(manager);
  const noCommandGate = live && !staleOnDisk ? live.noCommandGate : readNoCommandGateFlag(manager);
  const summary =
    !isEphemeral && filePath ? readSingleSessionSummary(sessionId, filePath, liveStatus) : null;
  const header = manager.getHeader();
  const cwd = header?.cwd ?? live?.cwd ?? "";
  const fallbackSummary = summary ?? {
    id: sessionId,
    path: isEphemeral ? "" : filePath,
    cwd,
    projectName: folderLabelFromPath(cwd),
    name: manager.getSessionName(),
    title: isEphemeral ? "Anonymous Chat" : manager.getSessionName() || "New conversation",
    created: header?.timestamp ?? new Date().toISOString(),
    modified: new Date().toISOString(),
    messageCount: transcriptMessages.length,
    firstMessage: "(no messages)",
    archived: false,
    ...(isEphemeral ? { ephemeral: true } : {}),
    runtime: liveStatus,
  };

  const snapshot = liveSnapshot ?? {
    sessionId,
    ...(noWebAccess ? { noWebAccess: true } : {}),
    ...(noCommandGate ? { noCommandGate: true } : {}),
    runtime: getIdleRuntime(),
    streamingMessage: null,
    activeTools: [],
    queuedPrompts: [],
    pendingUiRequest: null,
    extensionWidgets: [],
    extensionHeader: null,
    todos,
    notices: [],
    model: transcriptModel,
    thinkingLevel: transcriptThinking,
    contextUsage: null,
  };

  const defModel = getDefaultLocalModel();
  const effectiveModel =
    (live && !staleOnDisk ? live.getModel() : null) ??
    transcriptModel ??
    (defModel ? { provider: defModel.provider, id: defModel.id } : null);
  const effectiveThinking =
    (live && !staleOnDisk ? live.getThinkingLevel() : null) ?? transcriptThinking;

  return {
    session: fallbackSummary,
    ...(isEphemeral ? { ephemeral: true } : {}),
    ...(noWebAccess ? { noWebAccess: true } : {}),
    ...(noCommandGate ? { noCommandGate: true } : {}),
    messages: transcriptMessages,
    leafId: transcriptLeafId,
    model: effectiveModel,
    thinkingLevel: effectiveThinking,
    contextUsage: snapshot.contextUsage,
    todos,
    projectTrust: getProjectTrustInfo(cwd),
    runtimeSnapshot: snapshot,
  };
}
