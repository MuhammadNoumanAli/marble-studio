import { cn } from "@marble-studio/ui";

export function Brand({ compact = false }: { compact?: boolean }) {
  return (
    <div className={cn("flex items-center gap-2.5", compact && "gap-2")}>
      <div className="grid h-8 w-8 shrink-0 place-items-center rounded-lg bg-gradient-to-br from-primary to-fuchsia-500 text-sm font-bold text-primary-foreground shadow-lg">
        M
      </div>
      <div className="min-w-0 leading-tight">
        <p className="truncate text-sm font-semibold tracking-tight">Marble Studio</p>
        <p className="truncate text-[11px] text-muted-foreground">Local production suite</p>
      </div>
    </div>
  );
}
