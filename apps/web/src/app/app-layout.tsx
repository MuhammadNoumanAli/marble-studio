import { AppShell, Badge, cn } from "@marble-studio/ui";
import {
  Clapperboard,
  Flag,
  FolderKanban,
  LayoutDashboard,
  Orbit,
  Settings,
  type LucideIcon,
} from "lucide-react";
import { NavLink, Outlet } from "react-router-dom";
import { API_ORIGIN } from "@/lib/api";
import { useSocketStatus } from "@/lib/use-socket-status";
import { Brand } from "./brand";

interface NavItem {
  to: string;
  label: string;
  icon: LucideIcon;
  end?: boolean;
}

const primaryNav: NavItem[] = [
  { to: "/", label: "Dashboard", icon: LayoutDashboard, end: true },
  { to: "/projects", label: "Projects", icon: FolderKanban },
  { to: "/simulation", label: "Simulation", icon: Orbit },
  { to: "/flags", label: "Flags", icon: Flag },
  { to: "/youtube", label: "YouTube", icon: Clapperboard },
  { to: "/settings", label: "Settings", icon: Settings },
];

function Sidebar() {
  return (
    <div className="flex h-full flex-col">
      <div className="flex h-14 items-center border-b border-border px-4">
        <Brand />
      </div>
      <nav className="flex-1 space-y-1 px-2 py-4" aria-label="Main navigation">
        <p className="px-3 pb-2 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
          Workspace
        </p>
        {primaryNav.map((item) => {
          const Icon = item.icon;
          return (
            <NavLink
              key={item.to}
              to={item.to}
              end={item.end}
              className={({ isActive }) =>
                cn(
                  "flex items-center gap-3 rounded-lg px-3 py-2 text-sm font-medium text-sidebar-foreground/80 transition-colors hover:bg-accent hover:text-accent-foreground",
                  isActive && "bg-primary/15 text-primary",
                )
              }
            >
              <Icon className="h-4 w-4" aria-hidden="true" />
              {item.label}
            </NavLink>
          );
        })}
      </nav>
      <div className="border-t border-border p-4">
        <p className="text-[11px] uppercase tracking-wider text-muted-foreground">Build</p>
        <p className="mt-1 text-xs text-sidebar-foreground/70">
          Phase 10 — YouTube OAuth and upload management
        </p>
      </div>
    </div>
  );
}

function Topbar() {
  const socketStatus = useSocketStatus();
  const online = socketStatus === "connected";

  return (
    <div className="flex min-w-0 items-center justify-between gap-3">
      <div className="min-w-0">
        <p className="truncate text-sm font-medium text-foreground">Workspace</p>
        <p className="truncate text-xs text-muted-foreground">{API_ORIGIN}</p>
      </div>
      <div className="flex shrink-0 items-center gap-2">
        <Badge variant={online ? "success" : "secondary"} className="gap-1.5">
          <span
            className={cn(
              "h-1.5 w-1.5 rounded-full",
              online ? "bg-success" : "bg-muted-foreground",
            )}
            aria-hidden="true"
          />
          {socketStatus === "connecting" ? "Connecting" : online ? "Live" : "Offline"}
        </Badge>
      </div>
    </div>
  );
}

export function AppLayout() {
  return (
    <AppShell brand={<Brand compact />} sidebar={<Sidebar />} header={<Topbar />}>
      <div className="app-backdrop -mx-4 -my-6 min-h-[calc(100vh-3.5rem)] px-4 py-6 lg:-mx-8 lg:-my-8 lg:px-8 lg:py-8">
        <Outlet />
      </div>
    </AppShell>
  );
}
