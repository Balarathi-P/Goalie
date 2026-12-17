import type { AccessDecision } from "./access-controller";
import type {
  ActivityRecord,
  ActivitySummary,
  ActivityTotals,
} from "./activity-manager";
import type {
  DashboardRequest,
  DashboardResponse,
} from "./dashboard-messages";
import type { Goal } from "./goal";
import type { GoalManagerRequest, GoalManagerResponse } from "./goal-messages";
import { createMascot } from "./mascot";
import type { MascotEvent, MascotStateInput } from "./mascot-state";

function requireElement<T extends Element>(selector: string): T {
  const element = document.querySelector<T>(selector);
  if (!element) {
    throw new Error(`The Goalie popup is missing ${selector}.`);
  }
  return element;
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

function isGoalResponse(value: unknown): value is GoalManagerResponse {
  if (!isRecord(value) || typeof value.ok !== "boolean") {
    return false;
  }
  if (value.ok) {
    return (
      "goal" in value &&
      (value.goal === null || isGoal(value.goal)) &&
      typeof value.completed === "boolean"
    );
  }
  return typeof value.error === "string";
}

function isTotals(value: unknown): value is ActivityTotals {
  return (
    isRecord(value) &&
    typeof value.totalTrackedTimeMs === "number" &&
    typeof value.relevantTimeMs === "number" &&
    typeof value.irrelevantTimeMs === "number" &&
    typeof value.uncertainTimeMs === "number" &&
    typeof value.visitCount === "number"
  );
}

function isActivityRecord(value: unknown): value is ActivityRecord {
  return (
    isRecord(value) &&
    typeof value.id === "string" &&
    typeof value.goalId === "string" &&
    typeof value.url === "string" &&
    typeof value.domain === "string" &&
    typeof value.title === "string" &&
    (value.verdict === "RELEVANT" ||
      value.verdict === "IRRELEVANT" ||
      value.verdict === "UNCERTAIN") &&
    typeof value.visitStartedAt === "number" &&
    Number.isFinite(value.visitStartedAt) &&
    typeof value.visitEndedAt === "number" &&
    Number.isFinite(value.visitEndedAt) &&
    typeof value.estimatedActiveTabDurationMs === "number" &&
    Number.isFinite(value.estimatedActiveTabDurationMs)
  );
}

function isDecision(value: unknown): value is AccessDecision {
  return (
    isRecord(value) &&
    typeof value.tabId === "number" &&
    typeof value.pageUrl === "string" &&
    (value.action === "ALLOW" ||
      value.action === "REVIEW" ||
      value.action === "BLOCK") &&
    typeof value.basis === "string" &&
    typeof value.reason === "string"
  );
}

function isDashboardResponse(value: unknown): value is DashboardResponse {
  if (!isRecord(value) || typeof value.ok !== "boolean") {
    return false;
  }
  if (!value.ok) {
    return typeof value.error === "string";
  }
  return (
    (value.goal === null || isGoal(value.goal)) &&
    typeof value.completed === "boolean" &&
    (!("completedSubtasks" in value) ||
      (Array.isArray(value.completedSubtasks) &&
        value.completedSubtasks.every((index) => typeof index === "number"))) &&
    isTotals(value.summary) &&
    isRecord(value.summary) &&
    isRecord(value.summary.byGoal) &&
    Object.values(value.summary.byGoal).every(isTotals) &&
    (!("currentActivity" in value) ||
      value.currentActivity === null ||
      isActivityRecord(value.currentActivity)) &&
    Array.isArray(value.recentActivity) &&
    value.recentActivity.every(isActivityRecord) &&
    (value.latestDecision === null || isDecision(value.latestDecision))
  );
}

const form = requireElement<HTMLFormElement>("#goal-form");
const goalInput = requireElement<HTMLTextAreaElement>("#goal-input");
const modelInput = requireElement<HTMLInputElement>("#model-input");
const generateButton = requireElement<HTMLButtonElement>("#generate-button");
const clearButton = requireElement<HTMLButtonElement>("#clear-button");
const completeButton = requireElement<HTMLButtonElement>("#complete-button");
const addMissionButton =
  requireElement<HTMLButtonElement>("#add-mission-button");
const replaceConfirmation =
  requireElement<HTMLDivElement>("#replace-confirmation");
const confirmReplaceButton =
  requireElement<HTMLButtonElement>("#confirm-replace-button");
const cancelReplaceButton =
  requireElement<HTMLButtonElement>("#cancel-replace-button");
const cancelFormButton =
  requireElement<HTMLButtonElement>("#cancel-form-button");
const activeGoal = requireElement<HTMLDivElement>("#active-goal");
const missionBadge = requireElement<HTMLSpanElement>("#mission-badge");
const status = requireElement<HTMLParagraphElement>("#status");
const mascot = requireElement<SVGElement>("#mascot");
const mascotStatus = requireElement<HTMLSpanElement>("#mascot-status");
const statusStrip = requireElement<HTMLDivElement>("#status-strip");
const currentPage = requireElement<HTMLDivElement>("#current-page");
const currentPageStatus = requireElement<HTMLSpanElement>("#current-page-status");
const recentList = requireElement<HTMLUListElement>("#recent-list");

let dashboard: Extract<DashboardResponse, { ok: true }> | null = null;
let lastUserActivityAt = Date.now();
const mascotController = createMascot({
  svg: mascot,
  statusLabel: mascotStatus,
  statusStrip,
});

function noteUserActivity(): void {
  lastUserActivityAt = Date.now();
}

document.addEventListener("pointerdown", noteUserActivity, { passive: true });
document.addEventListener("keydown", noteUserActivity, { passive: true });

function buildMascotInput(
  data: Extract<DashboardResponse, { ok: true }>,
): MascotStateInput {
  const latestVisitTime = data.recentActivity[0]?.visitEndedAt ?? null;
  const lastActivityAt =
    latestVisitTime !== null
      ? Math.max(latestVisitTime, lastUserActivityAt)
      : lastUserActivityAt;

  return {
    goal: data.goal,
    completed: data.completed,
    completedSubtasks: data.completedSubtasks ?? [],
    latestDecision: data.latestDecision,
    recentActivity: data.recentActivity,
    lastActivityAt,
  };
}

async function sendGoalRequest(
  request: GoalManagerRequest,
): Promise<GoalManagerResponse> {
  const response: unknown = await chrome.runtime.sendMessage(request);
  if (!isGoalResponse(response)) {
    throw new Error("Goal Manager returned an invalid response.");
  }
  return response;
}

async function loadDashboard(reactionEvent?: MascotEvent): Promise<void> {
  try {
    const request: DashboardRequest = { type: "dashboard.get" };
    const response: unknown = await chrome.runtime.sendMessage(request);
    if (!isDashboardResponse(response)) {
      throw new Error("Goalie returned invalid dashboard data.");
    }
    if (!response.ok) {
      throw new Error(response.error);
    }
    dashboard = response;
    renderDashboard(response, reactionEvent);
    showStatus("");
  } catch (error) {
    dashboard = null;
    renderMission(null, false, []);
    renderActivity([]);
    renderCurrentPage(null, null);
    mascotController.update({
      goal: null,
      completed: false,
      completedSubtasks: [],
      latestDecision: null,
      recentActivity: [],
      lastActivityAt: lastUserActivityAt,
    });
    showStatus(errorMessage(error), true);
  }
}

function showStatus(message: string, isError = false): void {
  status.textContent = message;
  status.classList.toggle("error", isError);
}

function errorMessage(error: unknown): string {
  if (
    typeof error === "object" &&
    error !== null &&
    "message" in error &&
    typeof error.message === "string"
  ) {
    return error.message;
  }
  return "The Goalie request failed.";
}

function renderDashboard(
  data: Extract<DashboardResponse, { ok: true }>,
  reactionEvent?: MascotEvent,
): void {
  renderMission(data.goal, data.completed, data.completedSubtasks ?? []);
  renderStats(data.summary);
  renderActivity(data.recentActivity);
  renderCurrentPage(
    data.currentActivity ?? null,
    data.latestDecision?.pageUrl === data.currentActivity?.url ||
      data.currentActivity === undefined
      ? data.latestDecision
      : null,
  );
  const mascotInput = buildMascotInput(data);
  if (reactionEvent) {
    mascotController.triggerReaction(reactionEvent, mascotInput);
  } else {
    mascotController.update(mascotInput);
  }
}

function renderCurrentPage(
  record: ActivityRecord | null,
  decision: AccessDecision | null,
): void {
  currentPage.replaceChildren();
  if (!record) {
    if (decision) {
      currentPageStatus.textContent =
        decision.basis === "CLASSIFICATION_ERROR"
          ? "CLASSIFICATION ERROR · ALLOW"
          : `${decision.classification?.verdict ?? decision.basis} · ${decision.action}`;
      const url = document.createElement("p");
      url.textContent = decision.pageUrl;
      const reason = document.createElement("p");
      reason.className = "current-page-reason";
      reason.textContent =
        decision.error ??
        decision.reason ??
        "Showing the latest page classification.";
      currentPage.append(url, reason);
      return;
    }

    currentPageStatus.textContent = "NO ACTIVE VISIT";
    const empty = document.createElement("p");
    empty.className = "empty-state";
    empty.textContent = "Set a mission and open a webpage to begin.";
    currentPage.append(empty);
    return;
  }

  const statusText = decision
    ? decision.basis === "CLASSIFICATION_ERROR"
      ? "CLASSIFICATION ERROR · ALLOW"
      : `${decision.classification?.verdict ?? decision.basis} · ${decision.action}`
    : `${record.verdict} · ${
        record.verdict === "RELEVANT"
          ? "ALLOW"
          : record.verdict === "IRRELEVANT"
            ? "BLOCK"
            : "REVIEW"
      }`;
  currentPageStatus.textContent = statusText;

  const title = document.createElement("a");
  title.textContent = record.title || record.domain;
  const safeUrl = getSafePageUrl(record.url);
  if (safeUrl) {
    title.href = safeUrl;
    title.target = "_blank";
    title.rel = "noreferrer";
  }
  const url = document.createElement("p");
  url.textContent = record.url;
  const reason = document.createElement("p");
  reason.className = "current-page-reason";
  reason.textContent =
    decision?.error ??
    decision?.reason ??
    "Showing the last saved page classification.";
  currentPage.append(title, url, reason);
}

function renderMission(
  goal: Goal | null,
  completed: boolean,
  completedSubtasks: readonly number[],
): void {
  activeGoal.replaceChildren();
  clearButton.disabled = !goal;
  completeButton.hidden = !goal;
  completeButton.disabled = completed;
  addMissionButton.disabled = dashboard === null;
  completeButton.textContent = completed
    ? "MISSION COMPLETE"
    : "MARK MISSION COMPLETE";

  if (!goal) {
    missionBadge.textContent = "NO MISSION";
    const empty = document.createElement("p");
    empty.className = "empty-state";
    empty.textContent = "Set a mission to start your focus quest.";
    activeGoal.append(empty);
    return;
  }

  missionBadge.textContent = completed ? "COMPLETE" : "IN PROGRESS";

  const title = document.createElement("h3");
  title.textContent = goal.title;
  const description = document.createElement("p");
  description.className = "description";
  description.textContent = goal.description;
  const subtaskHeading = document.createElement("p");
  subtaskHeading.className = "subtask-heading";
  subtaskHeading.textContent = completed ? "QUEST CLEARED" : "NEXT MOVES";
  const subtaskList = document.createElement("ul");
  subtaskList.className = "subtask-list";
  const doneSet = new Set(completedSubtasks);
  goal.subtasks.forEach((subtask, index) => {
    const item = document.createElement("li");
    const label = document.createElement("label");
    label.className = "subtask-toggle";
    const isDone = completed || doneSet.has(index);
    if (isDone) {
      label.classList.add("is-done");
    }
    const checkbox = document.createElement("input");
    checkbox.type = "checkbox";
    checkbox.checked = isDone;
    checkbox.dataset.subtaskIndex = String(index);
    checkbox.addEventListener("change", () => {
      void toggleSubtask(index, checkbox.checked);
    });
    const text = document.createElement("span");
    text.textContent = subtask;
    label.append(checkbox, text);
    item.append(label);
    subtaskList.append(item);
  });
  activeGoal.append(title, description, subtaskHeading, subtaskList);
}

async function toggleSubtask(index: number, checked: boolean): Promise<void> {
  noteUserActivity();
  setBusy(true);
  try {
    const response = await sendGoalRequest({
      type: "goal.subtask.toggle",
      index,
      completed: checked,
    });
    if (!response.ok) {
      throw new Error(response.error);
    }
    const reaction: MascotEvent | undefined = response.completed
      ? "goal.completed"
      : checked
        ? "subtask.completed"
        : undefined;
    await loadDashboard(reaction);
    if (response.completed) {
      showStatus("QUEST CLEAR. NICE WORK.");
    } else if (checked) {
      showStatus("SUBTASK COMPLETE. KEEP GOING!");
    } else {
      showStatus("SUBTASK UPDATED.");
    }
  } catch (error) {
    showStatus(errorMessage(error), true);
    await loadDashboard();
  } finally {
    setBusy(false);
  }
}

function renderStats(summary: ActivitySummary): void {
  const total = summary.totalTrackedTimeMs;
  setText("#relevant-time", formatDuration(summary.relevantTimeMs));
  setText("#irrelevant-time", formatDuration(summary.irrelevantTimeMs));
  setText("#uncertain-time", formatDuration(summary.uncertainTimeMs));
  setText("#total-time", formatDuration(total));
  setText(
    "#visit-count",
    `${summary.visitCount} ${summary.visitCount === 1 ? "PAGE VISIT" : "PAGE VISITS"}`,
  );
  setMeter("#relevant-meter", summary.relevantTimeMs, total);
  setMeter("#irrelevant-meter", summary.irrelevantTimeMs, total);
  setMeter("#uncertain-meter", summary.uncertainTimeMs, total);
}

function setText(selector: string, text: string): void {
  requireElement<HTMLElement>(selector).textContent = text;
}

function setMeter(selector: string, value: number, total: number): void {
  const meterFill = requireElement<HTMLElement>(selector);
  const percent = total > 0 ? Math.min(100, (value / total) * 100) : 0;
  meterFill.style.width = `${percent}%`;
  meterFill.parentElement?.setAttribute(
    "aria-valuenow",
    String(Math.round(percent)),
  );
}

function formatDuration(durationMs: number): string {
  const totalSeconds = Math.floor(Math.max(0, durationMs) / 1_000);
  if (totalSeconds < 60) {
    return totalSeconds === 0 ? "0m" : `${totalSeconds}s`;
  }
  const totalMinutes = Math.floor(totalSeconds / 60);
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  return hours > 0 ? `${hours}h ${minutes}m` : `${totalMinutes}m`;
}

function renderActivity(records: ActivityRecord[]): void {
  recentList.replaceChildren();
  if (records.length === 0) {
    const empty = document.createElement("li");
    empty.className = "empty-state";
    empty.textContent = "No visits yet. Your next page will appear here.";
    recentList.append(empty);
    return;
  }

  for (const record of records) {
    const item = document.createElement("li");
    item.className = "activity-item";

    const verdict = document.createElement("span");
    verdict.className = `verdict-mark verdict-${record.verdict.toLowerCase()}`;
    verdict.setAttribute("aria-label", record.verdict.toLowerCase());
    verdict.textContent =
      record.verdict === "RELEVANT"
        ? "+"
        : record.verdict === "IRRELEVANT"
          ? "!"
          : "?";

    const details = document.createElement("div");
    details.className = "activity-details";
    const title = document.createElement("a");
    title.textContent = record.title || record.domain;
    const safeUrl = getSafePageUrl(record.url);
    if (safeUrl) {
      title.href = safeUrl;
      title.target = "_blank";
      title.rel = "noreferrer";
    } else {
      title.removeAttribute("href");
    }
    const domain = document.createElement("span");
    domain.textContent = record.domain;
    details.append(title, domain);

    const time = document.createElement("time");
    time.className = "activity-time";
    time.dateTime = new Date(record.visitStartedAt).toISOString();
    time.textContent = formatActivityTime(record.visitStartedAt);

    item.append(verdict, details, time);
    recentList.append(item);
  }
}

function getSafePageUrl(value: string): string | null {
  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:"
      ? url.href
      : null;
  } catch {
    return null;
  }
}

function formatActivityTime(timestamp: number): string {
  return new Date(timestamp).toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit",
  });
}

function setBusy(isBusy: boolean): void {
  goalInput.disabled = isBusy;
  modelInput.disabled = isBusy;
  generateButton.disabled = isBusy;
  addMissionButton.disabled = isBusy || dashboard === null;
  confirmReplaceButton.disabled = isBusy;
  cancelReplaceButton.disabled = isBusy;
  cancelFormButton.disabled = isBusy;
  clearButton.disabled = isBusy || !dashboard?.goal;
  completeButton.disabled = isBusy || !dashboard?.goal || dashboard.completed;
}

function closeMissionEditor(): void {
  replaceConfirmation.hidden = true;
  form.hidden = true;
}

function openMissionForm(): void {
  replaceConfirmation.hidden = true;
  form.hidden = false;
  goalInput.value = "";
  goalInput.focus();
}

addMissionButton.addEventListener("click", () => {
  if (!dashboard) {
    showStatus("Mission data is not available yet.", true);
    return;
  }
  if (dashboard.goal) {
    form.hidden = true;
    replaceConfirmation.hidden = false;
    confirmReplaceButton.focus();
    return;
  }
  openMissionForm();
});

cancelReplaceButton.addEventListener("click", closeMissionEditor);
cancelFormButton.addEventListener("click", closeMissionEditor);

confirmReplaceButton.addEventListener("click", () => {
  void confirmMissionReplacement();
});

async function confirmMissionReplacement(): Promise<void> {
  setBusy(true);
  showStatus("REMOVING CURRENT MISSION...");
  try {
    const response = await sendGoalRequest({ type: "goal.clear" });
    if (!response.ok) {
      throw new Error(response.error);
    }
    await loadDashboard();
    openMissionForm();
    showStatus("MISSION CLEARED. ENTER A NEW MISSION.");
  } catch (error) {
    showStatus(errorMessage(error), true);
  } finally {
    setBusy(false);
  }
}

form.addEventListener("submit", (event) => {
  event.preventDefault();
  void generateAndSave();
});

async function generateAndSave(): Promise<void> {
  const input = goalInput.value.trim();
  if (!input) {
    showStatus("Enter a mission first.", true);
    return;
  }

  setBusy(true);
  showStatus("ASKING LOCAL MODEL...");
  try {
    const response = await sendGoalRequest({
      type: "goal.generate",
      input,
      model: modelInput.value.trim(),
    });
    if (!response.ok) {
      throw new Error(response.error);
    }
    if (!response.goal) {
      throw new Error("The model returned no goal.");
    }
    goalInput.value = "";
    closeMissionEditor();
    await loadDashboard("goal.started");
    showStatus("MISSION SAVED. YOUR QUEST STARTS NOW.");
  } catch (error) {
    showStatus(errorMessage(error), true);
  } finally {
    setBusy(false);
  }
}

clearButton.addEventListener("click", () => {
  void clearGoal();
});

async function clearGoal(): Promise<void> {
  setBusy(true);
  try {
    const response = await sendGoalRequest({ type: "goal.clear" });
    if (!response.ok) {
      throw new Error(response.error);
    }
    closeMissionEditor();
    mascotController.reset();
    await loadDashboard();
    showStatus("MISSION CLEARED.");
  } catch (error) {
    showStatus(errorMessage(error), true);
  } finally {
    setBusy(false);
  }
}

completeButton.addEventListener("click", () => {
  void completeGoal();
});

async function completeGoal(): Promise<void> {
  setBusy(true);
  try {
    const response = await sendGoalRequest({ type: "goal.complete" });
    if (!response.ok) {
      throw new Error(response.error);
    }
    closeMissionEditor();
    await loadDashboard("goal.completed");
    showStatus("QUEST CLEAR. NICE WORK.");
  } catch (error) {
    showStatus(errorMessage(error), true);
  } finally {
    setBusy(false);
  }
}

void loadDashboard();
