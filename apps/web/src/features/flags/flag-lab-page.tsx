import {
  Badge,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  Skeleton,
} from "@marble-studio/ui";
import {
  COUNTRIES,
  COUNTRY_REGION_LABELS,
  COUNTRY_REGION_ORDER,
  type CountryRegion,
  defaultMarbleColors,
  listCountries,
  type MarbleMaterial,
} from "@marble-studio/shared-types";
import { MARBLE_MATERIAL_ORDER, MARBLE_MATERIAL_PRESETS } from "@marble-studio/three-engine";
import { FlipHorizontal2, Layers, RotateCw, ScanEye } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { FlagLabScene, type FlagLabStats } from "@/engine/flag-lab-scene";
import { ErrorBanner } from "../shared/error-banner";

type RegionFilter = CountryRegion | "ALL";

interface FlagLabHook {
  ready: boolean;
  countries: number;
  atlases: number;
  texturesLoaded: number;
  renderer: string;
  preset: string;
  region: string;
  focus: string;
}

declare global {
  interface Window {
    __flagLab?: FlagLabHook;
  }
}

function Stat({ label, value, testId }: { label: string; value: string; testId?: string }) {
  return (
    <div className="rounded-lg border border-border/70 bg-background/40 px-3 py-2">
      <p className="text-[11px] uppercase tracking-wide text-muted-foreground">{label}</p>
      <p data-testid={testId} className="mt-0.5 truncate font-mono text-sm font-medium">
        {value}
      </p>
    </div>
  );
}

export function FlagLabPage() {
  const galleryRef = useRef<HTMLCanvasElement | null>(null);
  const focusRef = useRef<HTMLCanvasElement | null>(null);
  const sceneRef = useRef<FlagLabScene | null>(null);
  const [status, setStatus] = useState<"loading" | "ready" | "error">("loading");
  const [error, setError] = useState<string | null>(null);
  const [stats, setStats] = useState<FlagLabStats | null>(null);
  const [preset, setPreset] = useState<MarbleMaterial>("glass");
  const [region, setRegion] = useState<RegionFilter>("ALL");
  const [focusCode, setFocusCode] = useState("US");
  const [spinning, setSpinning] = useState(false);
  const [showAtlas, setShowAtlas] = useState(false);
  const [atlasPreviews, setAtlasPreviews] = useState<{ index: number; dataUrl: string }[]>([]);

  useEffect(() => {
    const galleryCanvas = galleryRef.current;
    const focusCanvas = focusRef.current;
    if (!galleryCanvas || !focusCanvas) {
      return;
    }

    let cancelled = false;
    const scene = new FlagLabScene({ galleryCanvas, focusCanvas });
    sceneRef.current = scene;
    setStatus("loading");
    setError(null);

    scene
      .load()
      .then(() => {
        if (cancelled) {
          scene.dispose();
          return;
        }
        setStats(scene.stats());
        setAtlasPreviews(scene.atlasPreviews());
        setStatus("ready");
      })
      .catch((reason: unknown) => {
        if (cancelled) {
          return;
        }
        setError(reason instanceof Error ? reason.message : "The flag atlas could not be built");
        setStatus("error");
      });

    return () => {
      cancelled = true;
      scene.dispose();
      sceneRef.current = null;
      window.__flagLab = undefined;
    };
  }, []);

  useEffect(() => {
    sceneRef.current?.setPreset(preset);
    if (status === "ready") {
      setStats(sceneRef.current?.stats() ?? null);
    }
  }, [preset, status]);

  useEffect(() => {
    sceneRef.current?.setRegion(region);
    if (status === "ready") {
      setStats(sceneRef.current?.stats() ?? null);
    }
  }, [region, status]);

  useEffect(() => {
    sceneRef.current?.setFocus(focusCode);
  }, [focusCode]);

  useEffect(() => {
    sceneRef.current?.setSpinning(spinning);
  }, [spinning]);

  useEffect(() => {
    const focus = COUNTRIES.find((country) => country.code === focusCode);
    window.__flagLab = {
      ready: status === "ready",
      countries: COUNTRIES.length,
      atlases: stats?.atlases ?? 0,
      texturesLoaded: stats?.texturesLoaded ?? 0,
      renderer: stats?.diagnostics.rendererString ?? "loading",
      preset,
      region,
      focus: focus?.code ?? focusCode,
    };
  }, [status, stats, preset, region, focusCode]);

  const focusCountry = COUNTRIES.find((country) => country.code === focusCode) ?? COUNTRIES[0];
  const secondary = focusCountry ? defaultMarbleColors(focusCountry.code).secondary : "#000000";
  const missing = stats ? Math.max(0, COUNTRIES.length - stats.texturesLoaded) : 0;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <div className="flex flex-wrap items-center gap-3">
            <h1 className="text-2xl font-semibold tracking-tight">Flag Lab</h1>
            <Badge variant="default">Phase 3</Badge>
          </div>
          <p className="mt-1 max-w-3xl text-sm text-muted-foreground">
            Every catalog country rendered on a marble from the 2048×1152 flag atlas. Use the
            orientation check to compare a source PNG with its sphere band; the transparent
            &ldquo;contain&rdquo; bars become the secondary color instead of stretching the flag.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Badge
            variant={
              status === "error" ? "destructive" : status === "ready" ? "success" : "secondary"
            }
          >
            {status === "loading"
              ? "Building atlas…"
              : status === "error"
                ? "Atlas failed"
                : "Atlas ready"}
          </Badge>
          <Badge variant="outline">
            {stats?.diagnostics.webglVersion === 2 ? "WebGL2" : "WebGL"}
          </Badge>
        </div>
      </div>

      {error ? <ErrorBanner title="Flag atlas unavailable" message={error} /> : null}

      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <Stat
          label="Textures"
          value={stats ? `${stats.texturesLoaded}/${COUNTRIES.length}` : "—"}
          testId="flag-lab-status"
        />
        <Stat label="Atlases" value={stats ? `${stats.atlases}` : "—"} testId="flag-lab-atlases" />
        <Stat label="Missing" value={stats ? `${missing}` : "—"} testId="flag-lab-missing" />
        <Stat
          label="Marble batches"
          value={stats ? `${stats.drawCalls} draw calls` : "—"}
          testId="flag-lab-drawcalls"
        />
      </div>

      <Card>
        <CardHeader className="gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <CardTitle>Orientation grid</CardTitle>
            <CardDescription>
              {region === "ALL"
                ? `All ${COUNTRIES.length} countries in atlas order. Every band faces the camera.`
                : `${listCountries(region).length} countries in ${COUNTRY_REGION_LABELS[region]}.`}
            </CardDescription>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <div
              className="flex rounded-lg border border-border p-1"
              role="group"
              aria-label="Material preset"
            >
              {MARBLE_MATERIAL_ORDER.map((material) => (
                <Button
                  key={material}
                  variant={preset === material ? "default" : "ghost"}
                  size="sm"
                  aria-pressed={preset === material}
                  onClick={() => setPreset(material)}
                >
                  {MARBLE_MATERIAL_PRESETS[material].label}
                </Button>
              ))}
            </div>
            <label className="flex items-center gap-2 text-sm text-muted-foreground">
              <span className="sr-only">Region</span>
              <select
                className="h-9 rounded-md border border-input bg-background px-3 text-sm text-foreground"
                value={region}
                onChange={(event) => setRegion(event.target.value as RegionFilter)}
                aria-label="Region filter"
              >
                <option value="ALL">All regions</option>
                {COUNTRY_REGION_ORDER.map((item) => (
                  <option key={item} value={item}>
                    {COUNTRY_REGION_LABELS[item]} ({listCountries(item).length})
                  </option>
                ))}
              </select>
            </label>
            <Button
              variant={spinning ? "default" : "outline"}
              size="sm"
              aria-pressed={spinning}
              onClick={() => setSpinning((value) => !value)}
            >
              <RotateCw className="h-4 w-4" aria-hidden="true" />
              Spin
            </Button>
          </div>
        </CardHeader>
        <CardContent>
          {status === "loading" ? <Skeleton className="aspect-video w-full" /> : null}
          <canvas
            ref={galleryRef}
            width={1280}
            height={720}
            data-testid="flag-lab-canvas"
            aria-label="Flag marble orientation grid"
            className={
              status === "loading"
                ? "hidden"
                : "block h-auto w-full rounded-lg border border-border"
            }
          />
          <p className="mt-3 flex items-center gap-2 text-xs text-muted-foreground">
            <ScanEye className="h-3.5 w-3.5" aria-hidden="true" />
            Each marble shows the flag band centered on the front; poles and the rest of the
            longitude use the country&apos;s deterministic secondary color.
          </p>
        </CardContent>
      </Card>

      <div className="grid gap-6 xl:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <Card>
          <CardHeader>
            <CardTitle>Orientation check</CardTitle>
            <CardDescription>
              The source PNG and the marble band must agree: top stays top, left stays left, and
              bars outside the artwork become the secondary color.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="flex flex-wrap items-center gap-2">
              <label className="text-sm text-muted-foreground" htmlFor="flag-focus">
                Country
              </label>
              <select
                id="flag-focus"
                className="h-9 max-w-[16rem] flex-1 rounded-md border border-input bg-background px-3 text-sm text-foreground"
                value={focusCode}
                onChange={(event) => setFocusCode(event.target.value)}
              >
                {COUNTRY_REGION_ORDER.map((item) => (
                  <optgroup key={item} label={COUNTRY_REGION_LABELS[item]}>
                    {listCountries(item).map((country) => (
                      <option key={country.code} value={country.code}>
                        {country.name} ({country.code})
                      </option>
                    ))}
                  </optgroup>
                ))}
              </select>
              <Badge variant="outline">aspect {focusCountry?.aspect.toFixed(3) ?? "—"}</Badge>
              <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
                secondary
                <span
                  className="inline-block h-3.5 w-3.5 rounded-full border border-border"
                  style={{ backgroundColor: secondary }}
                />
                <code>{secondary}</code>
              </span>
            </div>

            {focusCountry ? (
              <div className="grid gap-4 sm:grid-cols-2">
                <div className="space-y-2">
                  <p className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
                    <FlipHorizontal2 className="h-3.5 w-3.5" aria-hidden="true" />
                    Source PNG · 512×288
                  </p>
                  <div className="rounded-lg border border-border bg-[repeating-conic-gradient(#1a2233_0%_25%,#10192b_0%_50%)] bg-[length:16px_16px] p-2">
                    <img
                      src={focusCountry.flag}
                      alt={`${focusCountry.name} flag source`}
                      width={512}
                      height={288}
                      className="h-auto w-full"
                    />
                  </div>
                  <p className="text-xs text-muted-foreground">
                    {focusCountry.name} · {focusCountry.code}
                  </p>
                </div>
                <div className="space-y-2">
                  <p className="text-xs font-medium text-muted-foreground">Marble band</p>
                  <canvas
                    ref={focusRef}
                    width={640}
                    height={360}
                    data-testid="flag-lab-focus"
                    aria-label={`${focusCountry.name} marble preview`}
                    className="block h-auto w-full rounded-lg border border-border"
                  />
                  <p className="text-xs text-muted-foreground">
                    Same preset: {MARBLE_MATERIAL_PRESETS[preset].label.toLowerCase()}.
                    {spinning ? " Rotating." : " Static front view."}
                  </p>
                </div>
              </div>
            ) : null}
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="flex-row items-center justify-between gap-3">
            <div>
              <CardTitle>Packed atlases</CardTitle>
              <CardDescription>8×8 cells, 256×144, 2 px gutter.</CardDescription>
            </div>
            <Button variant="outline" size="sm" onClick={() => setShowAtlas((value) => !value)}>
              <Layers className="h-4 w-4" aria-hidden="true" />
              {showAtlas ? "Hide" : "Show"}
            </Button>
          </CardHeader>
          <CardContent className="space-y-3">
            {showAtlas && atlasPreviews.length > 0 ? (
              atlasPreviews.map((preview) => (
                <figure key={preview.index} className="space-y-1">
                  <img
                    src={preview.dataUrl}
                    alt={`Flag atlas ${preview.index}`}
                    className="w-full rounded border border-border"
                  />
                  <figcaption className="text-xs text-muted-foreground">
                    Atlas {preview.index} · slots {preview.index * 64}–{preview.index * 64 + 63}
                  </figcaption>
                </figure>
              ))
            ) : showAtlas ? (
              <p className="text-sm text-muted-foreground">Atlases are still building.</p>
            ) : (
              <p className="text-sm text-muted-foreground">
                The atlas is a render-time structure; it is not written to disk or stored with a
                race.
              </p>
            )}
          </CardContent>
        </Card>
      </div>

      <p className="text-xs text-muted-foreground">
        Textures: {COUNTRIES.length} country flags, 512×288 source, {stats?.atlases ?? 0} atlases.
        Renderer:{" "}
        <span className="font-mono" title={stats?.diagnostics.rendererString}>
          {(stats?.diagnostics.rendererString ?? "unavailable").slice(0, 96)}
        </span>
        . Atlas assignment uses catalog order here; races use <code>seedIndex</code> order.
      </p>
    </div>
  );
}
