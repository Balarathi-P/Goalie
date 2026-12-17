import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { JSDOM } from "jsdom";

const goal = {
  title: "Learn Dynamic Programming",
  description: "Understand and practise core dynamic programming techniques.",
  relevant_topics: ["Memoization", "Tabulation"],
  subtasks: ["Compare memoization and tabulation.", "Solve 5 beginner problems."],
  keywords: ["dynamic programming", "DP", "memoization"],
};

const activity = {
  id: "visit-1",
  goalId: "goal-1",
  url: "https://example.com/dp",
  domain: "example.com",
  title: "Dynamic Programming Tutorial",
  verdict: "RELEVANT",
  visitStartedAt: 1_700_000_000_000,
  visitEndedAt: 1_700_000_062_000,
  estimatedActiveTabDurationMs: 62_000,
};

function dashboardData(overrides = {}) {
  return {
    ok: true,
    goal,
    completed: false,
    summary: {
      totalTrackedTimeMs: 120_000,
      relevantTimeMs: 62_000,
      irrelevantTimeMs: 40_000,
      uncertainTimeMs: 18_000,
      visitCount: 3,
      byGoal: {
        "goal-1": {
          totalTrackedTimeMs: 120_000,
          relevantTimeMs: 62_000,
          irrelevantTimeMs: 40_000,
          uncertainTimeMs: 18_000,
          visitCount: 3,
        },
      },
    },
    currentActivity: activity,
    recentActivity: [activity],
    latestDecision: {
      tabId: 7,
      pageUrl: activity.url,
      action: "ALLOW",
      basis: "RELEVANT",
      reason: "This tutorial helps with the goal.",
      classification: {
        verdict: "RELEVANT",
        confidence: 0.94,
        reason: "This tutorial helps with the goal.",
      },
    },
    ...overrides,
  };
}

async function loadPopup({ failDashboard = false, initialGoal = goal } = {}) {
  const dom = new JSDOM(readFileSync("popup.html", "utf8"), {
    url: "chrome-extension://test/popup.html",
    runScripts: "outside-only",
  });
  const { window } = dom;
  const requests = [];
  let currentGoal = initialGoal;
  let completed = false;
  let completedSubtasks = [];
  let dashboard = dashboardData();

  window.chrome = {
    runtime: {
      async sendMessage(request) {
        requests.push(request);
        switch (request.type) {
          case "dashboard.get":
            if (failDashboard) {
              throw new Error("Background service worker is unavailable.");
            }
            return {
              ...dashboard,
              goal: currentGoal,
              completed,
              completedSubtasks,
            };
          case "goal.generate":
            currentGoal = {
              ...goal,
              title: request.input,
            };
            completed = false;
            completedSubtasks = [];
            return { ok: true, goal: currentGoal, completed, completedSubtasks };
          case "goal.subtask.toggle":
            if (request.completed) {
              completedSubtasks = Array.from(new Set([...completedSubtasks, request.index]));
            } else {
              completedSubtasks = completedSubtasks.filter((i) => i !== request.index);
            }
            completed = currentGoal && completedSubtasks.length === currentGoal.subtasks.length;
            return { ok: true, goal: currentGoal, completed, completedSubtasks };
          case "goal.complete":
            completed = true;
            completedSubtasks = currentGoal ? currentGoal.subtasks.map((_, i) => i) : [];
            return { ok: true, goal: currentGoal, completed, completedSubtasks };
          case "goal.clear":
            currentGoal = null;
            completed = false;
            completedSubtasks = [];
            return { ok: true, goal: null, completed, completedSubtasks };
          default:
            throw new Error(`Unexpected request: ${request.type}`);
        }
      },
    },
  };
  window.eval(readFileSync("dist/popup.js", "utf8"));
  await new Promise((resolve) => setTimeout(resolve, 0));
  return { dom, window, requests, dashboard, setDashboard(value) { dashboard = value; } };
}

test("renders the mission, focus stats, recent activity, and mascot state", async () => {
  const { window } = await loadPopup();

  assert.equal(
    window.document.querySelector("#active-goal h3").textContent,
    goal.title,
  );
  assert.deepEqual(
    [...window.document.querySelectorAll(".subtask-list li")].map(
      (item) => item.textContent,
    ),
    goal.subtasks,
  );
  assert.equal(window.document.querySelector("#relevant-time").textContent, "1m");
  assert.equal(window.document.querySelector("#total-time").textContent, "2m");
  assert.equal(
    window.document.querySelector("#recent-list a").textContent,
    activity.title,
  );
  assert.equal(window.document.querySelector("#mascot").dataset.state, "focused");
  assert.equal(window.document.querySelector("#mascot-status").textContent, "ON QUEST");
  assert.equal(
    window.document.querySelector("#current-page-status").textContent,
    "RELEVANT · ALLOW",
  );
  assert.equal(
    window.document.querySelector("#current-page a").textContent,
    activity.title,
  );
});

test("creates/replaces a mission, marks it complete, and clears it", async () => {
  const { window, requests } = await loadPopup();
  const addButton = window.document.querySelector("#add-mission-button");
  assert.ok(addButton);
  assert.equal(window.document.querySelector(".controls-panel"), null);

  addButton.click();
  assert.equal(
    window.document.querySelector("#replace-confirmation").hidden,
    false,
  );
  assert.equal(window.document.querySelector("#goal-form").hidden, true);

  window.document.querySelector("#cancel-replace-button").click();
  assert.equal(window.document.querySelector("#replace-confirmation").hidden, true);
  assert.equal(window.document.querySelector("#active-goal h3").textContent, goal.title);
  assert.equal(requests.some((request) => request.type === "goal.clear"), false);

  addButton.click();
  window.document.querySelector("#confirm-replace-button").click();
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.ok(requests.some((request) => request.type === "goal.clear"));
  assert.equal(window.document.querySelector("#goal-form").hidden, false);
  assert.equal(window.document.querySelector("#mission-badge").textContent, "NO MISSION");

  const input = window.document.querySelector("#goal-input");
  input.value = "Build a small Rust CLI";
  window.document
    .querySelector("#goal-form")
    .dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true }));
  await new Promise((resolve) => setTimeout(resolve, 0));

  assert.equal(
    requests.find((request) => request.type === "goal.generate").input,
    "Build a small Rust CLI",
  );
  assert.equal(window.document.querySelector("#active-goal h3").textContent, "Build a small Rust CLI");
  assert.equal(window.document.querySelector("#goal-form").hidden, true);

  window.document.querySelector("#complete-button").click();
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.ok(requests.some((request) => request.type === "goal.complete"));
  assert.equal(window.document.querySelector("#mission-badge").textContent, "COMPLETE");
  assert.equal(window.document.querySelector("#mascot").dataset.state, "celebrating");

  window.document.querySelector("#clear-button").click();
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.ok(requests.some((request) => request.type === "goal.clear"));
  assert.equal(window.document.querySelector("#mission-badge").textContent, "NO MISSION");
  assert.equal(window.document.querySelector("#mascot").dataset.state, "idle");
});

test("the plus button opens mission entry directly when no mission exists", async () => {
  const { window } = await loadPopup({ initialGoal: null });
  window.document.querySelector("#add-mission-button").click();

  assert.equal(window.document.querySelector("#replace-confirmation").hidden, true);
  assert.equal(window.document.querySelector("#goal-form").hidden, false);
});

test("shows an explicit error when dashboard data cannot be loaded", async () => {
  const { window } = await loadPopup({ failDashboard: true });

  assert.match(
    window.document.querySelector("#status").textContent,
    /Background service worker is unavailable/,
  );
  assert.equal(window.document.querySelector("#mission-badge").textContent, "NO MISSION");
  assert.match(
    window.document.querySelector("#recent-list").textContent,
    /No visits yet/,
  );
});

test("renders decisions from a service worker without current-visit data", async () => {
  const { window, setDashboard } = await loadPopup();
  const legacyDashboard = dashboardData();
  delete legacyDashboard.currentActivity;
  setDashboard(legacyDashboard);
  window.document.querySelector("#complete-button").click();
  await new Promise((resolve) => setTimeout(resolve, 0));

  assert.equal(
    window.document.querySelector("#current-page-status").textContent,
    "RELEVANT · ALLOW",
  );
  assert.equal(
    window.document.querySelector("#current-page").textContent.includes(activity.url),
    true,
  );
});
