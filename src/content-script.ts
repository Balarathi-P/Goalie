import { analyzePageWhenReady } from "./page-analyzer";
import type { PageSnapshot } from "./page-analyzer";
import type { AccessDecision } from "./access-controller";
import type { Goal } from "./goal";

let latestSnapshot: PageSnapshot | null = null;
let analysisPromise: Promise<PageSnapshot> | null = null;
let activeIntervention: {
  host: HTMLDivElement;
  body: HTMLElement;
  bodyWasInert: boolean;
  key: string;
} | null = null;
let dismissedInterventionKey: string | null = null;

interface AccessDecisionMessage {
  type: "access.decision";
  decision: AccessDecision;
  goal: Goal | null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isGoal(value: unknown): value is Goal {
  return (
    isRecord(value) &&
    typeof value.title === "string" &&
    typeof value.description === "string" &&
    Array.isArray(value.relevant_topics) &&
    value.relevant_topics.every((item) => typeof item === "string") &&
    Array.isArray(value.subtasks) &&
    value.subtasks.every((item) => typeof item === "string") &&
    Array.isArray(value.keywords) &&
    value.keywords.every((item) => typeof item === "string")
  );
}

function isAccessDecision(value: unknown): value is AccessDecision {
  return (
    isRecord(value) &&
    typeof value.tabId === "number" &&
    typeof value.pageUrl === "string" &&
    (value.action === "ALLOW" ||
      value.action === "REVIEW" ||
      value.action === "BLOCK") &&
    (value.basis === "RELEVANT" ||
      value.basis === "IRRELEVANT" ||
      value.basis === "UNCERTAIN" ||
      value.basis === "NO_ACTIVE_GOAL" ||
      value.basis === "CLASSIFICATION_ERROR")
  );
}

function isAccessDecisionMessage(value: unknown): value is AccessDecisionMessage {
  return (
    isRecord(value) &&
    value.type === "access.decision" &&
    isAccessDecision(value.decision) &&
    (value.goal === null || isGoal(value.goal))
  );
}

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (isAccessDecisionMessage(message)) {
    handleAccessDecision(message);
    return;
  }

  if (
    typeof message === "object" &&
    message !== null &&
    "type" in message &&
    message.type === "activity.request-page-snapshot"
  ) {
    const expectedUrl =
      "expectedUrl" in message && typeof message.expectedUrl === "string"
        ? message.expectedUrl
        : undefined;
    if (
      latestSnapshot &&
      latestSnapshot.url === document.location.href &&
      (!expectedUrl || expectedUrl === latestSnapshot.url)
    ) {
      sendResponse({ snapshot: latestSnapshot });
      return;
    }

    void analyzeCurrentPage().then(
      (snapshot) => {
        sendResponse({
          snapshot:
            expectedUrl && expectedUrl !== snapshot.url ? null : snapshot,
        });
      },
      (error: unknown) => {
        sendResponse({
          error: error instanceof Error ? error.message : "Page analysis failed.",
        });
      },
    );
    return true;
  }
});

function handleAccessDecision(message: AccessDecisionMessage): void {
  if (message.decision.pageUrl !== document.location.href) {
    return;
  }

  if (
    message.decision.action === "BLOCK" &&
    message.decision.basis === "IRRELEVANT" &&
    message.goal
  ) {
    showIntervention(message.decision, message.goal);
    return;
  }

  if (
    message.decision.action === "REVIEW" &&
    message.decision.basis === "UNCERTAIN" &&
    message.goal
  ) {
    showReviewOverlay(message.decision, message.goal);
    return;
  }

  removeIntervention();
}

const INTERVENTION_STYLES = `
      :host {
        all: initial;
        position: fixed;
        inset: 0;
        z-index: 2147483647;
        display: block;
        color: #f3efd9;
        font: 12px/1.5 "Courier New", monospace;
        letter-spacing: 0.035em;
      }
      * { box-sizing: border-box; }
      .backdrop {
        display: grid;
        width: 100vw;
        height: 100vh;
        place-items: center;
        padding: 18px;
        background: #171815;
        overflow: auto;
      }
      .panel {
        width: min(440px, 100%);
        max-height: calc(100vh - 36px);
        padding: 18px;
        border: 3px solid #f3efd9;
        background: #f3efd9;
        color: #171815;
        box-shadow: inset 0 0 0 3px #171815;
        text-align: center;
        overflow-y: auto;
      }
      .mascot {
        display: block;
        width: 48px;
        height: 48px;
        margin: 0 auto 10px;
        image-rendering: pixelated;
        shape-rendering: crispEdges;
        animation: mascot-overlay-bob 1.8s steps(2, end) infinite;
      }
      .eyebrow {
        margin: 0;
        color: #c97552;
        font-size: 10px;
        font-weight: 700;
      }
      h1 {
        margin: 8px 0;
        font-size: 18px;
        line-height: 1.25;
      }
      .message { margin: 8px 0 14px; }
      .goal {
        margin: 0 0 16px;
        padding: 8px;
        border: 2px solid #171815;
        background: #98aa91;
        font-weight: 700;
        overflow-wrap: anywhere;
      }
      .reason {
        margin: 0 0 14px;
        padding: 8px;
        border: 2px solid #171815;
        background: #ece6c8;
        font-size: 11px;
        text-align: left;
        overflow-wrap: anywhere;
      }
      .reason-heading {
        margin: 0 0 4px;
        font-size: 10px;
        font-weight: 700;
        text-align: left;
      }
      .purpose-form {
        display: grid;
        gap: 8px;
        margin-bottom: 10px;
        text-align: left;
      }
      .purpose-form label {
        font-size: 11px;
        font-weight: 700;
      }
      textarea {
        display: block;
        width: 100%;
        min-height: 96px;
        padding: 8px;
        border: 2px solid #171815;
        border-radius: 0;
        background: #fffdf2 !important;
        color: #171815 !important;
        -webkit-text-fill-color: #171815;
        caret-color: #171815;
        color-scheme: light !important;
        forced-color-adjust: none !important;
        opacity: 1;
        font: inherit;
        resize: vertical;
        pointer-events: auto;
        user-select: text;
      }
      textarea:focus-visible {
        outline: 2px solid #c97552;
        outline-offset: 2px;
      }
      .status {
        min-height: 16px;
        margin: 0 0 8px;
        font-size: 11px;
        font-weight: 700;
        color: #c97552;
      }
      .actions { display: grid; gap: 8px; }
      button {
        min-height: 40px;
        padding: 8px;
        border: 2px solid #171815;
        border-radius: 0;
        background: #98aa91;
        color: #171815;
        font: inherit;
        font-weight: 700;
        cursor: pointer;
      }
      button:disabled {
        opacity: 0.65;
        cursor: wait;
      }
      button:hover:not(:disabled), button:focus-visible {
        outline: 2px solid #c97552;
        outline-offset: 2px;
      }
      button.continue { background: #c97552; }
      @keyframes mascot-overlay-bob {
        0%, 100% { transform: translateY(0); }
        50% { transform: translateY(-2px); }
      }
      @media (prefers-reduced-motion: reduce) {
        .mascot { animation: none !important; }
      }
`;

const MASCOT_SVG = `
        <svg class="mascot" viewBox="0 0 16 16" aria-hidden="true">
          <path fill="#171815" d="M5 1h6v1h2v2h2v8h-2v2h-2v1H5v-1H3v-2H1V4h2V2h2z" />
          <path fill="#c97552" d="M7 1h2v2H7zM2 5h2v2H2zM12 5h2v2h-2z" />
          <path fill="#f3efd9" d="M4 5h8v6H4z" />
          <path fill="#171815" d="M5 7h2v2H5zM9 7h2v2H9zM7 10h2v1H7z" />
        </svg>
`;

function showReviewOverlay(decision: AccessDecision, goal: Goal): void {
  const key = JSON.stringify({ url: decision.pageUrl, goal, mode: "review" });
  if (dismissedInterventionKey === key) {
    removeIntervention();
    return;
  }
  if (activeIntervention?.key === key) {
    return;
  }

  removeIntervention();
  const body = document.body;
  if (!body || !document.documentElement) {
    console.error("[Goalie] Cannot show the review overlay before the page body is ready.");
    return;
  }

  const host = document.createElement("div");
  host.dataset.goalieIntervention = "true";
  host.dataset.goalieMode = "review";
  const shadow = host.attachShadow({ mode: "open" });
  shadow.innerHTML = `
    <style>${INTERVENTION_STYLES}</style>
    <div class="backdrop">
      <section class="panel" role="dialog" aria-modal="true" aria-labelledby="goalie-review-title">
        ${MASCOT_SVG}
        <p class="eyebrow">UNDER REVIEW / PAGE CHECK</p>
        <h1 id="goalie-review-title">Why are you visiting this page?</h1>
        <p class="message">Goalie could not tell if this page matches your mission. Explain your purpose to check access.</p>
        <p class="reason-heading">WHY THIS PAGE WAS FLAGGED</p>
        <p class="reason"></p>
        <p class="goal"></p>
        <form class="purpose-form">
          <label for="goalie-purpose-input">HOW DOES THIS PAGE HELP YOUR MISSION?</label>
          <textarea id="goalie-purpose-input" maxlength="500" placeholder="Explain how you will use this page for your mission..."></textarea>
          <p class="status" role="status" aria-live="polite"></p>
          <div class="actions">
            <button type="submit" class="submit">CHECK PURPOSE</button>
          </div>
        </form>
        <div class="actions">
          <button type="button" class="back">BACK TO PREVIOUS PAGE</button>
          <button type="button" class="error-continue" hidden>CONTINUE (VERIFICATION ERROR)</button>
        </div>
      </section>
    </div>
  `;

  const goalLabel = shadow.querySelector<HTMLElement>(".goal");
  const reasonLabel = shadow.querySelector<HTMLElement>(".reason");
  const form = shadow.querySelector<HTMLFormElement>("form.purpose-form");
  const input = shadow.querySelector<HTMLTextAreaElement>("#goalie-purpose-input");
  const statusLabel = shadow.querySelector<HTMLElement>(".status");
  const submitButton = shadow.querySelector<HTMLButtonElement>("button.submit");
  const backButton = shadow.querySelector<HTMLButtonElement>("button.back");
  const errorContinueButton = shadow.querySelector<HTMLButtonElement>("button.error-continue");
  if (
    !goalLabel ||
    !reasonLabel ||
    !form ||
    !input ||
    !statusLabel ||
    !submitButton ||
    !backButton ||
    !errorContinueButton
  ) {
    console.error("[Goalie] Could not construct the review overlay.");
    return;
  }

  goalLabel.textContent = goal.title;
  reasonLabel.textContent = decision.reason || "The page content did not provide enough information to decide.";
  const bodyWasInert = Boolean(body.inert);
  body.inert = true;
  activeIntervention = { host, body, bodyWasInert, key };
  document.addEventListener("keydown", trapPageKeyboard, true);
  backButton.addEventListener("click", () => window.history.back());
  errorContinueButton.addEventListener("click", () => {
    dismissedInterventionKey = key;
    removeIntervention();
  });

  form.addEventListener("submit", (event) => {
    event.preventDefault();
    const purpose = input.value.trim();
    if (!purpose) {
      statusLabel.textContent = "Explain your purpose before submitting.";
      input.focus();
      return;
    }

    input.disabled = true;
    submitButton.disabled = true;
    errorContinueButton.hidden = true;
    statusLabel.textContent = "CHECKING PURPOSE...";

    void chrome.runtime
      .sendMessage({
        type: "access.verify-purpose",
        pageUrl: decision.pageUrl,
        purpose,
      })
      .then((response: unknown) => {
        if (decision.pageUrl !== document.location.href) {
          return;
        }
        if (
          !isRecord(response) ||
          typeof response.ok !== "boolean"
        ) {
          throw new Error("Goalie returned an invalid verification response.");
        }
        if (!response.ok) {
          throw new Error(
            typeof response.error === "string"
              ? response.error
              : "Purpose verification failed.",
          );
        }
        if (!response.decision) {
          return;
        }
        if (!isAccessDecision(response.decision)) {
          throw new Error("Goalie returned an invalid access decision.");
        }
        if (response.decision.action === "ALLOW") {
          dismissedInterventionKey = key;
          removeIntervention();
          return;
        }
        showIntervention(response.decision, goal, { allowDismiss: false });
      })
      .catch((error: unknown) => {
        statusLabel.textContent =
          error instanceof Error ? error.message : "Purpose verification failed.";
        input.disabled = false;
        submitButton.disabled = false;
        errorContinueButton.hidden = false;
      });
  });

  document.documentElement.append(host);
  input.focus();
}

function showIntervention(
  decision: AccessDecision,
  goal: Goal,
  options: { allowDismiss?: boolean } = {},
): void {
  const allowDismiss = options.allowDismiss ?? true;
  const key = JSON.stringify({
    url: decision.pageUrl,
    goal,
    mode: allowDismiss ? "block" : "review-blocked",
  });
  if (allowDismiss && dismissedInterventionKey === key) {
    removeIntervention();
    return;
  }
  if (activeIntervention?.key === key) {
    return;
  }

  removeIntervention();
  const body = document.body;
  if (!body || !document.documentElement) {
    console.error("[Goalie] Cannot show the access intervention before the page body is ready.");
    return;
  }

  const host = document.createElement("div");
  host.dataset.goalieIntervention = "true";
  host.dataset.goalieMode = allowDismiss ? "block" : "review-blocked";
  const shadow = host.attachShadow({ mode: "open" });
  const heading = allowDismiss
    ? "This page does not match your mission."
    : "This page is blocked for your mission.";
  const bodyText = allowDismiss
    ? "The page has been paused after Goalie checked its content."
    : "Your stated purpose did not match both your mission and this page's contents.";
  const reasonHtml =
    !allowDismiss && decision.reason ? `<p class="reason"></p>` : "";
  const continueHtml = allowDismiss
    ? `<button type="button" class="continue">CONTINUE ANYWAY</button>`
    : "";

  shadow.innerHTML = `
    <style>${INTERVENTION_STYLES}</style>
    <div class="backdrop">
      <section class="panel" role="dialog" aria-modal="true" aria-labelledby="goalie-intervention-title">
        ${MASCOT_SVG}
        <p class="eyebrow">${allowDismiss ? "OFF QUEST / PAGE CHECK" : "OFF QUEST / REVIEW DENIED"}</p>
        <h1 id="goalie-intervention-title">${heading}</h1>
        <p class="message">${bodyText}</p>
        <p class="goal"></p>
        ${reasonHtml}
        <div class="actions">
          <button type="button" class="back">BACK TO PREVIOUS PAGE</button>
          ${continueHtml}
        </div>
      </section>
    </div>
  `;

  const goalLabel = shadow.querySelector<HTMLElement>(".goal");
  const backButton = shadow.querySelector<HTMLButtonElement>("button.back");
  const continueButton =
    shadow.querySelector<HTMLButtonElement>("button.continue");
  const reasonLabel = shadow.querySelector<HTMLElement>(".reason");
  if (!goalLabel || !backButton || (allowDismiss && !continueButton)) {
    console.error("[Goalie] Could not construct the access intervention.");
    return;
  }

  goalLabel.textContent = goal.title;
  if (reasonLabel) {
    reasonLabel.textContent = decision.reason;
  }
  const bodyWasInert = Boolean(body.inert);
  body.inert = true;
  activeIntervention = { host, body, bodyWasInert, key };
  document.addEventListener("keydown", trapPageKeyboard, true);
  backButton.addEventListener("click", () => window.history.back());
  continueButton?.addEventListener("click", () => {
    dismissedInterventionKey = key;
    removeIntervention();
  });
  document.documentElement.append(host);
  backButton.focus();
}

function trapPageKeyboard(event: KeyboardEvent): void {
  const intervention = activeIntervention;
  const shadowFocus = intervention?.host.shadowRoot?.activeElement;
  const typingInOverlay = Boolean(
    shadowFocus?.matches("input, textarea, [contenteditable='true']"),
  );
  const eventInsideOverlay = Boolean(
    intervention &&
      (event.target === intervention.host ||
        event.composedPath().includes(intervention.host)),
  );
  if (
    intervention &&
    !typingInOverlay &&
    !eventInsideOverlay
  ) {
    event.preventDefault();
    event.stopImmediatePropagation();
  }
}

function removeIntervention(): void {
  if (!activeIntervention) {
    return;
  }

  document.removeEventListener("keydown", trapPageKeyboard, true);
  activeIntervention.host.remove();
  activeIntervention.body.inert = activeIntervention.bodyWasInert;
  activeIntervention = null;
}

function analyzeCurrentPage(): Promise<PageSnapshot> {
  const currentUrl = document.location.href;
  if (latestSnapshot?.url === currentUrl) {
    return Promise.resolve(latestSnapshot);
  }
  if (analysisPromise) {
    return analysisPromise.then((snapshot) =>
      snapshot.url === document.location.href
        ? snapshot
        : runPageAnalysis(),
    );
  }
  return runPageAnalysis();
}

function runPageAnalysis(): Promise<PageSnapshot> {
  const promise = analyzePageWhenReady(document).then((snapshot) => {
    latestSnapshot = snapshot;
    return snapshot;
  });
  analysisPromise = promise;
  void promise.then(
    () => {
      if (analysisPromise === promise) {
        analysisPromise = null;
      }
    },
    () => {
      if (analysisPromise === promise) {
        analysisPromise = null;
      }
    },
  );
  return promise;
}

function publishSnapshot(snapshot: PageSnapshot): void {
  void chrome.runtime
    .sendMessage({ type: "activity.page-snapshot", snapshot })
    .catch((error: unknown) => {
      console.error("[Goalie] Could not send page snapshot:", error);
    });
}

function publishCurrentPage(): void {
  void analyzeCurrentPage().then(
    publishSnapshot,
    (error: unknown) => console.error("[Goalie] Page analysis failed:", error),
  );
}

window.addEventListener("popstate", publishCurrentPage);
window.addEventListener("hashchange", publishCurrentPage);

void analyzeCurrentPage().then(
  (snapshot) => {
    console.log("[Goalie] Page snapshot:", snapshot);
    publishSnapshot(snapshot);
  },
  (error: unknown) => console.error("[Goalie] Page analysis failed:", error),
);
