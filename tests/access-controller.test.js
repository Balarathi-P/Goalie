import assert from "node:assert/strict";
import test from "node:test";
import { AccessController } from "../src/access-controller.ts";

const goal = {
  title: "Learn Dynamic Programming",
  description: "Understand and practise core dynamic programming techniques.",
  relevant_topics: ["Memoization", "Tabulation"],
  subtasks: ["Learn memoization", "Practise tabulation"],
  keywords: ["dynamic programming", "DP", "memoization"],
};

function pageSnapshot(overrides = {}) {
  return {
    url: "https://example.com/tutorial",
    domain: "example.com",
    title: "Dynamic Programming Tutorial",
    description: "A useful tutorial about dynamic programming techniques.",
    headings: ["Memoization", "Tabulation"],
    text: "The page explains dynamic programming with worked examples.",
    language: "en",
    ...overrides,
  };
}

function classification(verdict) {
  return {
    verdict,
    confidence: 0.9,
    reason: `Classification is ${verdict}.`,
  };
}

function controllerFor(classify, distractionBehavior = "block") {
  return new AccessController({ classify, distractionBehavior });
}

const tab = { id: 12, url: "https://example.com/tutorial" };

test("allows a relevant page", async () => {
  const expectedClassification = classification("RELEVANT");
  const controller = controllerFor(async () => expectedClassification);

  const decision = await controller.evaluate(tab, pageSnapshot(), goal);

  assert.equal(decision.action, "ALLOW");
  assert.equal(decision.basis, "RELEVANT");
  assert.equal(decision.pageUrl, tab.url);
  assert.deepEqual(decision.classification, expectedClassification);
});

test("applies the configured behavior to an irrelevant page", async () => {
  const outcomes = [
    ["block", "BLOCK"],
    ["review", "REVIEW"],
    ["allow", "ALLOW"],
  ];

  for (const [distractionBehavior, expectedAction] of outcomes) {
    const controller = controllerFor(
      async () => classification("IRRELEVANT"),
      distractionBehavior,
    );
    const decision = await controller.evaluate(tab, pageSnapshot(), goal);

    assert.equal(decision.action, expectedAction);
    assert.equal(decision.basis, "IRRELEVANT");
  }
});

test("sends an uncertain page for consideration instead of blocking it", async () => {
  const controller = controllerFor(async () => classification("UNCERTAIN"));

  const decision = await controller.evaluate(tab, pageSnapshot(), goal);

  assert.equal(decision.action, "REVIEW");
  assert.equal(decision.basis, "UNCERTAIN");
});

test("fails open with an explicit error when classification fails", async () => {
  const controller = controllerFor(async () => {
    throw new Error("Ollama timed out.");
  });

  const decision = await controller.evaluate(tab, pageSnapshot(), goal);

  assert.equal(decision.action, "ALLOW");
  assert.equal(decision.basis, "CLASSIFICATION_ERROR");
  assert.equal(decision.error, "Ollama timed out.");
});

test("allows the page without classifying when no active goal exists", async () => {
  let classified = false;
  const controller = controllerFor(async () => {
    classified = true;
    return classification("IRRELEVANT");
  });

  const decision = await controller.evaluate(tab, pageSnapshot(), null);

  assert.equal(classified, false);
  assert.equal(decision.action, "ALLOW");
  assert.equal(decision.basis, "NO_ACTIVE_GOAL");
  assert.equal(decision.pageUrl, tab.url);
});

test("reuses decisions for an unchanged tab page and goal only", async () => {
  let classificationCount = 0;
  const controller = controllerFor(async () => {
    classificationCount += 1;
    return classification("RELEVANT");
  });

  const first = await controller.evaluate(tab, pageSnapshot(), goal);
  const repeated = await controller.evaluate(tab, pageSnapshot(), goal);
  const changedPage = await controller.evaluate(
    tab,
    pageSnapshot({ text: "Updated page content with new information." }),
    goal,
  );
  const anotherTab = await controller.evaluate(
    { ...tab, id: 13 },
    pageSnapshot(),
    goal,
  );

  assert.deepEqual(repeated, first);
  assert.equal(changedPage.action, "ALLOW");
  assert.equal(anotherTab.tabId, 13);
  assert.equal(anotherTab.pageUrl, tab.url);
  assert.equal(classificationCount, 3);
});

test("does not cache classification failures", async () => {
  let classificationCount = 0;
  const controller = controllerFor(async () => {
    classificationCount += 1;
    throw new Error("Temporary classifier failure.");
  });

  await controller.evaluate(tab, pageSnapshot(), goal);
  await controller.evaluate(tab, pageSnapshot(), goal);

  assert.equal(classificationCount, 2);
});
