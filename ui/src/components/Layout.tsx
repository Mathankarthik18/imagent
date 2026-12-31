import { useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { Link, NavLink, Outlet, useLocation, useNavigate } from "react-router-dom";
import { api, getReadKey, setReadKey, type ProjectList } from "../lib/api";
import { currentProject, pp } from "../lib/project";
import { parseTime, timeAgo } from "../lib/format";
import { isTyping } from "../lib/keys";
import { useAppState, useLatest } from "../lib/state";
import { useOutdated } from "../lib/version";
import { Activity } from "./Activity";
import { Logo } from "./Brand";
import { CommandPalette } from "./CommandPalette";
import { Icon } from "./icons";
import { RangePicker } from "./RangePicker";
import { controlCls } from "./ui";

/** Pages of a project (paths are inside /p/:projectId). */
const NAV = [
  { to: "/", label: "Overview", icon: Icon.overview, key: "o" },
  { to: "/blueprint", label: "Blueprint", icon: Icon.blueprint, key: "b" },
  { to: "/traces", label: "Traces", icon: Icon.traces, key: "t" },
  { to: "/issues", label: "Issues", icon: Icon.issues, key: "i" },
  { to: "/evals", label: "Evals", icon: Icon.evals, key: "v" },
  { to: "/experiments", label: "Experiments", icon: Icon.experiments, key: "e" },
  { to: "/settings", label: "Settings", icon: Icon.settings, key: "s" },
];

export function Layout() {
  const { refresh, autoRefresh, setAutoRefresh, theme, toggleTheme, range } = useAppState();
  const inProject = !!currentProject(useLocation().pathname);
  const [keyOpen, setKeyOpen] = useState(false);
  const outdated = useOutdated();
  const navigate = useNavigate();
  const [collapsed, setCollapsed] = useState(() => { try { return localStorage.getItem("imagent.sidebar") === "collapsed"; } catch { return false; } });
  const toggleSidebar = () => setCollapsed((c) => {
    try { localStorage.setItem("imagent.sidebar", c ? "open" : "collapsed"); } catch { /* private mode */ }
    return !c;
  });

  // "[" opens / closes the sidebar.
  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      if (e.key === "[" && !isTyping(e) && !e.metaKey && !e.ctrlKey && !e.altKey) toggleSidebar();
    };
    window.addEventListener("keydown", on);
    return () => window.removeEventListener("keydown", on);
  }, []);

  // "g" then o / t / h — quick page switching.
  useEffect(() => {
    let pending = 0;
    const on = (e: KeyboardEvent) => {
      if (isTyping(e) || e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === "g") {
        pending = Date.now();
        return;
      }
      if (Date.now() - pending < 1000) {
        const hit = NAV.find((n) => n.key === e.key);
        if (hit && currentProject()) navigate(pp(hit.to));
        else if (e.key === "p") navigate("/");
        pending = 0;
      }
    };
    window.addEventListener("keydown", on);
    return () => window.removeEventListener("keydown", on);
  }, [navigate]);

  return (
    <div className="flex h-full min-h-0">
      <aside className={`hidden shrink-0 flex-col border-r border-line bg-panel transition-[width] duration-150 md:flex ${collapsed ? "w-[56px]" : "w-[200px]"}`}>
        <div className={`flex h-12 items-center gap-2 ${collapsed ? "justify-center px-2" : "pl-4 pr-2"}`}>
          {!collapsed && <Logo size={20} />}
          <button onClick={toggleSidebar} title={collapsed ? "Open sidebar  [" : "Close sidebar  ["} aria-label={collapsed ? "Open sidebar" : "Close sidebar"}
            className={`grid size-7 place-items-center rounded-md text-ink-3 hover:bg-hover hover:text-ink ${collapsed ? "" : "ml-auto"}`}>
            <SidebarIcon open={!collapsed} />
          </button>
        </div>
        <ProjectSwitcher collapsed={collapsed} />
        <nav className="flex flex-col gap-px px-2 pt-1">
          {inProject && NAV.map((n) => (
            <NavLink key={n.to} to={pp(n.to)} end={n.to === "/"} title={collapsed ? `${n.label}  (g ${n.key})` : undefined}
              className={({ isActive }) =>
                `group flex h-8 items-center gap-2.5 rounded-md text-[13px] ${collapsed ? "justify-center" : "pl-1.5 pr-2.5"} ${isActive ? "bg-accent-soft font-medium text-accent" : "text-ink-2 hover:bg-hover hover:text-ink"}`}>
              {({ isActive }) => (
                <>
                  {/* Active page: the icon as a brand tile — light glyph on ink, the node lit in ember (like the feature icons). */}
                  <span className={`grid size-[22px] shrink-0 place-items-center rounded-[6px] transition-colors ${isActive
                    ? "bg-[#121212] text-[#F5F5F2] shadow-[0_1px_2px_rgb(0_0_0/0.25)] [--icon-node:#FF5B2E] dark:bg-[#3A3936] dark:ring-1 dark:ring-white/15 dark:[--icon-node:#FF6B3D]"
                    : "text-ink-3 group-hover:text-ink-2"}`}>
                    <n.icon size={14} />
                  </span>
                  {!collapsed && <>
                    {n.label}
                    <span className="ml-auto hidden font-mono text-[10.5px] text-ink-3 group-hover:inline">g {n.key}</span>
                  </>}
                </>
              )}
            </NavLink>
          ))}
        </nav>
        <div className="mt-auto space-y-px p-2">
          {(() => {
            const row = `flex h-8 w-full items-center gap-2.5 rounded-md text-ink-2 hover:bg-hover hover:text-ink ${collapsed ? "justify-center" : "px-2.5"}`;
            const themeLabel = theme === "dark" ? "Light theme" : "Dark theme";
            return <>
              <button onClick={() => window.dispatchEvent(new KeyboardEvent("keydown", { key: "k", metaKey: true }))} className={row} title={collapsed ? "Jump to…  ⌘K" : undefined}>
                <Icon.search size={15} className="text-ink-3" />{!collapsed && <>Jump to… <kbd className="ml-auto">⌘K</kbd></>}
              </button>
              <button onClick={() => setKeyOpen(true)} className={row} title={collapsed ? "Access key" : undefined}>
                <Icon.key size={15} className={getReadKey() && collapsed ? "text-good" : "text-ink-3"} />
                {!collapsed && <>Access key{getReadKey() && <Icon.check size={13} className="ml-auto text-good" />}</>}
              </button>
              <button onClick={toggleTheme} className={row} title={collapsed ? themeLabel : undefined}>
                {theme === "dark" ? <Icon.sun size={15} className="text-ink-3" /> : <Icon.moon size={15} className="text-ink-3" />}
                {!collapsed && themeLabel}
              </button>
            </>;
          })()}
        </div>
      </aside>

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="flex h-12 shrink-0 items-center gap-2 border-b border-line px-4 md:px-6">
          <nav className="flex min-w-0 flex-1 gap-1 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden md:hidden">
            {inProject && NAV.map((n) => (
              <NavLink key={n.to} to={pp(n.to)} end={n.to === "/"}
                className={({ isActive }) => `rounded px-2 py-1 ${isActive ? "font-medium text-accent" : "text-ink-3"}`}>{n.label}</NavLink>
            ))}
          </nav>
          {inProject && <Activity />}
          <div className={`ml-auto flex shrink-0 items-center gap-2 ${inProject ? "" : "hidden"}`}>
            <LastData />
            <RangePicker />
            <button onClick={refresh} title="Refresh" className="inline-flex max-sm:hidden size-7 items-center justify-center rounded-md border border-line text-ink-2 hover:border-line-strong hover:text-ink">
              <Icon.refresh size={14} />
            </button>
            <button role="switch" aria-checked={autoRefresh} disabled={range.kind === "custom"} onClick={() => setAutoRefresh(!autoRefresh)}
              title={range.kind === "custom" ? "Live updates need a relative range" : "Refresh every 15 s"}
              className={`inline-flex h-7 items-center gap-1.5 rounded-md border px-2 text-[12.5px] disabled:opacity-40 max-sm:hidden ${autoRefresh ? "border-accent/40 text-accent" : "border-line text-ink-2 hover:border-line-strong"}`}>
              <span className={`size-1.5 rounded-full ${autoRefresh ? "animate-pulse bg-accent" : "bg-ink-3/60"}`} />
              Live
            </button>
          </div>
        </header>
        {inProject && <Activity row />}
        {outdated && (
          <div role="status" className="flex shrink-0 items-center gap-3 border-b border-line bg-accent-soft px-4 py-2 text-[12.5px] text-ink md:px-6">
            imagent was updated. This tab still shows the old version.
            <button onClick={() => window.location.reload()} className="h-7 rounded-md bg-ink px-3 font-medium text-bg">Reload</button>
          </div>
        )}
        <main className="min-h-0 flex-1 overflow-auto px-4 py-5 md:px-6">
          <Outlet />
        </main>
      </div>

      <CommandPalette />
      {keyOpen && <KeyDialog onClose={() => setKeyOpen(false)} />}
    </div>
  );
}

/** "last trace 4m ago" — makes an empty window read as quiet, not broken. */
function LastData() {
  const latest = useLatest();
  if (latest.isError) {
    return <span className="hidden items-center gap-1.5 text-[12px] text-critical sm:inline-flex"><span className="size-1.5 rounded-full bg-critical" />server unreachable</span>;
  }
  const last = latest.data?.last_seen;
  if (!last) return null;
  const fresh = Date.now() - parseTime(last).getTime() < 5 * 60_000;
  return (
    <span className="hidden items-center gap-1.5 text-[12px] text-ink-3 xl:inline-flex" title={parseTime(last).toLocaleString()}>
      <span className={`size-1.5 rounded-full ${fresh ? "bg-good" : "bg-ink-3/60"}`} />
      last trace {timeAgo(last)}
    </span>
  );
}

function KeyDialog({ onClose }: { onClose: () => void }) {
  const [value, setValue] = useState(getReadKey());
  return (
    <div className="fixed inset-0 z-50 grid place-items-center bg-black/20 p-4 dark:bg-black/50" onClick={onClose}>
      <div className="w-full max-w-sm rounded-xl border border-line bg-bg p-5 shadow-xl" onClick={(e) => e.stopPropagation()}>
        <h2 className="font-semibold">Read access key</h2>
        <p className="mt-1 text-ink-3">Only needed when the server sets <code className="font-mono text-[12px]">IMAGENT_READ_KEY</code>. Kept in this browser.</p>
        <input className={`${controlCls} mt-3 h-8 w-full`} type="password" value={value} onChange={(e) => setValue(e.target.value)} autoFocus />
        <div className="mt-4 flex justify-end gap-2">
          <button className="h-7 rounded-md px-3 text-ink-2 hover:bg-subtle" onClick={onClose}>Cancel</button>
          <button className="h-7 rounded-md bg-ink px-3 font-medium text-bg" onClick={() => { setReadKey(value.trim()); window.location.reload(); }}>Save</button>
        </div>
      </div>
    </div>
  );
}

/** Top of the sidebar: the current project, a menu to switch, and the way back to all projects. */
function ProjectSwitcher({ collapsed = false }: { collapsed?: boolean }) {
  const project = currentProject(useLocation().pathname);
  const list = useQuery({ queryKey: ["projects"], queryFn: () => api<ProjectList>("/api/projects") });
  const [open, setOpen] = useState(false);
  const navigate = useNavigate();
  const current = list.data?.projects.find((p) => p.id === project);
  useEffect(() => {
    if (!open) return;
    const close = () => setOpen(false);
    window.addEventListener("click", close);
    return () => window.removeEventListener("click", close);
  }, [open]);
  if (!project) {
    return (
      <div className="px-2 pb-1">
        <Link to="/" title={collapsed ? "Projects" : undefined}
          className={`flex h-8 items-center gap-2.5 rounded-md bg-subtle text-[13px] font-medium text-ink ${collapsed ? "justify-center" : "px-2.5"}`}>
          <Icon.projects size={15} />{!collapsed && " Projects"}
        </Link>
      </div>
    );
  }
  return (
    <div className="relative px-2 pb-2">
      {collapsed ? (
        <button onClick={(e) => { e.stopPropagation(); setOpen((o) => !o); }} title={`${current?.name ?? project} — switch project`}
          className="grid h-10 w-full place-items-center rounded-lg border border-line bg-bg hover:border-line-strong">
          <span className="grid size-6 place-items-center rounded-md bg-subtle text-[11.5px] font-semibold text-ink-2">
            {(current?.name ?? project).slice(0, 1).toUpperCase()}
          </span>
        </button>
      ) : (
      <button onClick={(e) => { e.stopPropagation(); setOpen((o) => !o); }}
        className="flex h-10 w-full items-center gap-2.5 rounded-lg border border-line bg-bg px-2.5 text-left hover:border-line-strong">
        <span className="grid size-6 shrink-0 place-items-center rounded-md bg-subtle text-[11.5px] font-semibold text-ink-2">
          {(current?.name ?? project).slice(0, 1).toUpperCase()}
        </span>
        <span className="min-w-0 flex-1">
          <span className="block truncate text-[12.5px] font-medium text-ink">{current?.name ?? project}</span>
          <span className="block truncate text-[10.5px] text-ink-3">Project</span>
        </span>
        <Icon.chevronDown size={13} className="shrink-0 text-ink-3" />
      </button>
      )}
      {open && (
        <div className={`absolute top-11 z-30 ${collapsed ? "left-2 w-56" : "inset-x-2"} overflow-hidden rounded-lg border border-line bg-bg py-1 shadow-[0_12px_32px_-8px_rgb(0_0_0/0.3)]`}>
          {(list.data?.projects ?? []).map((p) => (
            <button key={p.id} onClick={() => navigate(pp("/", p.id))}
              className={`flex w-full items-center gap-2 px-3 py-1.5 text-left text-[12.5px] hover:bg-hover ${p.id === project ? "bg-accent-soft font-medium text-accent" : "text-ink-2"}`}>
              <span className="truncate">{p.name}</span>
              {p.id === project && <Icon.check size={12} className="ml-auto shrink-0" />}
            </button>
          ))}
          <div className="my-1 border-t border-line" />
          <button onClick={() => navigate("/")} className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-[12.5px] text-ink-2 hover:bg-hover">
            All projects
          </button>
        </div>
      )}
    </div>
  );
}

/** Sidebar toggle: a panel with its left column filled when open. */
function SidebarIcon({ open }: { open: boolean }) {
  return (
    <svg width={16} height={16} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.5} aria-hidden>
      <rect x="3.75" y="4.75" width="16.5" height="14.5" rx="2.5" />
      <path d="M9.25 4.75V19.25" />
      {open && <path d="M5.75 8.5H7.25M5.75 11.5H7.25" strokeLinecap="round" />}
    </svg>
  );
}
