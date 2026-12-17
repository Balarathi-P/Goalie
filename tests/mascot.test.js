import assert from "node:assert/strict";
import test from "node:test";
import { JSDOM } from "jsdom";
import {
  DEFAULT_INACTIVITY_THRESHOLD_MS,
  REACTION_DURATIONS_MS,
  computeMascotState,
} from "../src/mascot-state.ts";
import { createMascot } from "../src/mascot.ts";

const goal = {
  title: "Learn Dynamic Programming",
  description: "Understand memoization and tabulation.",
  relevant_topics: ["Dynamic programming"],
  subtasks: ["Study memoization.", "Solve 3 problems."],
  keywords: ["DP", "memoization"],
};

function record(verdict, endedAt = 1_000) {
  return {
    id: `visit-${verdict}-${endedAt}`,
    goalId: "goal-1",
    url: "https://example.com/",
    domain: "example.com",
    title: "Page",
    verdict,
    visitStartedAt: endedAt - 1_000,
    visitEndedAt: endedAt,
    estimatedActiveTabDurationMs: 1_000,
  };
}

function decision(verdict, basis = verdict) {
  return {
    tabId: 1,
    pageUrl: "https://example.com/",
    action: verdict === "RELEVANT" ? "ALLOW" : verdict === "IRRELEVANT" ? "BLOCK" : "REVIEW",
    basis,
    reason: "Test reason",
    classification: { verdict, confidence: 0.9, reason: "Test reason" },
  };
}

function createFakeClock(start = 10_000) {
  let time = start;
  let nextId = 1;
  const timers = new Map();
  return {
    now: () => time,
    setTimer(fn, delay) {
      const id = nextId++;
      timers.set(id, { fn, runAt: time + delay });
      return id;
    },
    clearTimer(id) {
      timers.delete(id);
    },
    advance(ms) {
      time += ms;
      for (const [id, entry] of Array.from(timers.entries())) {
        if (entry.runAt <= time) {
          timers.delete(id);
          entry.fn();
        }
      }
    },
  };
}

function mountMascot(clock) {
  const dom = new JSDOM(
    `<div id="strip"><span id="label"></span><svg id="mascot" viewBox="0 0 16 16"></svg></div>`,
  );
  const svg = dom.window.document.querySelector("#mascot");
  const statusLabel = dom.window.document.querySelector("#label");
  const statusStrip = dom.window.document.querySelector("#strip");
  const controller = createMascot({
    svg,
    statusLabel,
    statusStrip,
    now: clock.now,
    setTimer: clock.setTimer,
    clearTimer: clock.clearTimer,
  });
  return { dom, svg, statusLabel, statusStrip, controller };
}

test("computes and renders all eight mascot states", () => {
  const clock = createFakeClock(10_000);
  const { svg, statusLabel, statusStrip, controller } = mountMascot(clock);

  const scenarios = [
    {
      expected: "idle",
      input: { goal: null, completed: false, latestDecision: null, recentActivity: [] },
    },
    {
      expected: "focused",
      input: {
        goal,
        completed: false,
        latestDecision: decision("RELEVANT"),
        recentActivity: [record("RELEVANT", 10_000)],
        lastActivityAt: 10_000,
      },
    },
    {
      expected: "encouraging",
      input: {
        goal,
        completed: false,
        completedSubtasks: [0],
        latestDecision: null,
        recentActivity: [],
        lastActivityAt: 10_000,
      },
    },
    {
      expected: "happy",
      input: {
        goal,
        completed: false,
        completedSubtasks: [0],
        latestDecision: null,
        recentActivity: [],
        lastActivityAt: 10_000,
      },
      event: "subtask.completed",
    },
    {
      expected: "celebrating",
      input: {
        goal,
        completed: true,
        completedSubtasks: [0, 1],
        latestDecision: decision("IRRELEVANT"),
        recentActivity: [record("IRRELEVANT", 10_000)],
        lastActivityAt: 10_000,
      },
    },
    {
      expected: "concerned",
      input: {
        goal,
        completed: false,
        latestDecision: decision("IRRELEVANT"),
        recentActivity: [record("IRRELEVANT", 10_000)],
        lastActivityAt: 10_000,
      },
    },
    {
      expected: "disappointed",
      input: {
        goal,
        completed: false,
        latestDecision: decision("IRRELEVANT"),
        recentActivity: [record("IRRELEVANT", 10_000), record("IRRELEVANT", 8_000)],
        lastActivityAt: 10_000,
      },
    },
    {
      expected: "sleeping",
      input: {
        goal,
        completed: false,
        latestDecision: decision("RELEVANT"),
        recentActivity: [record("RELEVANT", 10_000)],
        lastActivityAt: 10_000 - DEFAULT_INACTIVITY_THRESHOLD_MS,
      },
    },
  ];

  for (const scenario of scenarios) {
    assert.ok(svg.querySelector(`.face-${scenario.expected}`));
    const result = scenario.event
      ? controller.triggerReaction(scenario.event, scenario.input)
      : controller.update(scenario.input);
    assert.equal(result.state, scenario.expected);
    assert.equal(svg.dataset.state, scenario.expected);
    assert.equal(statusStrip.dataset.state, scenario.expected);
    assert.ok(statusLabel.textContent.length > 0);
    // Reset any temporary reaction between scenarios
    clock.advance(REACTION_DURATIONS_MS.celebrating + 1);
  }
  controller.destroy();
});

test("temporary happy reaction returns to encouraging base state after expiring", () => {
  const clock = createFakeClock(1_000);
  const { controller, svg } = mountMascot(clock);
  const input = {
    goal,
    completed: false,
    completedSubtasks: [0],
    latestDecision: null,
    recentActivity: [],
    lastActivityAt: 1_000,
  };

  controller.triggerReaction("subtask.completed", input);
  assert.equal(controller.getState(), "happy");
  assert.equal(svg.dataset.state, "happy");

  clock.advance(REACTION_DURATIONS_MS.happy);
  assert.equal(controller.getState(), "encouraging");
  assert.equal(svg.dataset.state, "encouraging");
  controller.destroy();
});

test("high-priority events override lower-priority reactions and browsing", () => {
  const clock = createFakeClock(1_000);
  const { controller } = mountMascot(clock);
  const base = {
    goal,
    completed: false,
    completedSubtasks: [0],
    latestDecision: decision("IRRELEVANT"),
    recentActivity: [record("IRRELEVANT", 1_000)],
    lastActivityAt: 1_000,
  };

  controller.triggerReaction("subtask.completed", base);
  assert.equal(controller.getState(), "happy");

  // Lower-priority distraction must not displace active happy reaction
  controller.triggerReaction("activity.irrelevant", base);
  assert.equal(controller.getState(), "happy");

  // Goal completion overrides everything
  controller.triggerReaction("goal.completed", { ...base, completed: true });
  assert.equal(controller.getState(), "celebrating");

  clock.advance(REACTION_DURATIONS_MS.celebrating + 1);
  assert.equal(controller.getState(), "celebrating");
  controller.destroy();
});

test("relevant browsing alone does not trigger happy or mark subtasks complete", () => {
  const presentation = computeMascotState({
    goal,
    completed: false,
    completedSubtasks: [],
    latestDecision: decision("RELEVANT"),
    recentActivity: [record("RELEVANT", 5_000)],
    lastActivityAt: 5_000,
    now: 5_000,
  });
  assert.equal(presentation.state, "focused");
});
