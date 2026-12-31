import {
  FolderOpen,
  Puzzle,
  ShieldCheck,
  ShieldOff,
  Sliders,
  X,
} from "lucide-react";
import { useEffect, useState } from "react";
import type {
  AppSettings,
  IntegrationsOverview,
} from "@shared/contracts";
import { api } from "../api";

interface Props {
  open: boolean;
  settings: AppSettings | null;
  onUpdateSettings: (patch: Partial<AppSettings>) => Promise<void>;
  onTrustChanged?: () => void;
  onClose: () => void;
}

type Tab = "general" | "harness";

export function SettingsModal({
  open,
  settings,
  onUpdateSettings,
  onTrustChanged,
  onClose,
}: Props) {
  const [tab, setTab] = useState<Tab>("general");
  const [integrations, setIntegrations] = useState<IntegrationsOverview | null>(null);
  const [trustError, setTrustError] = useState<string | null>(null);
  const [idleInput, setIdleInput] = useState("");
  const [maxRunsInput, setMaxRunsInput] = useState("");

  useEffect(() => {
    if (!settings) return;
    setIdleInput(String(settings.idleTimeoutMinutes));
    setMaxRunsInput(String(settings.maxConcurrentRuns));
  }, [settings?.idleTimeoutMinutes, settings?.maxConcurrentRuns]);

  const loadIntegrations = async () => {
    try {
      const data = await api.getIntegrations();
      setIntegrations(data);
    } catch {
      // ignore
    }
  };

  useEffect(() => {
    if (!open) return;
    setTrustError(null);
    void loadIntegrations();
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, onClose]);

  if (!open || !settings) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-[2px] p-4"
      onClick={onClose}
    >
      <div
        className="w-full max-w-2xl rounded-2xl border border-[var(--border-strong)] bg-[var(--bg-surface)] shadow-2xl overflow-hidden flex flex-col max-h-[85vh]"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="px-5 py-3.5 border-b border-[var(--border-subtle)] flex items-center justify-between">
          <h2 className="text-sm font-semibold tracking-tight">Workspace Settings</h2>
          <button
            type="button"
            onClick={onClose}
            className="p-1 rounded-lg text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
            aria-label="Close settings"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Tabs */}
        <div className="px-5 pt-2.5 border-b border-[var(--border-subtle)] flex gap-1">
          {(
            [
              { id: "general", label: "General", icon: Sliders },
              { id: "harness", label: "Pi Harness Details", icon: Puzzle },
            ] as const
          ).map(({ id, label, icon: Icon }) => (
            <button
              key={id}
              type="button"
              onClick={() => setTab(id)}
              className={`inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium border-b-2 transition-colors ${
                tab === id
                  ? "border-[var(--accent)] text-[var(--text-primary)]"
                  : "border-transparent text-[var(--text-muted)] hover:text-[var(--text-secondary)]"
              }`}
            >
              <Icon className="w-3.5 h-3.5" />
              <span>{label}</span>
            </button>
          ))}
        </div>

        {/* Content */}
        <div className="flex-1 overflow-y-auto p-5 space-y-5 text-xs">
          {tab === "general" && (
            <>
              <div className="flex items-center justify-between gap-4">
                <div>
                  <div className="font-medium text-[var(--text-primary)]">Theme</div>
                  <div className="text-[var(--text-muted)] mt-0.5">
                    Interface color appearance.
                  </div>
                </div>
                <div className="inline-flex rounded-lg p-0.5 bg-[var(--bg-canvas)] border border-[var(--border-subtle)] shrink-0">
                  {(["dark", "light", "system"] as const).map((t) => (
                    <button
                      key={t}
                      type="button"
                      onClick={() => void onUpdateSettings({ theme: t })}
                      className={`px-3 py-1 rounded-md capitalize font-medium transition-colors ${
                        settings.theme === t
                          ? "bg-[var(--bg-elevated)] text-[var(--text-primary)] shadow-xs"
                          : "text-[var(--text-muted)] hover:text-[var(--text-secondary)]"
                      }`}
                    >
                      {t}
                    </button>
                  ))}
                </div>
              </div>

              <div className="border-t border-[var(--border-subtle)] pt-4 space-y-2">
                <div className="font-medium text-[var(--text-primary)]">
                  Default workspace directory
                </div>
                <div className="text-[var(--text-muted)]">
                  Folder used when clicking New Conversation in the sidebar.
                </div>
                <input
                  type="text"
                  defaultValue={settings.defaultCwd}
                  key={settings.defaultCwd}
                  onBlur={(e) => {
                    const next = e.target.value.trim();
                    if (next && next !== settings.defaultCwd) {
                      void onUpdateSettings({ defaultCwd: next });
                    }
                  }}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      (e.currentTarget as HTMLInputElement).blur();
                    }
                  }}
                  className="w-full rounded-lg bg-[var(--bg-canvas)] border border-[var(--border-subtle)] px-3 py-1.5 font-mono text-xs text-[var(--text-primary)] focus:outline-none focus:border-[var(--accent)]"
                />
              </div>

              <div className="border-t border-[var(--border-subtle)] pt-4 space-y-3">
                <div className="font-medium text-[var(--text-primary)]">
                  Background Execution Constraints
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <label className="block rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/50 p-3">
                    <span className="text-[var(--text-secondary)] block mb-1.5">
                      Idle runtime cleanup (minutes, 0 = never)
                    </span>
                    <input
                      type="number"
                      min={0}
                      max={240}
                      value={idleInput}
                      onChange={(e) => setIdleInput(e.target.value)}
                      onBlur={() => {
                        const parsed = Number(idleInput);
                        if (idleInput.trim() === "" || !Number.isFinite(parsed)) {
                          setIdleInput(String(settings.idleTimeoutMinutes));
                          return;
                        }
                        const clamped = Math.max(0, Math.min(240, Math.round(parsed)));
                        setIdleInput(String(clamped));
                        if (clamped !== settings.idleTimeoutMinutes) {
                          void onUpdateSettings({ idleTimeoutMinutes: clamped }).catch(() => {});
                        }
                      }}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") (e.currentTarget as HTMLInputElement).blur();
                      }}
                      className="w-full rounded-lg bg-[var(--bg-surface)] border border-[var(--border-subtle)] px-2.5 py-1.5 font-mono text-xs focus:outline-none focus:border-[var(--accent)]"
                    />
                  </label>
                  <label className="block rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/50 p-3">
                    <span className="text-[var(--text-secondary)] block mb-1.5">
                      Max concurrent runs (0 = unlimited)
                    </span>
                    <input
                      type="number"
                      min={0}
                      max={16}
                      value={maxRunsInput}
                      onChange={(e) => setMaxRunsInput(e.target.value)}
                      onBlur={() => {
                        const parsed = Number(maxRunsInput);
                        if (maxRunsInput.trim() === "" || !Number.isFinite(parsed)) {
                          setMaxRunsInput(String(settings.maxConcurrentRuns));
                          return;
                        }
                        const clamped = Math.max(0, Math.min(16, Math.round(parsed)));
                        setMaxRunsInput(String(clamped));
                        if (clamped !== settings.maxConcurrentRuns) {
                          void onUpdateSettings({ maxConcurrentRuns: clamped }).catch(() => {});
                        }
                      }}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") (e.currentTarget as HTMLInputElement).blur();
                      }}
                      className="w-full rounded-lg bg-[var(--bg-surface)] border border-[var(--border-subtle)] px-2.5 py-1.5 font-mono text-xs focus:outline-none focus:border-[var(--accent)]"
                    />
                  </label>
                </div>
                <p className="text-[11px] text-[var(--text-muted)] m-0">
                  Active runs always continue in the persistent local backend even if all browser tabs close. Idle cleanup only releases inactive sessions.
                </p>
              </div>
            </>
          )}

          {tab === "harness" && integrations && (
            <>
              <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/60 p-3.5 space-y-1.5">
                <div className="flex items-center justify-between">
                  <span className="text-[var(--text-muted)]">Pi SDK Version</span>
                  <span className="font-mono font-medium">{integrations.piVersion}</span>
                </div>
                <div className="flex items-center justify-between gap-3">
                  <span className="text-[var(--text-muted)]">Agent Directory</span>
                  <span className="font-mono truncate">{integrations.agentDir}</span>
                </div>
                {integrations.defaultModel && (
                  <div className="flex items-center justify-between">
                    <span className="text-[var(--text-muted)]">Pi Default Model</span>
                    <span className="font-mono">
                      {integrations.defaultProvider}/{integrations.defaultModel}
                    </span>
                  </div>
                )}
                {integrations.capabilities.compactionModel.available &&
                  integrations.capabilities.compactionModel.model && (
                    <div className="flex items-center justify-between">
                      <span className="text-[var(--text-muted)]">Compaction Model</span>
                      <span className="font-mono">
                        {integrations.capabilities.compactionModel.model}
                      </span>
                    </div>
                  )}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <div className="font-medium text-[var(--text-primary)] mb-1.5">
                    Local Extensions ({integrations.localExtensions.length})
                  </div>
                  <div className="rounded-xl border border-[var(--border-subtle)] divide-y divide-[var(--border-subtle)]">
                    {integrations.localExtensions.length === 0 ? (
                      <div className="px-3 py-2 text-[var(--text-muted)]">None installed</div>
                    ) : (
                      integrations.localExtensions.map((ext) => (
                        <div key={ext.path} className="px-3 py-1.5 font-mono text-[11px] truncate">
                          {ext.name}
                        </div>
                      ))
                    )}
                  </div>
                </div>
                <div>
                  <div className="font-medium text-[var(--text-primary)] mb-1.5">
                    Pi Packages ({integrations.packages.length})
                  </div>
                  <div className="rounded-xl border border-[var(--border-subtle)] divide-y divide-[var(--border-subtle)]">
                    {integrations.packages.length === 0 ? (
                      <div className="px-3 py-2 text-[var(--text-muted)]">None installed</div>
                    ) : (
                      integrations.packages.map((pkg) => (
                        <div key={pkg} className="px-3 py-1.5 font-mono text-[11px] truncate">
                          {pkg}
                        </div>
                      ))
                    )}
                  </div>
                </div>
              </div>

              <div>
                <div className="font-medium text-[var(--text-primary)] mb-1.5">
                  Skills ({integrations.skills.length})
                </div>
                {integrations.skills.length === 0 ? (
                  <div className="text-[var(--text-muted)]">None installed</div>
                ) : (
                  <div className="flex flex-wrap gap-1.5">
                    {integrations.skills.map((s) => (
                      <span
                        key={s.path}
                        className="px-2 py-1 rounded-md bg-[var(--bg-canvas)] border border-[var(--border-subtle)] font-mono text-[11px] text-[var(--text-secondary)]"
                      >
                        {s.name}
                      </span>
                    ))}
                  </div>
                )}
              </div>

              <div>
                <div className="font-medium text-[var(--text-primary)] mb-1.5">
                  Workspace Trust Decisions ({integrations.trustedProjects.length})
                </div>
                {trustError && (
                  <div className="mb-2 rounded-lg bg-[var(--danger-soft)] border border-[var(--danger)]/35 px-3 py-1.5 text-[11px] text-[var(--danger)]">
                    {trustError}
                  </div>
                )}
                {integrations.trustedProjects.length === 0 ? (
                  <div className="text-[var(--text-muted)]">No saved trust decisions yet.</div>
                ) : (
                  <div className="rounded-xl border border-[var(--border-subtle)] divide-y divide-[var(--border-subtle)]">
                    {integrations.trustedProjects.map((tp) => (
                      <div
                        key={tp.path}
                        className="px-3 py-2 flex items-center justify-between gap-3"
                      >
                        <div className="flex items-center gap-2 min-w-0">
                          <FolderOpen className="w-3.5 h-3.5 text-[var(--text-muted)] shrink-0" />
                          <span className="font-mono text-[11px] truncate">{tp.path}</span>
                        </div>
                        <button
                          type="button"
                          onClick={async () => {
                            setTrustError(null);
                            try {
                              await api.setProjectTrust(tp.path, !tp.decision);
                              await loadIntegrations();
                              onTrustChanged?.();
                            } catch (err) {
                              setTrustError(err instanceof Error ? err.message : String(err));
                            }
                          }}
                          className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-medium shrink-0 ${
                            tp.decision
                              ? "bg-[var(--success-soft)] text-[var(--success)]"
                              : "bg-[var(--danger-soft)] text-[var(--danger)]"
                          }`}
                        >
                          {tp.decision ? (
                            <>
                              <ShieldCheck className="w-3 h-3" />
                              Trusted
                            </>
                          ) : (
                            <>
                              <ShieldOff className="w-3 h-3" />
                              Untrusted
                            </>
                          )}
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
