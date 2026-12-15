import { useState } from "react";
import { api, type Me } from "./api";
import { Button, cx, ErrorBanner } from "./components/ui";
import { useLoad, usePath } from "./hooks";
import { DestinationsPage } from "./pages/Destinations";
import { LogsPage } from "./pages/Logs";
import { RulesPage } from "./pages/Rules";
import { SettingsPage } from "./pages/Settings";
import { SourcesPage } from "./pages/Sources";

const NAV = [
  { path: "/", label: "Alert log" },
  { path: "/sources", label: "Sources" },
  { path: "/destinations", label: "Destinations" },
  { path: "/rules", label: "Routing rules" },
  { path: "/settings", label: "Settings" },
];

export function App() {
  const [path, navigate] = usePath();
  const me = useLoad(() => api<Me>("GET", "/me"));
  const [menuOpen, setMenuOpen] = useState(false);

  const page =
    path === "/sources" ? (
      <SourcesPage />
    ) : path === "/destinations" ? (
      <DestinationsPage />
    ) : path === "/rules" ? (
      <RulesPage />
    ) : path === "/settings" ? (
      <SettingsPage />
    ) : (
      <LogsPage />
    );

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 dark:bg-slate-900 dark:text-slate-100">
      <header className="border-b border-slate-200 bg-white dark:border-slate-700 dark:bg-slate-800">
        <div className="mx-auto flex max-w-6xl items-center justify-between gap-4 px-4 py-3">
          <div className="flex items-center gap-2">
            <span className="size-3 rounded-full bg-orange-500" aria-hidden="true" />
            <span className="font-semibold">Flarehook</span>
          </div>
          <nav className="hidden gap-1 md:flex" aria-label="Main">
            {NAV.map((item) => (
              <NavLink key={item.path} {...item} active={path === item.path} navigate={navigate} />
            ))}
          </nav>
          <div className="flex items-center gap-3">
            {me.data && (
              <span className="hidden text-xs text-slate-500 sm:inline dark:text-slate-400">
                {me.data.email}
              </span>
            )}
            {me.data?.authMode === "oidc" && me.data.via === "oidc" && (
              <Button
                size="sm"
                variant="ghost"
                onClick={async () => {
                  await fetch("/auth/logout", { method: "POST" });
                  window.location.assign("/auth/login");
                }}
              >
                Sign out
              </Button>
            )}
            <Button
              size="sm"
              variant="ghost"
              className="md:hidden"
              aria-expanded={menuOpen}
              onClick={() => setMenuOpen((o) => !o)}
            >
              Menu
            </Button>
          </div>
        </div>
        {menuOpen && (
          <nav className="flex flex-col gap-1 px-4 pb-3 md:hidden" aria-label="Main">
            {NAV.map((item) => (
              <NavLink
                key={item.path}
                {...item}
                active={path === item.path}
                navigate={(to) => {
                  setMenuOpen(false);
                  navigate(to);
                }}
              />
            ))}
          </nav>
        )}
      </header>
      <main className="mx-auto max-w-6xl px-4 py-8">
        {me.error ? <ErrorBanner error={me.error} /> : me.data ? page : null}
      </main>
    </div>
  );
}

function NavLink({
  path,
  label,
  active,
  navigate,
}: {
  path: string;
  label: string;
  active: boolean;
  navigate: (to: string) => void;
}) {
  return (
    <a
      href={path}
      aria-current={active ? "page" : undefined}
      onClick={(e) => {
        e.preventDefault();
        navigate(path);
      }}
      className={cx(
        "rounded-md px-3 py-1.5 text-sm font-medium",
        active
          ? "bg-orange-50 text-orange-700 dark:bg-orange-950 dark:text-orange-300"
          : "text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-700",
      )}
    >
      {label}
    </a>
  );
}
