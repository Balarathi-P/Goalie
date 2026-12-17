import { AccessController, type AccessDecision } from "./access-controller";
import {
  clearActiveGoal,
  generateAndSaveGoal,
  getCompletedSubtasks,
  isActiveGoalComplete,
  getActiveGoal,
  markActiveGoalComplete,
  replaceActiveGoal,
  toggleSubtaskComplete,
} from "./goal-manager";
import {
  ActivityManager,
  isPageSnapshot,
  isRelevanceClassification,
} from "./activity-manager";
import { validateGoal, type Goal } from "./goal";
import { OllamaError } from "./ollama-client";
import {
  classifyPageRelevance,
  verifyPagePurpose,
} from "./relevance-classifier";
import type { PageSnapshot } from "./page-analyzer";
import type { DashboardResponse } from "./dashboard-messages";
import type { GoalManagerResponse } from "./goal-messages";

const DISTRACTION_BEHAVIOR = "block" as const;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isGoalManagerMessage(value: unknown): value is Record<string, unknown> {
  return (
    isRecord(value) &&
    typeof value.type === "string" &&
    value.type.startsWith("goal.")
  );
}

async function handleGoalRequest(
  message: Record<string, unknown>,
): Promise<GoalManagerResponse> {
  try {
    let goal: Goal | null = null;
    let completed = false;
    let completedSubtasks: number[] = [];
    switch (message.type) {
      case "goal.generate": {
        if (typeof message.input !== "string") {
          throw new Error("Goal input must be a string.");
        }
        if (message.model !== undefined && typeof message.model !== "string") {
          throw new Error("Ollama model name must be a string.");
        }
        const model = typeof message.model === "string" ? message.model : undefined;
        goal = await generateAndSaveGoal(message.input, {
          model,
        });
        completedSubtasks = [];
        break;
      }
      case "goal.get":
        goal = await getActiveGoal();
        completed = await isActiveGoalComplete();
        completedSubtasks = await getCompletedSubtasks();
        break;
      case "goal.replace":
        goal = await replaceActiveGoal(message.goal);
        completedSubtasks = [];
        break;
      case "goal.clear":
        await clearActiveGoal();
        goal = null;
        completedSubtasks = [];
        break;
      case "goal.complete":
        await markActiveGoalComplete();
        goal = await getActiveGoal();
        completed = await isActiveGoalComplete();
        completedSubtasks = await getCompletedSubtasks();
        break;
      case "goal.subtask.toggle": {
        if (
          typeof message.index !== "number" ||
          typeof message.completed !== "boolean"
        ) {
          throw new Error("Subtask toggle requires index and completed state.");
        }
        const result = await toggleSubtaskComplete(
          message.index,
          message.completed,
        );
        goal = await getActiveGoal();
        completed = result.goalCompleted;
        completedSubtasks = result.completedSubtasks;
        break;
      }
      default:
        throw new Error("Unsupported Goal Manager request.");
    }

    return { ok: true, goal, completed, completedSubtasks };
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : "Goal Manager request failed.",
      code:
        error instanceof OllamaError ? error.code : "GOAL_MANAGER_ERROR",
    };
  }
}

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (!isGoalManagerMessage(message)) {
    return;
  }

  void handleGoalRequest(message).then((response) => sendResponse(response));
  return true;
});

const activityManager = new ActivityManager(chrome, getActiveGoal);
void activityManager.install().catch((error: unknown) => {
  console.error("[Goalie] Could not initialize Activity Manager:", error);
});

const accessController = new AccessController({
  classify: classifyPageRelevance,
  distractionBehavior: DISTRACTION_BEHAVIOR,
});
let latestDecision: AccessDecision | null = null;
const tabSnapshots = new Map<number, PageSnapshot>();
const reviewOutcomes = new Map<string, AccessDecision>();

function getReviewKey(tabId: number, pageUrl: string, goal: Goal): string {
  return JSON.stringify({ tabId, pageUrl, goal });
}

function clearTabReviewOutcomes(tabId: number): void {
  const prefix = `{"tabId":${tabId},`;
  for (const key of reviewOutcomes.keys()) {
    if (key.startsWith(prefix)) {
      reviewOutcomes.delete(key);
    }
  }
}

async function evaluatePageSnapshot(
  tabId: number,
  page: PageSnapshot,
): Promise<AccessDecision | null> {
  const initialTab = await chrome.tabs.get(tabId);
  if (initialTab.url !== page.url) {
    return null;
  }

  tabSnapshots.set(tabId, page);
  await activityManager.recordPageSnapshot(tabId, page);
  const goal = await getActiveGoal();
  const cachedReviewOutcome = goal
    ? reviewOutcomes.get(getReviewKey(tabId, page.url, goal))
    : undefined;
  const decision =
    cachedReviewOutcome ??
    (await accessController.evaluate(
      { id: tabId, url: page.url },
      page,
      goal,
    ));

  const [currentTab, currentGoal, focusedWindow] = await Promise.all([
    chrome.tabs.get(tabId),
    getActiveGoal(),
    chrome.windows.getLastFocused(),
  ]);
  if (
    currentTab.url !== page.url ||
    JSON.stringify(currentGoal) !== JSON.stringify(goal)
  ) {
    return null;
  }

  if (currentTab.active && currentTab.windowId === focusedWindow.id) {
    latestDecision = decision;
  }

  if (decision.basis === "CLASSIFICATION_ERROR") {
    console.error(
      "[Goalie] Classification failed; allowing the page:",
      decision.error,
    );
  }

  if (goal && decision.classification) {
    await activityManager.recordClassification(
      tabId,
      page,
      goal,
      decision.classification,
    );
  }

  try {
    await chrome.tabs.sendMessage(tabId, {
      type: "access.decision",
      decision,
      goal,
    });
  } catch (error) {
    console.debug("[Goalie] Could not deliver the access decision:", error);
  }

  return decision;
}

async function requestAndEvaluatePage(
  tabId: number,
  expectedUrl?: string,
): Promise<void> {
  try {
    const request = {
      type: "activity.request-page-snapshot",
      expectedUrl,
    };
    let response: unknown;
    try {
      response = await chrome.tabs.sendMessage(tabId, request);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (!/receiving end does not exist|could not establish connection/i.test(message)) {
        throw error;
      }

      const tab = await chrome.tabs.get(tabId);
      if (!/^https?:\/\//i.test(tab.url ?? "")) {
        throw error;
      }

      await chrome.scripting.executeScript({
        target: { tabId },
        files: ["content-script.js"],
      });
      response = await chrome.tabs.sendMessage(tabId, request);
    }
    if (isRecord(response) && isPageSnapshot(response.snapshot)) {
      await evaluatePageSnapshot(tabId, response.snapshot);
    }
  } catch (error) {
    console.debug("[Goalie] Could not refresh the active page snapshot:", error);
  }
}

function refreshActivePage(): void {
  void chrome.windows
    .getLastFocused()
    .then(async (window) => {
      if (typeof window.id !== "number" || window.id < 0) {
        return;
      }
      const [tab] = await chrome.tabs.query({
        active: true,
        windowId: window.id,
      });
      if (typeof tab?.id === "number") {
        await requestAndEvaluatePage(tab.id);
      }
    })
    .catch((error: unknown) => {
      console.error("[Goalie] Could not refresh the active page:", error);
    });
}

chrome.tabs.onActivated.addListener(({ tabId, windowId }) => {
  void chrome.windows
    .getLastFocused()
    .then((window) => {
      if (window.id === windowId) {
        latestDecision = null;
        return requestAndEvaluatePage(tabId);
      }
    })
    .catch((error: unknown) => {
      console.error("[Goalie] Could not inspect the active window:", error);
    });
});

chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  const expectedUrl = changeInfo.url;
  if (typeof expectedUrl !== "string" || !tab.active) {
    return;
  }
  void chrome.windows
    .getLastFocused()
    .then((window) => {
      if (window.id === tab.windowId) {
        latestDecision = null;
        return requestAndEvaluatePage(tabId, expectedUrl);
      }
    })
    .catch((error: unknown) => {
      console.error("[Goalie] Could not inspect a navigated tab:", error);
    });
});

chrome.windows.onFocusChanged.addListener((windowId) => {
  if (windowId < 0) {
    latestDecision = null;
    return;
  }
  latestDecision = null;
  void chrome.tabs
    .query({ active: true, windowId })
    .then(([tab]) => {
      if (typeof tab?.id === "number") {
        return requestAndEvaluatePage(tab.id);
      }
    })
    .catch((error: unknown) => {
      console.error("[Goalie] Could not inspect the focused window:", error);
    });
});

chrome.storage.onChanged.addListener((changes, areaName) => {
  if (areaName === "local" && "activeGoal" in changes) {
    accessController.clear();
    reviewOutcomes.clear();
    latestDecision = null;
    refreshActivePage();
  }
});

chrome.tabs.onRemoved.addListener((tabId) => {
  accessController.forgetTab(tabId);
  tabSnapshots.delete(tabId);
  clearTabReviewOutcomes(tabId);
  if (latestDecision?.tabId === tabId) {
    latestDecision = null;
  }
});

refreshActivePage();

async function handleDashboardRequest(): Promise<DashboardResponse> {
  try {
    const [goal, completed, completedSubtasks, summary, currentActivity, records] =
      await Promise.all([
        getActiveGoal(),
        isActiveGoalComplete(),
        getCompletedSubtasks(),
        activityManager.getActivitySummary(),
        activityManager.getCurrentActivityRecord(),
        activityManager.getActivityRecords(),
      ]);
    const recentActivity = records
      .slice()
      .sort((left, right) => right.visitStartedAt - left.visitStartedAt);
    if (currentActivity) {
      recentActivity.unshift(currentActivity);
    }
    return {
      ok: true,
      goal,
      completed,
      completedSubtasks,
      summary,
      currentActivity,
      recentActivity: recentActivity.slice(0, 5),
      latestDecision:
        latestDecision?.pageUrl === currentActivity?.url
          ? latestDecision
          : null,
    };
  } catch (error) {
    return {
      ok: false,
      error:
        error instanceof Error ? error.message : "Could not load Goalie data.",
    };
  }
}

async function handleVerifyPurpose(
  tabId: number,
  pageUrl: string,
  purpose: string,
): Promise<{ ok: true; decision: AccessDecision | null } | { ok: false; error: string }> {
  try {
    const trimmedPurpose = purpose.trim();
    if (!trimmedPurpose) {
      return {
        ok: false,
        error: "Explain how this page helps with your mission before submitting.",
      };
    }

    const [initialTab, goal] = await Promise.all([
      chrome.tabs.get(tabId),
      getActiveGoal(),
    ]);
    if (initialTab.url !== pageUrl) {
      return { ok: true, decision: null };
    }
    if (!goal) {
      return {
        ok: true,
        decision: {
          tabId,
          pageUrl,
          action: "ALLOW",
          basis: "NO_ACTIVE_GOAL",
          reason: "No active goal is set.",
        },
      };
    }

    let page = tabSnapshots.get(tabId);
    if (!page || page.url !== pageUrl) {
      const response: unknown = await chrome.tabs.sendMessage(tabId, {
        type: "activity.request-page-snapshot",
        expectedUrl: pageUrl,
      });
      if (isRecord(response) && isPageSnapshot(response.snapshot)) {
        page = response.snapshot;
        tabSnapshots.set(tabId, page);
      }
    }
    if (!page || page.url !== pageUrl) {
      return {
        ok: false,
        error: "Could not read the current page contents to verify your purpose.",
      };
    }

    const verification = await verifyPagePurpose(page, goal, trimmedPurpose);
    const [currentTab, currentGoal, focusedWindow] = await Promise.all([
      chrome.tabs.get(tabId),
      getActiveGoal(),
      chrome.windows.getLastFocused(),
    ]);
    if (
      currentTab.url !== pageUrl ||
      JSON.stringify(currentGoal) !== JSON.stringify(goal)
    ) {
      return { ok: true, decision: null };
    }

    const classification = {
      verdict:
        verification.verdict === "ALLOW"
          ? ("RELEVANT" as const)
          : ("IRRELEVANT" as const),
      confidence: verification.confidence,
      reason: verification.reason,
    };
    const decision: AccessDecision = {
      tabId,
      pageUrl,
      action: verification.verdict,
      basis: classification.verdict,
      reason: verification.reason,
      classification,
    };

    reviewOutcomes.set(getReviewKey(tabId, pageUrl, goal), decision);
    if (currentTab.active && currentTab.windowId === focusedWindow.id) {
      latestDecision = decision;
    }
    await activityManager.recordClassification(tabId, page, goal, classification);

    return { ok: true, decision };
  } catch (error) {
    const message =
      error instanceof Error && error.message.trim()
        ? error.message
        : "Purpose verification failed.";
    console.error("[Goalie] Purpose verification failed:", message);
    return { ok: false, error: message };
  }
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!isRecord(message) || typeof message.type !== "string") {
    return;
  }

  if (message.type === "dashboard.get") {
    void handleDashboardRequest().then((response) => sendResponse(response));
    return true;
  }

  const tabId = sender.tab?.id;
  if (typeof tabId !== "number") {
    return;
  }

  if (message.type === "access.verify-purpose") {
    if (
      typeof message.pageUrl !== "string" ||
      typeof message.purpose !== "string"
    ) {
      sendResponse({ ok: false, error: "Invalid purpose verification request." });
      return;
    }
    void handleVerifyPurpose(tabId, message.pageUrl, message.purpose).then(
      (response) => sendResponse(response),
    );
    return true;
  }

  let operation: Promise<void>;
  try {
    if (message.type === "activity.page-snapshot") {
      if (!isPageSnapshot(message.snapshot)) {
        throw new Error("Activity Manager received an invalid page snapshot.");
      }
      if (
        typeof sender.tab?.url === "string" &&
        sender.tab.url !== message.snapshot.url
      ) {
        operation = Promise.resolve();
      } else {
        operation =
          sender.tab?.active === false
            ? activityManager.recordPageSnapshot(tabId, message.snapshot)
            : evaluatePageSnapshot(tabId, message.snapshot).then(() => undefined);
      }
    } else if (message.type === "activity.page-classified") {
      if (
        !isPageSnapshot(message.snapshot) ||
        !isRelevanceClassification(message.classification)
      ) {
        throw new Error("Activity Manager received an invalid page classification.");
      }
      const goal = validateGoal(message.goal);
      operation = activityManager.recordClassification(
        tabId,
        message.snapshot,
        goal,
        message.classification,
      );
    } else {
      return;
    }
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "Activity tracking failed.";
    sendResponse({ ok: false, error: message });
    return;
  }

  void operation.then(
    () => sendResponse({ ok: true }),
    (error: unknown) => {
      const message =
        error instanceof Error ? error.message : "Activity tracking failed.";
      console.error("[Goalie] Activity update failed:", error);
      sendResponse({ ok: false, error: message });
    },
  );
  return true;
});
