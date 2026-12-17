import {
  computeMascotState,
  createTemporaryReaction,
  shouldReplaceReaction,
  type MascotEvent,
  type MascotPresentation,
  type MascotState,
  type MascotStateInput,
  type TemporaryReaction,
} from "./mascot-state";

export const MASCOT_SPRITE_INNER_HTML = `
  <path
    class="guardian-body"
    d="M5 1h6v1h2v2h2v8h-2v2h-2v1H5v-1H3v-2H1V4h2V2h2z"
  />
  <path class="guardian-mark" d="M7 1h2v2H7zM2 5h2v2H2zM12 5h2v2h-2z" />
  <g class="face face-idle">
    <path class="face-light" d="M4 5h8v6H4z" />
    <path class="face-dark eyes" d="M5 7h2v2H5zM9 7h2v2H9z" />
    <path class="face-dark blink-eyes" d="M5 8h2v1H5zM9 8h2v1H9z" />
    <path class="face-dark" d="M7 10h2v1H7z" />
  </g>
  <g class="face face-focused">
    <path class="face-light" d="M4 5h8v6H4z" />
    <path class="face-dark" d="M5 7h2v2H5zM9 7h2v2H9zM6 10h4v1H6z" />
    <path class="face-mark" d="M2 2h2v1H2zM12 2h2v1h-2z" />
  </g>
  <g class="face face-encouraging">
    <path class="face-light" d="M4 5h8v6H4z" />
    <path class="face-dark" d="M5 6h2v2H5zM9 6h2v2H9zM6 9h4v1H6zM7 10h2v1H7z" />
    <path class="face-mark" d="M2 3h1v2H2zM13 3h1v2h-1zM7 0h2v1H7z" />
  </g>
  <g class="face face-happy">
    <path class="face-light" d="M4 5h8v6H4z" />
    <path class="face-dark" d="M5 7h1v1H5zM6 6h1v1H6zM9 7h1v1H9zM10 6h1v1h-1zM6 9h4v1H6zM7 10h2v1H7z" />
    <path class="face-mark" d="M1 2h2v1H1zM13 2h2v1h-2zM7 0h2v1H7z" />
  </g>
  <g class="face face-celebrating">
    <path class="face-light" d="M4 5h8v6H4z" />
    <path class="face-dark" d="M5 7h2v2H5zM9 7h2v2H9zM6 10h4v1H6z" />
    <path class="face-mark sparkles" d="M7 0h2v2H7zM1 1h2v2H1zM13 1h2v2h-2zM2 13h2v2H2zM12 13h2v2h-2z" />
  </g>
  <g class="face face-concerned">
    <path class="face-light" d="M4 5h8v6H4z" />
    <path class="face-dark" d="m5 7 1-1 1 1-1 1zM9 7l1-1 1 1-1 1zM7 10h2v1H7z" />
    <path class="face-mark" d="M2 12h2v2H2zM12 12h2v2h-2z" />
  </g>
  <g class="face face-disappointed">
    <path class="face-light" d="M4 5h8v6H4z" />
    <path class="face-dark" d="M5 8h2v1H5zM9 8h2v1H9zM6 10h4v1H6zM5 11h1v1H5zM10 11h1v1h-1z" />
    <path class="face-mark" d="M1 11h1v2H1zM14 11h1v2h-1z" />
  </g>
  <g class="face face-sleeping">
    <path class="face-light" d="M4 5h8v6H4z" />
    <path class="face-dark" d="M5 8h2v1H5zM9 8h2v1H9zM7 10h2v1H7z" />
    <path class="face-mark sleep-z" d="M12 1h3v1h-1v1h-1v1h2v1h-3V4h1V3h1V2h-2z" />
  </g>
`;

export interface MascotController {
  readonly element: SVGElement;
  getState(): MascotState;
  getPresentation(): MascotPresentation;
  update(input: MascotStateInput): MascotPresentation;
  triggerReaction(event: MascotEvent, baseInput: MascotStateInput): MascotPresentation;
  reset(): void;
  destroy(): void;
}

export interface CreateMascotOptions {
  svg: SVGElement;
  statusLabel: HTMLElement;
  statusStrip?: HTMLElement | null;
  now?: () => number;
  setTimer?: typeof setTimeout;
  clearTimer?: typeof clearTimeout;
}

export function createMascot(options: CreateMascotOptions): MascotController {
  const { svg, statusLabel, statusStrip } = options;
  const now = options.now ?? Date.now;
  const setTimer = options.setTimer ?? globalThis.setTimeout.bind(globalThis);
  const clearTimer = options.clearTimer ?? globalThis.clearTimeout.bind(globalThis);

  if (!svg.querySelector(".face-celebrating")) {
    svg.innerHTML = MASCOT_SPRITE_INNER_HTML;
  }

  let activeReaction: TemporaryReaction | null = null;
  let lastInput: MascotStateInput | null = null;
  let reactionTimer: ReturnType<typeof setTimeout> | null = null;
  let currentPresentation: MascotPresentation = {
    state: "idle",
    label: "READY",
    ariaLabel: "Idle guardian",
    isTemporary: false,
  };

  function clearReactionTimer(): void {
    if (reactionTimer !== null) {
      clearTimer(reactionTimer);
      reactionTimer = null;
    }
  }

  function applyPresentation(presentation: MascotPresentation): MascotPresentation {
    currentPresentation = presentation;
    svg.dataset.state = presentation.state;
    svg.setAttribute("aria-label", presentation.ariaLabel);
    statusLabel.textContent = presentation.label;
    if (statusStrip) {
      statusStrip.dataset.state = presentation.state;
    }
    return presentation;
  }

  function scheduleReactionExpiry(reaction: TemporaryReaction): void {
    clearReactionTimer();
    const delayMs = Math.max(0, reaction.until - now());
    reactionTimer = setTimer(() => {
      reactionTimer = null;
      if (activeReaction === reaction) {
        activeReaction = null;
        if (lastInput) {
          applyPresentation(
            computeMascotState({
              ...lastInput,
              now: now(),
              temporaryReaction: null,
            }),
          );
        }
      }
    }, delayMs);
  }

  function update(input: MascotStateInput): MascotPresentation {
    const currentTime = input.now ?? now();
    lastInput = input;

    if (activeReaction && currentTime >= activeReaction.until) {
      activeReaction = null;
      clearReactionTimer();
    }

    const presentation = computeMascotState({
      ...input,
      now: currentTime,
      temporaryReaction: activeReaction,
    });
    return applyPresentation(presentation);
  }

  function triggerReaction(
    event: MascotEvent,
    baseInput: MascotStateInput,
  ): MascotPresentation {
    const currentTime = baseInput.now ?? now();
    lastInput = baseInput;

    const candidate = createTemporaryReaction(event, currentTime);
    if (shouldReplaceReaction(activeReaction, candidate, currentTime)) {
      activeReaction = candidate;
      if (activeReaction) {
        scheduleReactionExpiry(activeReaction);
      }
    }

    const presentation = computeMascotState({
      ...baseInput,
      now: currentTime,
      temporaryReaction: activeReaction,
    });
    return applyPresentation(presentation);
  }

  function reset(): void {
    clearReactionTimer();
    activeReaction = null;
  }

  function destroy(): void {
    reset();
    lastInput = null;
  }

  return {
    element: svg,
    getState: () => currentPresentation.state,
    getPresentation: () => currentPresentation,
    update,
    triggerReaction,
    reset,
    destroy,
  };
}
