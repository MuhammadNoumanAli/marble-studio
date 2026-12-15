import { Badge, Button, EmptyState, Skeleton } from "@marble-studio/ui";
import { Clapperboard, ExternalLink, Link as LinkIcon, Unplug } from "lucide-react";
import { formatDate } from "@/lib/format";
import type { YouTubeAccountRecord } from "@/lib/types";
import { ErrorBanner } from "../shared/error-banner";
import { REAUTH_NOTICE, accountStatusLabel, accountStatusVariant } from "./youtube-model";

interface AccountsPanelProps {
  accounts: YouTubeAccountRecord[];
  loading: boolean;
  error: string | null;
  connecting: boolean;
  onRetry: () => void;
  onConnect: () => void;
  onDisconnect: (account: YouTubeAccountRecord) => void;
}

export function AccountsPanel({
  accounts,
  loading,
  error,
  connecting,
  onRetry,
  onConnect,
  onDisconnect,
}: AccountsPanelProps) {
  return (
    <div className="space-y-3">
      {error ? (
        <ErrorBanner title="Could not load channels" message={error} onRetry={onRetry} />
      ) : null}
      {loading && accounts.length === 0 ? (
        <div className="space-y-2">
          <Skeleton className="h-16 w-full" />
          <Skeleton className="h-16 w-full" />
        </div>
      ) : null}
      {!loading && !error && accounts.length === 0 ? (
        <EmptyState
          icon={<Clapperboard className="h-8 w-8" aria-hidden="true" />}
          title="No YouTube channel connected"
          description="Use Connect channel to authorize a Google account with a YouTube channel. The API needs GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, GOOGLE_REDIRECT_URI and TOKEN_ENCRYPTION_KEY configured."
        />
      ) : null}
      {accounts.map((account) => (
        <div
          key={account.id}
          data-testid={`youtube-account-${account.id}`}
          className="rounded-lg border border-border p-4"
        >
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="flex min-w-0 items-start gap-3">
              {account.avatarUrl ? (
                <img
                  src={account.avatarUrl}
                  alt=""
                  referrerPolicy="no-referrer"
                  className="h-10 w-10 shrink-0 rounded-full border border-border object-cover"
                />
              ) : (
                <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full border border-border bg-muted text-muted-foreground">
                  <Clapperboard className="h-5 w-5" aria-hidden="true" />
                </div>
              )}
              <div className="min-w-0 space-y-1">
                <div className="flex flex-wrap items-center gap-2">
                  <p className="truncate text-sm font-semibold">{account.channelTitle}</p>
                  <Badge
                    variant={accountStatusVariant(account.status)}
                    data-testid={`youtube-account-status-${account.id}`}
                  >
                    {accountStatusLabel(account.status)}
                  </Badge>
                </div>
                <a
                  href={account.channelUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground"
                >
                  {account.channelId}
                  <ExternalLink className="h-3 w-3" aria-hidden="true" />
                </a>
                <p className="break-words text-[11px] text-muted-foreground">
                  Scopes: {account.scopes.length > 0 ? account.scopes.join(", ") : "—"}
                </p>
                <p className="text-[11px] text-muted-foreground">
                  Token expiry: {formatDate(account.tokenExpiresAt)} · Added{" "}
                  {formatDate(account.createdAt)}
                </p>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {account.status === "CONNECTED" ? (
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => onDisconnect(account)}
                  data-testid={`youtube-disconnect-${account.id}`}
                >
                  <Unplug className="h-4 w-4" aria-hidden="true" />
                  Disconnect
                </Button>
              ) : (
                <>
                  <Button
                    size="sm"
                    onClick={onConnect}
                    disabled={connecting}
                    data-testid={`youtube-reconnect-${account.id}`}
                  >
                    <LinkIcon className="h-4 w-4" aria-hidden="true" />
                    Reconnect
                  </Button>
                  {account.status === "REAUTH_REQUIRED" ? (
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => onDisconnect(account)}
                      data-testid={`youtube-disconnect-${account.id}`}
                    >
                      <Unplug className="h-4 w-4" aria-hidden="true" />
                      Disconnect
                    </Button>
                  ) : null}
                </>
              )}
            </div>
          </div>
          {account.status === "REAUTH_REQUIRED" ? (
            <p className="mt-3 rounded-md border border-warning/40 bg-warning/10 px-3 py-2 text-xs text-warning">
              {REAUTH_NOTICE}
            </p>
          ) : null}
          {account.status === "REVOKED" ? (
            <p className="mt-3 rounded-md border border-border bg-muted/40 px-3 py-2 text-xs text-muted-foreground">
              This channel is disconnected. Stored tokens were cleared; drafts and upload history
              are retained. Reconnect to upload again.
            </p>
          ) : null}
        </div>
      ))}
    </div>
  );
}
