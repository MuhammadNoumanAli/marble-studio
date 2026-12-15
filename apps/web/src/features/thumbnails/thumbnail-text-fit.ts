export interface FittedTextBlock {
  fontSize: number;
  lines: string[];
}

export interface FitWrappedTextOptions {
  fontSize: number;
  lineHeight: number;
  maxHeight: number;
  minFontSize?: number;
  wrap: (fontSize: number) => string[];
}

/**
 * Reduces the font size until the wrapped lines fit inside the layer height.
 * Text that already fits keeps its configured size, so existing compositions
 * render unchanged. Returns the chosen size together with its wrapped lines.
 */
export function fitWrappedTextBlock(options: FitWrappedTextOptions): FittedTextBlock {
  const minFontSize = Math.min(options.fontSize, options.minFontSize ?? 8);
  let fontSize = options.fontSize;
  let lines = options.wrap(fontSize);
  while (
    fontSize > minFontSize &&
    lines.length * fontSize * options.lineHeight > options.maxHeight
  ) {
    fontSize -= 1;
    lines = options.wrap(fontSize);
  }
  return { fontSize, lines };
}
