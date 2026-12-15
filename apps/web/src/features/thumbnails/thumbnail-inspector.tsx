import {
  COUNTRIES,
  THUMBNAIL_FONTS,
  THUMBNAIL_FONT_KEYS,
  THUMBNAIL_TEXT_PRESETS,
  type ThumbnailConfigV1,
  type ThumbnailLayer,
} from "@marble-studio/shared-types";
import { Button } from "@marble-studio/ui";
import {
  ColorField,
  InspectorSection,
  NumberField,
  SelectField,
  SliderField,
  TextAreaField,
  TextField,
  ToggleField,
} from "./thumbnail-fields";

const COUNTRY_OPTIONS = COUNTRIES.map((country) => ({
  value: country.code,
  label: `${country.code} · ${country.name}`,
}));

const FONT_OPTIONS = THUMBNAIL_FONT_KEYS.map((key) => ({
  value: key,
  label: THUMBNAIL_FONTS[key].label,
}));

const WEIGHT_OPTIONS = [100, 200, 300, 400, 500, 600, 700, 800, 900].map((weight) => ({
  value: String(weight),
  label: String(weight),
}));

const SHAPE_OPTIONS = ["rect", "rounded-rect", "circle", "ellipse", "triangle", "line"].map(
  (value) => ({ value, label: value }),
);

const OBSTACLE_OPTIONS = ["bumper", "spinner", "ramp", "block", "ring"].map((value) => ({
  value,
  label: value,
}));

const PATTERN_OPTIONS = ["solid", "split", "swirl", "tricolor"].map((value) => ({
  value,
  label: value,
}));

interface ThumbnailInspectorProps {
  config: ThumbnailConfigV1;
  layer: ThumbnailLayer | null;
  onPatch: (patch: Record<string, unknown>) => void;
}

export function ThumbnailInspector({ config, layer, onPatch }: ThumbnailInspectorProps) {
  if (!layer) {
    return (
      <div className="space-y-3">
        <InspectorSection title="Canvas">
          <div className="grid grid-cols-2 gap-2 text-xs">
            <div>
              <p className="text-muted-foreground">Size</p>
              <p className="font-mono text-foreground">1280 × 720</p>
            </div>
            <div>
              <p className="text-muted-foreground">Layers</p>
              <p className="font-mono text-foreground">{config.layers.length}</p>
            </div>
            <div>
              <p className="text-muted-foreground">Guides</p>
              <p className="font-mono text-foreground">{config.guides.length}</p>
            </div>
          </div>
          <p className="text-xs text-muted-foreground">
            Select a layer on the canvas or in the layer list to edit its properties. Drag on the
            canvas to move, drag corners to resize, and use the arrow keys to nudge by 1 px (Shift
            for 10 px).
          </p>
        </InspectorSection>
      </div>
    );
  }

  const shadow = layer.shadow;
  const glow = layer.glow;

  return (
    <div className="space-y-3" data-testid="thumbnail-inspector">
      <InspectorSection title={`${layer.type} layer`}>
        <TextField
          label="Layer name"
          value={layer.name}
          onChange={(value) => onPatch({ name: value.slice(0, 60) || "Layer" })}
          testId="prop-name"
          maxLength={60}
        />
        <div className="grid grid-cols-2 gap-2">
          <NumberField
            label="X"
            value={layer.x}
            min={-2000}
            max={4000}
            onChange={(value) => onPatch({ x: value })}
            testId="prop-x"
          />
          <NumberField
            label="Y"
            value={layer.y}
            min={-2000}
            max={4000}
            onChange={(value) => onPatch({ y: value })}
            testId="prop-y"
          />
          <NumberField
            label="Width"
            value={layer.width}
            min={1}
            max={4000}
            onChange={(value) => onPatch({ width: value })}
            testId="prop-width"
          />
          <NumberField
            label="Height"
            value={layer.height}
            min={1}
            max={4000}
            onChange={(value) => onPatch({ height: value })}
            testId="prop-height"
          />
        </div>
        <SliderField
          label="Rotation"
          value={layer.rotation}
          min={-180}
          max={180}
          step={1}
          display={`${layer.rotation.toFixed(0)}°`}
          onChange={(value) => onPatch({ rotation: value })}
          testId="prop-rotation"
        />
        <SliderField
          label="Opacity"
          value={layer.opacity}
          min={0}
          max={1}
          step={0.01}
          display={`${Math.round(layer.opacity * 100)}%`}
          onChange={(value) => onPatch({ opacity: value })}
          testId="prop-opacity"
        />
        <div className="flex gap-4">
          <ToggleField
            label="Visible"
            checked={layer.visible}
            onChange={(checked) => onPatch({ visible: checked })}
            testId="prop-visible"
          />
          <ToggleField
            label="Locked"
            checked={layer.locked}
            onChange={(checked) => onPatch({ locked: checked })}
            testId="prop-locked"
          />
        </div>
      </InspectorSection>

      {layer.type === "background" ? (
        <InspectorSection title="Background">
          <SelectField
            label="Style"
            value={layer.style}
            onChange={(value) => onPatch({ style: value })}
            options={[
              { value: "linear", label: "Linear" },
              { value: "radial", label: "Radial" },
            ]}
            testId="prop-bg-style"
          />
          <ColorField
            label="From"
            value={layer.from}
            onChange={(value) => onPatch({ from: value })}
            testId="prop-bg-from"
          />
          <ColorField
            label="To"
            value={layer.to}
            onChange={(value) => onPatch({ to: value })}
            testId="prop-bg-to"
          />
          <SliderField
            label="Angle"
            value={layer.angle}
            min={0}
            max={360}
            step={1}
            display={`${layer.angle}°`}
            onChange={(value) => onPatch({ angle: value })}
            testId="prop-bg-angle"
          />
        </InspectorSection>
      ) : null}

      {layer.type === "image" ? (
        <InspectorSection title="Image">
          <p className="truncate rounded bg-muted/50 px-2 py-1 font-mono text-[11px] text-muted-foreground">
            Asset {layer.assetId}
          </p>
          <SelectField
            label="Fit"
            value={layer.fit}
            onChange={(value) => onPatch({ fit: value })}
            options={[
              { value: "cover", label: "Cover" },
              { value: "contain", label: "Contain" },
              { value: "fill", label: "Fill" },
            ]}
            testId="prop-image-fit"
          />
          <NumberField
            label="Corner radius"
            value={layer.cornerRadius}
            min={0}
            max={2000}
            onChange={(value) => onPatch({ cornerRadius: value })}
            testId="prop-image-radius"
          />
          <TextField
            label="Alt text"
            value={layer.alt}
            maxLength={120}
            onChange={(value) => onPatch({ alt: value })}
            testId="prop-image-alt"
          />
        </InspectorSection>
      ) : null}

      {layer.type === "flag" ? (
        <InspectorSection title="Flag badge">
          <SelectField
            label="Country"
            value={layer.countryCode}
            onChange={(value) => onPatch({ countryCode: value })}
            options={COUNTRY_OPTIONS}
            testId="prop-flag-country"
          />
          <SelectField
            label="Shape"
            value={layer.shape}
            onChange={(value) => onPatch({ shape: value })}
            options={[
              { value: "rect", label: "Rectangle" },
              { value: "rounded", label: "Rounded" },
              { value: "circle", label: "Circle" },
            ]}
            testId="prop-flag-shape"
          />
          <NumberField
            label="Corner radius"
            value={layer.cornerRadius}
            min={0}
            max={1000}
            onChange={(value) => onPatch({ cornerRadius: value })}
            testId="prop-flag-radius"
          />
          <ColorField
            label="Border color"
            value={layer.borderColor}
            onChange={(value) => onPatch({ borderColor: value })}
            testId="prop-flag-border"
          />
          <SliderField
            label="Border width"
            value={layer.borderWidth}
            min={0}
            max={40}
            step={1}
            display={`${layer.borderWidth}px`}
            onChange={(value) => onPatch({ borderWidth: value })}
            testId="prop-flag-border-width"
          />
        </InspectorSection>
      ) : null}

      {layer.type === "marble" ? (
        <InspectorSection title="Marble cutout">
          <SelectField
            label="Country"
            value={layer.countryCode}
            onChange={(value) => onPatch({ countryCode: value })}
            options={COUNTRY_OPTIONS}
            testId="prop-marble-country"
          />
          <SelectField
            label="Pattern"
            value={layer.pattern}
            onChange={(value) => onPatch({ pattern: value })}
            options={PATTERN_OPTIONS}
            testId="prop-marble-pattern"
          />
          <ColorField
            label="Primary"
            value={layer.colorPrimary}
            onChange={(value) => onPatch({ colorPrimary: value })}
            testId="prop-marble-primary"
          />
          <ColorField
            label="Secondary"
            value={layer.colorSecondary}
            onChange={(value) => onPatch({ colorSecondary: value })}
            testId="prop-marble-secondary"
          />
          <ColorField
            label="Tertiary"
            value={layer.colorTertiary}
            onChange={(value) => onPatch({ colorTertiary: value })}
            testId="prop-marble-tertiary"
          />
          <SliderField
            label="Shine"
            value={layer.shine}
            min={0}
            max={1}
            step={0.05}
            display={`${Math.round(layer.shine * 100)}%`}
            onChange={(value) => onPatch({ shine: value })}
            testId="prop-marble-shine"
          />
        </InspectorSection>
      ) : null}

      {layer.type === "obstacle" ? (
        <InspectorSection title="Obstacle element">
          <SelectField
            label="Kind"
            value={layer.kind}
            onChange={(value) => onPatch({ kind: value })}
            options={OBSTACLE_OPTIONS}
            testId="prop-obstacle-kind"
          />
          <ColorField
            label="Fill"
            value={layer.fill}
            onChange={(value) => onPatch({ fill: value })}
            testId="prop-obstacle-fill"
          />
          <ColorField
            label="Accent"
            value={layer.accent}
            onChange={(value) => onPatch({ accent: value })}
            testId="prop-obstacle-accent"
          />
          <ColorField
            label="Stroke color"
            value={layer.strokeColor}
            onChange={(value) => onPatch({ strokeColor: value })}
            testId="prop-obstacle-stroke"
          />
          <SliderField
            label="Stroke width"
            value={layer.strokeWidth}
            min={0}
            max={40}
            step={1}
            display={`${layer.strokeWidth}px`}
            onChange={(value) => onPatch({ strokeWidth: value })}
            testId="prop-obstacle-stroke-width"
          />
        </InspectorSection>
      ) : null}

      {layer.type === "text" ? (
        <InspectorSection title="Typography">
          <div className="flex flex-wrap gap-1.5">
            {THUMBNAIL_TEXT_PRESETS.map((preset) => (
              <Button
                key={preset.key}
                size="sm"
                variant="outline"
                data-testid={`text-preset-${preset.key}`}
                onClick={() =>
                  onPatch({
                    fontKey: preset.fontKey,
                    fontSize: preset.fontSize,
                    fontWeight: preset.fontWeight,
                    letterSpacing: preset.letterSpacing,
                    lineHeight: preset.lineHeight,
                    uppercase: preset.uppercase,
                    color: preset.color,
                    shadow: preset.shadow,
                    glow: preset.glow,
                  })
                }
              >
                {preset.label}
              </Button>
            ))}
          </div>
          <TextAreaField
            label="Text"
            value={layer.text}
            maxLength={240}
            onChange={(value) => onPatch({ text: value || " " })}
            testId="prop-text"
          />
          <SelectField
            label="Font"
            value={layer.fontKey}
            onChange={(value) => onPatch({ fontKey: value })}
            options={FONT_OPTIONS}
            testId="prop-fontKey"
          />
          <div className="grid grid-cols-2 gap-2">
            <NumberField
              label="Font size"
              value={layer.fontSize}
              min={8}
              max={400}
              onChange={(value) => onPatch({ fontSize: value })}
              testId="prop-fontSize"
            />
            <SelectField
              label="Weight"
              value={String(layer.fontWeight)}
              onChange={(value) => onPatch({ fontWeight: Number(value) })}
              options={WEIGHT_OPTIONS}
              testId="prop-fontWeight"
            />
          </div>
          <ColorField
            label="Color"
            value={layer.color}
            onChange={(value) => onPatch({ color: value })}
            testId="prop-color"
          />
          <div className="grid grid-cols-2 gap-2">
            <SelectField
              label="Align"
              value={layer.align}
              onChange={(value) => onPatch({ align: value })}
              options={[
                { value: "left", label: "Left" },
                { value: "center", label: "Center" },
                { value: "right", label: "Right" },
              ]}
              testId="prop-align"
            />
            <SelectField
              label="Vertical"
              value={layer.verticalAlign}
              onChange={(value) => onPatch({ verticalAlign: value })}
              options={[
                { value: "top", label: "Top" },
                { value: "middle", label: "Middle" },
                { value: "bottom", label: "Bottom" },
              ]}
              testId="prop-verticalAlign"
            />
          </div>
          <div className="grid grid-cols-2 gap-2">
            <NumberField
              label="Line height"
              value={layer.lineHeight}
              min={0.7}
              max={2}
              step={0.05}
              onChange={(value) => onPatch({ lineHeight: value })}
              testId="prop-lineHeight"
            />
            <NumberField
              label="Letter spacing"
              value={layer.letterSpacing}
              min={-20}
              max={80}
              step={0.5}
              onChange={(value) => onPatch({ letterSpacing: value })}
              testId="prop-letterSpacing"
            />
          </div>
          <ToggleField
            label="Uppercase"
            checked={layer.uppercase}
            onChange={(checked) => onPatch({ uppercase: checked })}
            testId="prop-uppercase"
          />
          <div className="grid grid-cols-2 items-end gap-2">
            <ColorField
              label="Stroke color"
              value={layer.strokeColor}
              onChange={(value) => onPatch({ strokeColor: value })}
              testId="prop-text-stroke"
            />
            <NumberField
              label="Stroke width"
              value={layer.strokeWidth}
              min={0}
              max={40}
              onChange={(value) => onPatch({ strokeWidth: value })}
              testId="prop-text-stroke-width"
            />
          </div>
        </InspectorSection>
      ) : null}

      {layer.type === "shape" ? (
        <InspectorSection title="Shape">
          <SelectField
            label="Shape"
            value={layer.shape}
            onChange={(value) => onPatch({ shape: value })}
            options={SHAPE_OPTIONS}
            testId="prop-shape"
          />
          <div className="flex items-center justify-between">
            <ToggleField
              label="Fill"
              checked={layer.fill !== null}
              onChange={(checked) => onPatch({ fill: checked ? "#f59e0b" : null })}
              testId="prop-shape-fill-enabled"
            />
          </div>
          {layer.fill !== null ? (
            <ColorField
              label="Fill color"
              value={layer.fill}
              onChange={(value) => onPatch({ fill: value })}
              testId="prop-shape-fill"
            />
          ) : null}
          <ColorField
            label="Stroke color"
            value={layer.strokeColor}
            onChange={(value) => onPatch({ strokeColor: value })}
            testId="prop-shape-stroke"
          />
          <SliderField
            label="Stroke width"
            value={layer.strokeWidth}
            min={0}
            max={40}
            step={1}
            display={`${layer.strokeWidth}px`}
            onChange={(value) => onPatch({ strokeWidth: value })}
            testId="prop-shape-stroke-width"
          />
          <SliderField
            label="Corner radius"
            value={layer.cornerRadius}
            min={0}
            max={Math.floor(Math.min(layer.width, layer.height) / 2)}
            step={1}
            display={`${layer.cornerRadius}px`}
            onChange={(value) => onPatch({ cornerRadius: value })}
            testId="prop-shape-radius"
          />
        </InspectorSection>
      ) : null}

      {layer.type === "winner" ? (
        <InspectorSection title="Winner emphasis">
          <SelectField
            label="Country"
            value={layer.countryCode}
            onChange={(value) => onPatch({ countryCode: value })}
            options={COUNTRY_OPTIONS}
            testId="prop-winner-country"
          />
          <TextField
            label="Title"
            value={layer.title}
            maxLength={60}
            onChange={(value) => onPatch({ title: value || "WINNER" })}
            testId="prop-winner-title"
          />
          <TextField
            label="Subtitle"
            value={layer.subtitle}
            maxLength={80}
            onChange={(value) => onPatch({ subtitle: value })}
            testId="prop-winner-subtitle"
          />
          <ColorField
            label="Accent"
            value={layer.accent}
            onChange={(value) => onPatch({ accent: value })}
            testId="prop-winner-accent"
          />
          <ColorField
            label="Accent secondary"
            value={layer.accentSecondary}
            onChange={(value) => onPatch({ accentSecondary: value })}
            testId="prop-winner-accent-secondary"
          />
          <div className="flex gap-4">
            <ToggleField
              label="Crown"
              checked={layer.showCrown}
              onChange={(checked) => onPatch({ showCrown: checked })}
              testId="prop-winner-crown"
            />
            <ToggleField
              label="Flag"
              checked={layer.showFlag}
              onChange={(checked) => onPatch({ showFlag: checked })}
              testId="prop-winner-flag"
            />
          </div>
        </InspectorSection>
      ) : null}

      <InspectorSection title="Shadow">
        {shadow ? (
          <div className="space-y-2">
            <div className="grid grid-cols-3 gap-2">
              <NumberField
                label="Blur"
                value={shadow.blur}
                min={0}
                max={100}
                onChange={(value) => onPatch({ shadow: { ...shadow, blur: value } })}
                testId="prop-shadow-blur"
              />
              <NumberField
                label="Offset X"
                value={shadow.offsetX}
                min={-120}
                max={120}
                onChange={(value) => onPatch({ shadow: { ...shadow, offsetX: value } })}
                testId="prop-shadow-x"
              />
              <NumberField
                label="Offset Y"
                value={shadow.offsetY}
                min={-120}
                max={120}
                onChange={(value) => onPatch({ shadow: { ...shadow, offsetY: value } })}
                testId="prop-shadow-y"
              />
            </div>
            <ColorField
              label="Shadow color"
              value={shadow.color}
              onChange={(value) => onPatch({ shadow: { ...shadow, color: value } })}
              testId="prop-shadow-color"
            />
            <Button
              size="sm"
              variant="outline"
              data-testid="prop-shadow-remove"
              onClick={() => onPatch({ shadow: null })}
            >
              Remove shadow
            </Button>
          </div>
        ) : (
          <Button
            size="sm"
            variant="outline"
            data-testid="prop-shadow-add"
            onClick={() =>
              onPatch({ shadow: { blur: 12, offsetX: 0, offsetY: 6, color: "#000000aa" } })
            }
          >
            Add shadow
          </Button>
        )}
      </InspectorSection>

      <InspectorSection title="Glow">
        {glow ? (
          <div className="space-y-2">
            <NumberField
              label="Blur"
              value={glow.blur}
              min={0}
              max={100}
              onChange={(value) => onPatch({ glow: { ...glow, blur: value } })}
              testId="prop-glow-blur"
            />
            <ColorField
              label="Glow color"
              value={glow.color}
              onChange={(value) => onPatch({ glow: { ...glow, color: value } })}
              testId="prop-glow-color"
            />
            <Button
              size="sm"
              variant="outline"
              data-testid="prop-glow-remove"
              onClick={() => onPatch({ glow: null })}
            >
              Remove glow
            </Button>
          </div>
        ) : (
          <Button
            size="sm"
            variant="outline"
            data-testid="prop-glow-add"
            onClick={() => onPatch({ glow: { blur: 24, color: "#38bdf8aa" } })}
          >
            Add glow
          </Button>
        )}
      </InspectorSection>
    </div>
  );
}
