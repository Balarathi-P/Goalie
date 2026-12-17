import assert from "node:assert/strict";
import test from "node:test";
import {
  ActivityManager,
  getGoalId,
} from "../src/activity-manager.ts";

const goalA = {
  title: "Learn Dynamic Programming",
  description: "Understand and practise core dynamic programming techniques.",
  relevant_topics: ["Memoization", "Tabulation"],
  subtasks: ["Learn memoization", "Practise tabulation"],
  keywords: ["dynamic programming", "DP", "memoization"],
};

const goalB = {
  ...goalA,
  title: "Learn Rust ownership",
  description: "Understand Rust ownership and borrowing.",
};

function page(url, title = "Example page") {
  return {
    url,
    domain: new URL(url).hostname,
    title,
    description: "A test page.",
    headings: ["Overview"],
    text: "Useful test content.",
    language: "en",
  };
}

class FakeEvent {
  listeners = [];

  addListener(listener) {
    this.listeners.push(listener);
  }

  emit(...args) {
    for (const listener of this.listeners) {
      listener(...args);
    }
  }
}

function createStorage(sharedValues = {}) {
  const onChanged = new FakeEvent();
  return {
    values: sharedValues,
    onChanged,
    local: {
      async get(key) {
        return Object.prototype.hasOwnProperty.call(sharedValues, key)
          ? { [key]: structuredClone(sharedValues[key]) }
          : {};
      },
      async set(items) {
        Object.assign(sharedValues, structuredClone(items));
      },
    },
  };
}

function createChromeMock({
  sharedValues,
  now,
  getGoal = () => goalA,
} = {}) {
  const storage = createStorage(sharedValues);
  const onActivated = new FakeEvent();
  const onUpdated = new FakeEvent();
  const onRemoved = new FakeEvent();
  const onFocusChanged = new FakeEvent();
  const onStartup = new FakeEvent();
  const activeTabs = new Map();
  const snapshots = new Map();
  const sentMessages = [];
  let focusedWindowId = 1;

  const api = {
    storage: {
      local: storage.local,
      onChanged: storage.onChanged,
    },
    tabs: {
      onActivated,
      onUpdated,
      onRemoved,
      async query({ active, windowId }) {
        if (!active || activeTabs.get(windowId) === undefined) {
          return [];
        }
        return [{ id: activeTabs.get(windowId) }];
      },
      async sendMessage(tabId, message) {
        sentMessages.push({ tabId, message });
        return { snapshot: snapshots.get(tabId) ?? null };
      },
    },
    windows: {
      onFocusChanged,
      async getLastFocused() {
        return { id: focusedWindowId };
      },
    },
    runtime: { onStartup },
  };

  const options = {
    now: () => now.value,
    createId: (() => {
      let nextId = 0;
      return () => `activity-${++nextId}`;
    })(),
  };
  const manager = new ActivityManager(api, async () => getGoal(), options);

  return {
    api,
    manager,
    storage,
    activeTabs,
    snapshots,
    sentMessages,
    setFocus(windowId) {
      focusedWindowId = windowId;
    },
    emitActivation(tabId, windowId = 1) {
      activeTabs.set(windowId, tabId);
      onActivated.emit({ tabId, windowId });
    },
    emitFocusChange(windowId) {
      focusedWindowId = windowId;
      onFocusChanged.emit(windowId);
    },
    emitUrlUpdate(tabId, url) {
      onUpdated.emit(tabId, { url }, { url });
    },
    emitTabRemoved(tabId) {
      onRemoved.emit(tabId);
    },
    emitStartup() {
      onStartup.emit();
    },
  };
}

async function settle(manager) {
  await new Promise((resolve) => setTimeout(resolve, 0));
  await manager.whenIdle();
}

async function startOnPage(mock, now, tabId = 10, pageUrl = "https://example.com/a") {
  mock.activeTabs.set(1, tabId);
  mock.snapshots.set(tabId, page(pageUrl));
  await mock.manager.install();
  await settle(mock.manager);
  return page(pageUrl);
}

test("records a page visit with goal, metadata, verdict, and estimated duration", async () => {
  const now = { value: 1_000 };
  const mock = createChromeMock({ now });
  const snapshot = await startOnPage(mock, now);
  const goal = goalA;
  await mock.manager.recordClassification(10, snapshot, goal, {
    verdict: "RELEVANT",
    confidence: 0.9,
    reason: "Useful tutorial.",
  });

  now.value += 45_000;
  mock.emitActivation(11);
  await settle(mock.manager);

  const [record] = await mock.manager.getActivityRecords();
  assert.equal(record.id, "activity-1");
  assert.equal(record.goalId, await getGoalId(goalA));
  assert.equal(record.url, snapshot.url);
  assert.equal(record.domain, "example.com");
  assert.equal(record.title, snapshot.title);
  assert.equal(record.verdict, "RELEVANT");
  assert.equal(record.visitStartedAt, 1_000);
  assert.equal(record.visitEndedAt, 46_000);
  assert.equal(record.estimatedActiveTabDurationMs, 45_000);
});

test("switching tabs closes one visit before starting the next", async () => {
  const now = { value: 5_000 };
  const mock = createChromeMock({ now });
  await startOnPage(mock, now);

  now.value += 20_000;
  mock.snapshots.set(11, page("https://other.example/b"));
  mock.emitActivation(11);
  await settle(mock.manager);

  const records = await mock.manager.getActivityRecords();
  assert.equal(records.length, 1);
  assert.equal(records[0].estimatedActiveTabDurationMs, 20_000);
  assert.equal((await mock.manager.getActivitySummary()).visitCount, 2);
});

test("window focus loss stops time tracking", async () => {
  const now = { value: 100 };
  const mock = createChromeMock({ now });
  await startOnPage(mock, now);

  now.value += 12_000;
  mock.emitFocusChange(-1);
  await settle(mock.manager);
  now.value += 30_000;

  const [record] = await mock.manager.getActivityRecords();
  assert.equal(record.estimatedActiveTabDurationMs, 12_000);
  assert.equal((await mock.manager.getActivitySummary()).totalTrackedTimeMs, 12_000);
});

test("closing the active tab finalizes its visit", async () => {
  const now = { value: 100 };
  const mock = createChromeMock({ now });
  await startOnPage(mock, now);

  now.value += 7_000;
  mock.emitTabRemoved(10);
  await settle(mock.manager);

  const [record] = await mock.manager.getActivityRecords();
  assert.equal(record.estimatedActiveTabDurationMs, 7_000);
  assert.equal((await mock.manager.getActivitySummary()).visitCount, 1);
});

test("repeated URL updates do not create duplicate visits", async () => {
  const now = { value: 1_000 };
  const mock = createChromeMock({ now });
  await startOnPage(mock, now);

  mock.emitUrlUpdate(10, "https://example.com/a");
  mock.emitUrlUpdate(10, "https://example.com/a");
  await settle(mock.manager);
  now.value += 3_000;
  mock.emitActivation(11);
  await settle(mock.manager);

  const records = await mock.manager.getActivityRecords();
  assert.equal(records.length, 1);
  assert.equal(records[0].url, "https://example.com/a");
});

test("requests a fresh snapshot for the URL reported by navigation", async () => {
  const now = { value: 1_000 };
  const mock = createChromeMock({ now });
  await startOnPage(mock, now);
  const nextUrl = "https://example.com/next";
  mock.snapshots.set(10, page(nextUrl, "Next page"));

  mock.emitUrlUpdate(10, nextUrl);
  await settle(mock.manager);

  assert.ok(
    mock.sentMessages.some(
      ({ tabId, message }) =>
        tabId === 10 &&
        message.type === "activity.request-page-snapshot" &&
        message.expectedUrl === nextUrl,
    ),
  );
  const current = await mock.manager.getCurrentActivityRecord();
  assert.equal(current.url, nextUrl);
});

test("provides the active visit without closing or duplicating it", async () => {
  const now = { value: 1_000 };
  const mock = createChromeMock({ now });
  const snapshot = await startOnPage(mock, now);
  await mock.manager.recordClassification(10, snapshot, goalA, {
    verdict: "RELEVANT",
    confidence: 0.9,
    reason: "Useful tutorial.",
  });
  now.value += 2_500;

  const current = await mock.manager.getCurrentActivityRecord();
  assert.equal(current.url, snapshot.url);
  assert.equal(current.verdict, "RELEVANT");
  assert.equal(current.estimatedActiveTabDurationMs, 2_500);
  assert.deepEqual(await mock.manager.getActivityRecords(), []);
});

test("restores an active visit across a service worker restart", async () => {
  const now = { value: 2_000 };
  const sharedValues = {};
  const first = createChromeMock({ sharedValues, now });
  await startOnPage(first, now);
  now.value += 15_000;

  const restarted = createChromeMock({ sharedValues, now });
  restarted.activeTabs.set(1, 10);
  restarted.snapshots.set(10, page("https://example.com/a"));
  await restarted.manager.install();
  now.value += 10_000;
  restarted.emitActivation(11);
  await settle(restarted.manager);

  const [record] = await restarted.manager.getActivityRecords();
  assert.equal(record.estimatedActiveTabDurationMs, 25_000);
});

test("summarizes time separately for each relevance verdict and goal", async () => {
  const now = { value: 0 };
  const mock = createChromeMock({ now });
  const snapshotA = await startOnPage(mock, now);

  await mock.manager.recordClassification(10, snapshotA, goalA, {
    verdict: "RELEVANT",
    confidence: 0.9,
    reason: "Relevant.",
  });
  now.value += 1_000;
  mock.emitActivation(11);
  await settle(mock.manager);

  await mock.manager.recordClassification(
    11,
    page("https://example.com/b"),
    goalA,
    { verdict: "IRRELEVANT", confidence: 0.9, reason: "Unrelated." },
  );
  now.value += 2_000;
  mock.emitActivation(12);
  await settle(mock.manager);

  await mock.manager.recordClassification(
    12,
    page("https://example.com/c"),
    goalA,
    { verdict: "UNCERTAIN", confidence: 0.2, reason: "Sparse page." },
  );
  mock.snapshots.set(13, page("https://example.com/d"));
  now.value += 3_000;
  mock.emitActivation(13);
  await settle(mock.manager);

  const summary = await mock.manager.getActivitySummary();
  assert.equal(summary.relevantTimeMs, 1_000);
  assert.equal(summary.irrelevantTimeMs, 2_000);
  assert.equal(summary.uncertainTimeMs, 3_000);
  assert.equal(summary.visitCount, 4);
  assert.equal(summary.byGoal[await getGoalId(goalA)].totalTrackedTimeMs, 6_000);
});

test("a changed active goal starts a separate visit for the new goal", async () => {
  const now = { value: 10_000 };
  let currentGoal = goalA;
  const mock = createChromeMock({ now, getGoal: () => currentGoal });
  const snapshot = await startOnPage(mock, now);

  now.value += 5_000;
  currentGoal = goalB;
  mock.storage.onChanged.emit(
    { activeGoal: { newValue: goalB } },
    "local",
  );
  await settle(mock.manager);
  now.value += 8_000;
  mock.emitActivation(11);
  await settle(mock.manager);

  const records = await mock.manager.getActivityRecords();
  assert.equal(records.length, 2);
  assert.equal(records[0].goalId, await getGoalId(goalA));
  assert.equal(records[0].estimatedActiveTabDurationMs, 5_000);
  assert.equal(records[1].goalId, await getGoalId(goalB));
  assert.equal(records[1].url, snapshot.url);
  assert.equal(records[1].estimatedActiveTabDurationMs, 8_000);
});

test("empty activity history returns zero totals", async () => {
  const now = { value: 0 };
  const mock = createChromeMock({ now, getGoal: () => null });
  await mock.manager.install();

  assert.deepEqual(await mock.manager.getActivityRecords(), []);
  assert.deepEqual(await mock.manager.getActivitySummary(), {
    totalTrackedTimeMs: 0,
    relevantTimeMs: 0,
    irrelevantTimeMs: 0,
    uncertainTimeMs: 0,
    visitCount: 0,
    byGoal: {},
  });
});
