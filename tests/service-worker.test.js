import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";

class EventHook {
  listeners = [];

  addListener(listener) {
    this.listeners.push(listener);
  }
}

const goal = {
  title: "Learn Dynamic Programming",
  description: "Understand and practise dynamic programming.",
  relevant_topics: ["Memoization", "Tabulation"],
  subtasks: ["Study memoization."],
  keywords: ["dynamic programming", "memoization"],
};

function snapshot(url, title = "A page with enough useful content") {
  return {
    url,
    domain: new URL(url).hostname,
    title,
    description: "A sufficiently detailed page description.",
    headings: ["Overview"],
    text: "This page contains enough text to pass the classifier evidence check.",
    language: "en",
  };
}

function ollamaResponse(classification) {
  return new Response(
    JSON.stringify({
      message: { content: JSON.stringify(classification) },
    }),
    { status: 200, headers: { "Content-Type": "application/json" } },
  );
}

async function createWorker(options = {}) {
  const storedValues = {
    activeGoal: goal,
  };
  const sentMessages = [];
  const scriptInjections = [];
  let contentScriptInjected = false;
  const errors = [];
  const localChanges = new EventHook();
  const tabEvents = {
    onActivated: new EventHook(),
    onUpdated: new EventHook(),
    onRemoved: new EventHook(),
  };
  const runtimeEvents = {
    onMessage: new EventHook(),
    onStartup: new EventHook(),
  };
  const windowsEvents = { onFocusChanged: new EventHook() };
  const tab = {
    id: 21,
    url: "https://start.example/",
    active: true,
    windowId: 3,
  };
  let fetchCount = 0;

  const chrome = {
    storage: {
      local: {
        async get(keys) {
          const names = Array.isArray(keys) ? keys : [keys];
          return Object.fromEntries(
            names
              .filter((name) => Object.hasOwn(storedValues, name))
              .map((name) => [name, storedValues[name]]),
          );
        },
        async set(items) {
          Object.assign(storedValues, items);
        },
        async remove(keys) {
          for (const key of keys) {
            delete storedValues[key];
          }
        },
      },
      onChanged: localChanges,
    },
    tabs: {
      ...tabEvents,
      async get(id) {
        if (id !== tab.id) {
          throw new Error("No such tab.");
        }
        return { ...tab };
      },
      async query(query) {
        return tab.active && tab.windowId === query.windowId ? [{ ...tab }] : [];
      },
      async sendMessage(tabId, message) {
        sentMessages.push({ tabId, message });
        if (message.type === "activity.request-page-snapshot") {
          if (options.missingContentScript && !contentScriptInjected) {
            throw new Error("Could not establish connection. Receiving end does not exist.");
          }
          if (options.missingContentScript) {
            return { snapshot: snapshot(tab.url, "An already open page") };
          }
          return { snapshot: null };
        }
        return { ok: true };
      },
    },
    scripting: {
      async executeScript(details) {
        scriptInjections.push(details);
        contentScriptInjected = true;
      },
    },
    windows: {
      ...windowsEvents,
      async getLastFocused() {
        return { id: 3 };
      },
    },
    runtime: runtimeEvents,
  };

  const fetcher = async (_url, init) => {
    fetchCount += 1;
    const request = JSON.parse(init.body);
    const input = JSON.parse(request.messages[1].content);
    if (options.fetcher) {
      return options.fetcher(input.page, fetchCount);
    }
    return ollamaResponse({
      verdict: "IRRELEVANT",
      confidence: 0.96,
      reason: "The page does not help with the goal.",
    });
  };

  const context = {
    chrome,
    console: {
      debug() {},
      error(...args) {
        errors.push(args);
      },
    },
    fetch: fetcher,
    crypto: webcrypto,
    TextEncoder,
    URL,
    AbortController,
    Response,
    setTimeout,
    clearTimeout,
    Date,
    JSON,
    Promise,
    Object,
    Array,
    Map,
  };
  runInNewContext(
    readFileSync("dist/service-worker.js", "utf8"),
    context,
  );
  await new Promise((resolve) => setTimeout(resolve, 0));

  const activityListener = runtimeEvents.onMessage.listeners[1];
  async function sendSnapshot(page) {
    tab.url = page.url;
    return new Promise((resolve) => {
      activityListener(
        { type: "activity.page-snapshot", snapshot: page },
        { tab: { ...tab } },
        resolve,
      );
    });
  }

  return {
    errors,
    fetchCount: () => fetchCount,
    sentMessages,
    scriptInjections,
    sendSnapshot,
    tab,
  };
}

test("injects the content script into an already-open active web tab", async () => {
  const worker = await createWorker({ missingContentScript: true });
  for (
    let attempt = 0;
    attempt < 100 &&
    !worker.sentMessages.some((entry) => entry.message.type === "access.decision");
    attempt += 1
  ) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }

  assert.equal(worker.scriptInjections.length, 1);
  assert.equal(worker.scriptInjections[0].target.tabId, worker.tab.id);
  assert.deepEqual([...worker.scriptInjections[0].files], ["content-script.js"]);
  assert.equal(worker.fetchCount(), 1);
  assert.equal(
    worker.sentMessages.some((entry) => entry.message.type === "access.decision"),
    true,
  );
});

test("sends block, allow, uncertain, and fail-open decisions to the correct tab", async () => {
  const worker = await createWorker({
    fetcher: async (page) => {
      if (page.url.endsWith("/relevant")) {
        return ollamaResponse({
          verdict: "RELEVANT",
          confidence: 0.9,
          reason: "The page supports the goal.",
        });
      }
      if (page.url.endsWith("/uncertain")) {
        return ollamaResponse({
          verdict: "UNCERTAIN",
          confidence: 0.4,
          reason: "The page purpose is unclear.",
        });
      }
      if (page.url.endsWith("/failure")) {
        throw new Error("Ollama unavailable.");
      }
      return ollamaResponse({
        verdict: "IRRELEVANT",
        confidence: 0.95,
        reason: "The page does not help with the goal.",
      });
    },
  });

  const cases = [
    ["/irrelevant", "BLOCK", "IRRELEVANT"],
    ["/relevant", "ALLOW", "RELEVANT"],
    ["/uncertain", "REVIEW", "UNCERTAIN"],
    ["/failure", "ALLOW", "CLASSIFICATION_ERROR"],
  ];
  for (const [path, action, basis] of cases) {
    const page = snapshot(`https://example.com${path}`);
    const response = await worker.sendSnapshot(page);
    assert.deepEqual({ ...response }, { ok: true });
    const delivered = worker.sentMessages.findLast(
      (entry) => entry.message.type === "access.decision",
    );
    assert.equal(delivered.tabId, worker.tab.id);
    assert.equal(delivered.message.decision.action, action);
    assert.equal(delivered.message.decision.basis, basis);
    assert.equal(delivered.message.goal.title, goal.title);
  }
  assert.equal(worker.errors.length, 1);
});

test("ignores an irrelevant classification after its tab navigates", async () => {
  let resolveClassification;
  const oldUrl = "https://example.com/old";
  const worker = await createWorker({
    fetcher: async () =>
      new Promise((resolve) => {
        resolveClassification = resolve;
      }),
  });

  const resultPromise = worker.sendSnapshot(snapshot(oldUrl));
  for (let attempt = 0; attempt < 20 && !resolveClassification; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
  assert.equal(typeof resolveClassification, "function");

  worker.tab.url = "https://example.com/new";
  resolveClassification(
    ollamaResponse({
      verdict: "IRRELEVANT",
      confidence: 0.95,
      reason: "The old page does not help with the goal.",
    }),
  );
  assert.deepEqual({ ...(await resultPromise) }, { ok: true });
  assert.equal(
    worker.sentMessages.some(
      (entry) =>
        entry.message.type === "access.decision" &&
        entry.message.decision.pageUrl === oldUrl,
    ),
    false,
  );
});
