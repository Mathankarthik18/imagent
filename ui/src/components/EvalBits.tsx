import type { EvalMark, EvalResult } from "../lib/api";

export const evalUrl = (project: string, path: string) => `/api/evals/${encodeURIComponent(project)}${path}`;
export const MARK: Record<EvalMark, { text: string; cls: string }> = {
  pass: { text: "Pass", cls: "text-good" }, partial: { text: "Partly", cls: "text-accent" },
  fail: { text: "Fail", cls: "text-critical" }, na: { text: "n/a", cls: "text-ink-3" },
  unsure: { text: "Not sure", cls: "text-ink-3" },
};

/** "84" in green, "61 failed" in red, or why there is no score. */
export function ScoreBadge({ r }: { r: EvalResult }) {
  if (r.status !== "done") return <span className="text-ink-3">{r.status === "skipped" ? "skipped" : "not scored"}</span>;
  return (
    <span className={`num inline-flex items-center gap-1.5 whitespace-nowrap font-medium ${r.passed ? "text-good" : "text-critical"}`}>
      {Math.round(r.score)}{!r.passed && <span className="rounded bg-critical/10 px-1.5 py-px text-[12px]">Failed</span>}
    </span>
  );
}
