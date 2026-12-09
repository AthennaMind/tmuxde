import { toHex } from "@/shared/color";
import type { CompiledScheme } from "@/features/theming/compileTheme";
import { isTmuxdeThemeId } from "@/features/theming/builtinThemes";

/**
 * How diagrams look: the scheme, and theme variables from the app theme.
 *
 * The tmuxde themes keep Mermaid's own `dark` and `default` looks, so the
 * default look stays as it was. Any other theme draws on Mermaid's `base`
 * theme with variables from its compiled tokens, as `#rrggbb`.
 */
export interface MermaidLook {
  scheme: "light" | "dark";
  /** Variables for Mermaid's `base` theme. Missing for Mermaid's own look. */
  variables?: Readonly<Record<string, string | boolean>>;
}

/** The diagram look for a compiled theme. */
export function mermaidLook(compiled: CompiledScheme): MermaidLook {
  const scheme = compiled.scheme;
  if (isTmuxdeThemeId(compiled.themeId)) return { scheme };
  const hex = (key: string): string => {
    const value = compiled.colors[key];
    return value ? toHex(value) : "#000000";
  };
  return {
    scheme,
    variables: {
      darkMode: scheme === "dark",
      background: hex("surface.sunken"),
      mainBkg: hex("surface.panel"),
      primaryColor: hex("surface.panel"),
      primaryTextColor: hex("text"),
      primaryBorderColor: hex("line.strong"),
      secondaryColor: hex("surface.raised"),
      secondaryTextColor: hex("text"),
      secondaryBorderColor: hex("line"),
      tertiaryColor: hex("surface.sunken"),
      tertiaryTextColor: hex("text"),
      tertiaryBorderColor: hex("line"),
      nodeBorder: hex("line.strong"),
      clusterBkg: hex("surface.raised"),
      clusterBorder: hex("line"),
      lineColor: hex("text.muted"),
      textColor: hex("text"),
      titleColor: hex("text.strong"),
      edgeLabelBackground: hex("surface.sunken"),
      noteBkgColor: hex("surface.raised"),
      noteTextColor: hex("text"),
      noteBorderColor: hex("brand"),
      actorBkg: hex("surface.panel"),
      actorBorder: hex("line.strong"),
      actorTextColor: hex("text"),
      actorLineColor: hex("text.muted"),
      signalColor: hex("text"),
      signalTextColor: hex("text"),
      labelBoxBkgColor: hex("surface.panel"),
      labelBoxBorderColor: hex("line.strong"),
      labelTextColor: hex("text"),
      activationBkgColor: hex("surface.hover"),
      activationBorderColor: hex("line.strong"),
      errorBkgColor: hex("signal.failed.surface"),
      errorTextColor: hex("signal.failed"),
    },
  };
}

/**
 * A key that changes whenever the rendered diagram would. The look holds
 * every value that reaches Mermaid, so a compile that changes none of them
 * keeps the key.
 */
export function mermaidLookKey(look: MermaidLook): string {
  return JSON.stringify([look.scheme, look.variables ?? null]);
}

/** Thrown for a render whose caller left before its turn came. */
export class MermaidRenderCancelled extends Error {
  constructor() {
    super("Mermaid render cancelled");
    this.name = "MermaidRenderCancelled";
  }
}

let queue: Promise<unknown> = Promise.resolve();
let nextId = 0;

/**
 * Serialize configuration and rendering because Mermaid shares global state.
 * `isCancelled` is asked when the render's turn comes. A caller that left by
 * then gets `MermaidRenderCancelled` and Mermaid does no work for it.
 */
export function renderMermaid(source: string, look: MermaidLook, isCancelled?: () => boolean) {
  const render = queue.then(async () => {
    if (isCancelled?.()) throw new MermaidRenderCancelled();
    const { default: mermaid } = await import("mermaid");
    if (isCancelled?.()) throw new MermaidRenderCancelled();
    mermaid.initialize({
      startOnLoad: false,
      securityLevel: "strict",
      suppressErrorRendering: true,
      // Each call starts from Mermaid's defaults, so no variables linger.
      ...(look.variables
        ? { theme: "base" as const, themeVariables: { ...look.variables } }
        : { theme: look.scheme === "dark" ? ("dark" as const) : ("default" as const) }),
      htmlLabels: false,
      // Diagram directives cannot relax safety or inject custom CSS.
      secure: [
        "secure",
        "securityLevel",
        "startOnLoad",
        "maxTextSize",
        "maxEdges",
        "suppressErrorRendering",
        "dompurifyConfig",
        "theme",
        "themeCSS",
        "themeVariables",
        "fontFamily",
        "htmlLabels",
        "flowchart",
      ],
      flowchart: { htmlLabels: false },
    });
    const container = document.createElement("div");
    container.style.cssText = "position:fixed;left:-100000px;top:0;visibility:hidden";
    container.setAttribute("aria-hidden", "true");
    document.body.append(container);
    try {
      const { svg } = await mermaid.render(`markdown-mermaid-${++nextId}`, source, container);
      // SVG images cannot run scripts, load external assets or style app UI.
      return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
    } finally {
      container.remove();
    }
  });
  // Failed diagrams must not block later renders.
  queue = render.catch(() => {});
  return render;
}
