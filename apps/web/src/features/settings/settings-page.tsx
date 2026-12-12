import {
  Badge,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  Skeleton,
} from "@marble-studio/ui";
import { CheckCircle2, CircleSlash } from "lucide-react";
import type { ReactNode } from "react";
import { api } from "@/lib/api";
import type { AppSettings } from "@/lib/types";
import { useApiQuery } from "@/lib/use-api-query";
import { ErrorBanner } from "../shared/error-banner";

function SettingRow({ label, value }: { label: string; value: ReactNode }) {
  return (
    <div className="flex items-start justify-between gap-4 border-b border-border/60 py-3 last:border-0">
      <dt className="text-sm text-muted-foreground">{label}</dt>
      <dd className="max-w-[60%] break-words text-right text-sm font-medium">{value}</dd>
    </div>
  );
}

function ConfiguredBadge({ configured }: { configured: boolean }) {
  return (
    <Badge variant={configured ? "success" : "secondary"} className="gap-1.5">
      {configured ? (
        <CheckCircle2 className="h-3 w-3" aria-hidden="true" />
      ) : (
        <CircleSlash className="h-3 w-3" aria-hidden="true" />
      )}
      {configured ? "Configured" : "Not configured"}
    </Badge>
  );
}

function SettingsContent({ settings }: { settings: AppSettings }) {
  return (
    <div className="grid gap-6 lg:grid-cols-2">
      <Card>
        <CardHeader>
          <CardTitle>API</CardTitle>
          <CardDescription>Environment-driven server settings</CardDescription>
        </CardHeader>
        <CardContent>
          <dl>
            <SettingRow label="Host" value={settings.api.host} />
            <SettingRow label="Port" value={settings.api.port} />
            <SettingRow label="Web origin" value={settings.api.webOrigin} />
            <SettingRow label="Log level" value={settings.api.logLevel} />
            <SettingRow label="Node.js" value={settings.nodeVersion} />
          </dl>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Storage</CardTitle>
          <CardDescription>Runtime files live under this directory</CardDescription>
        </CardHeader>
        <CardContent>
          <dl>
            <SettingRow label="Storage root" value={<code>{settings.storage.root}</code>} />
          </dl>
          <p className="mt-3 text-xs text-muted-foreground">
            The database, traces, temporary render files, thumbnails and exports all use paths
            relative to this root. The API never exposes the database URL.
          </p>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Media tooling</CardTitle>
          <CardDescription>FFmpeg configuration for render phases</CardDescription>
        </CardHeader>
        <CardContent>
          <dl>
            <SettingRow
              label="FFmpeg path"
              value={<ConfiguredBadge configured={settings.ffmpeg.pathConfigured} />}
            />
            <SettingRow label="Encoder preference" value={settings.ffmpeg.encoderPreference} />
          </dl>
          <p className="mt-3 text-xs text-muted-foreground">
            Encoder probing is available through <code>pnpm probe:ffmpeg</code>. Actual encoder
            selection is verified in Phase 8.
          </p>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Security</CardTitle>
          <CardDescription>Secrets are server-side only</CardDescription>
        </CardHeader>
        <CardContent>
          <dl>
            <SettingRow
              label="Worker API token"
              value={<ConfiguredBadge configured={settings.worker.tokenConfigured} />}
            />
            <SettingRow
              label="Token encryption key"
              value={
                <ConfiguredBadge configured={settings.security.tokenEncryptionKeyConfigured} />
              }
            />
          </dl>
          <p className="mt-3 text-xs text-muted-foreground">
            Values are never returned to the browser; only their presence is reported.
          </p>
        </CardContent>
      </Card>
    </div>
  );
}

export function SettingsPage() {
  const query = useApiQuery(() => api.settings(), []);

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">Settings</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          Read-only environment view for Phase 1. Editable settings persist in a later phase.
        </p>
      </div>

      {query.error ? <ErrorBanner message={query.error} onRetry={query.reload} /> : null}
      {!query.data && query.loading ? (
        <div className="grid gap-6 lg:grid-cols-2">
          <Skeleton className="h-56" />
          <Skeleton className="h-56" />
        </div>
      ) : null}
      {query.data ? <SettingsContent settings={query.data} /> : null}
    </div>
  );
}
