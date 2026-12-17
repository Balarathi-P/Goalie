import assert from "node:assert/strict";
import test from "node:test";
import {
  clearActiveGoal,
  generateAndSaveGoal,
  isActiveGoalComplete,
  getActiveGoal,
  markActiveGoalComplete,
  replaceActiveGoal,
} from "../src/goal-manager.ts";
import {
  DEFAULT_OLLAMA_MODEL,
  generateGoal,
  OllamaError,
} from "../src/ollama-client.ts";

const generatedGoal = {
  title: "Learn Rust ownership",
  description: "Understand how ownership and borrowing manage memory in Rust.",
  relevant_topics: ["Ownership", "Borrowing", "Lifetimes"],
  subtasks: ["Study move semantics", "Practise borrowing"],
  keywords: ["Rust", "ownership", "borrowing"],
};

function ollamaResponse(goal, status = 200) {
  return new Response(
    JSON.stringify({
      message: { content: typeof goal === "string" ? goal : JSON.stringify(goal) },
    }),
    { status, headers: { "Content-Type": "application/json" } },
  );
}

test("generates a goal with the default model and JSON schema", async () => {
  let requestUrl;
  let requestBody;
  const goal = await generateGoal("Learn Rust ownership", {
    fetcher: async (url, init) => {
      requestUrl = url;
      requestBody = JSON.parse(init.body);
      return ollamaResponse(generatedGoal);
    },
  });

  assert.equal(requestUrl, "http://localhost:11434/api/chat");
  assert.equal(requestBody.model, DEFAULT_OLLAMA_MODEL);
  assert.equal(requestBody.stream, false);
  assert.equal(requestBody.think, false);
  assert.equal(requestBody.messages[1].content, "Learn Rust ownership");
  assert.deepEqual(requestBody.format.required, [
    "title",
    "description",
    "relevant_topics",
    "subtasks",
    "keywords",
  ]);
  assert.deepEqual(goal, generatedGoal);
});

test("uses few-shot examples while keeping simple, constrained, and complex goals distinct", async () => {
  const cases = [
    {
      input: "Understand binary search",
      goal: {
        title: "Understand binary search",
        description: "Learn how binary search narrows a search in sorted data.",
        relevant_topics: ["Binary search", "Sorted arrays"],
        subtasks: [
          "Trace binary search on a sorted list.",
          "Work through one basic example.",
        ],
        keywords: ["search interval", "midpoint selection", "binary-search walkthrough"],
      },
      subtaskCount: 2,
    },
    {
      input: "Learn Dynamic Programming and practise 5 basic problems",
      goal: {
        title: "Learn Dynamic Programming",
        description: "Learn core DP methods and solve 5 basic problems.",
        relevant_topics: ["Dynamic Programming", "Memoization", "Tabulation"],
        subtasks: [
          "Compare memoization and tabulation with a simple example.",
          "Solve 5 beginner-level Dynamic Programming problems.",
          "Review mistakes and choose an approach for each problem.",
        ],
        keywords: ["dynamic programming", "DP", "memoization", "tabulation"],
      },
      subtaskCount: 3,
    },
    {
      input:
        "Build a full-stack e-commerce application with React, Node.js, and PostgreSQL, including product search and checkout.",
      goal: {
        title: "Build a full-stack e-commerce application",
        description:
          "Build an e-commerce app with product search and checkout using React, Node.js, and PostgreSQL.",
        relevant_topics: ["E-commerce", "React", "Node.js", "PostgreSQL"],
        subtasks: [
          "Define product, cart, and order data and API routes.",
          "Implement product search and cart flows in React.",
          "Build Node.js endpoints for products, carts, and checkout.",
          "Persist inventory and orders in PostgreSQL.",
          "Test search, checkout, and failure cases.",
        ],
        keywords: [
          "online store",
          "product catalog",
          "shopping cart",
          "checkout flow",
          "order management",
        ],
      },
      subtaskCount: 5,
    },
    {
      input:
        "Research 3 caching strategies for an intermediate-level report due Friday.",
      goal: {
        title: "Compare three caching strategies",
        description:
          "Prepare an intermediate-level report comparing three caching strategies, due Friday.",
        relevant_topics: ["Caching strategies", "Cache invalidation", "Performance"],
        subtasks: [
          "Choose three strategies and comparison criteria.",
          "Compare them using credible sources.",
          "Write and review the report by Friday.",
        ],
        keywords: [
          "cache-aside",
          "write-through cache",
          "write-back cache",
          "caching benchmarks",
        ],
      },
      subtaskCount: 3,
    },
  ];

  for (const { input, goal: expectedGoal, subtaskCount } of cases) {
    let requestBody;
    const goal = await generateGoal(input, {
      fetcher: async (_url, init) => {
        requestBody = JSON.parse(init.body);
        return ollamaResponse(expectedGoal);
      },
    });

    const prompt = requestBody.messages[0].content;
    assert.equal(requestBody.messages[0].role, "system");
    assert.equal(requestBody.messages[1].role, "user");
    assert.equal(requestBody.messages[1].content, input);
    assert.match(prompt, /Understand binary search/);
    assert.match(prompt, /React, Node\.js, and PostgreSQL/);
    assert.match(prompt, /three caching strategies/);
    assert.match(prompt, /Keywords are search terms for useful pages/);
    assert.match(prompt, /synonyms, alternative names, and related terminology/);
    assert.match(prompt, /tutorials, examples, exercises, instructions, troubleshooting/);
    assert.match(prompt, /Keep keywords distinct from topics/);
    assert.match(prompt, /omit categories that do not apply/);
    assert.deepEqual(goal, expectedGoal);
    assert.equal(goal.subtasks.length, subtaskCount);
  }
});

test("allows a caller to configure the Ollama model", async () => {
  let requestBody;
  await generateGoal("Learn Rust ownership", {
    model: "qwen3:1.7b",
    fetcher: async (_url, init) => {
      requestBody = JSON.parse(init.body);
      return ollamaResponse(generatedGoal);
    },
  });

  assert.equal(requestBody.model, "qwen3:1.7b");
});

test("rejects malformed or schema-invalid model output", async () => {
  await assert.rejects(
    generateGoal("Learn Rust ownership", {
      fetcher: async () => ollamaResponse("{not json"),
    }),
    (error) => error instanceof OllamaError && error.code === "INVALID_RESPONSE",
  );

  await assert.rejects(
    generateGoal("Learn Rust ownership", {
      fetcher: async () => ollamaResponse({ title: "Incomplete" }),
    }),
    (error) => error instanceof OllamaError && error.code === "INVALID_RESPONSE",
  );
});

test("reports a missing Ollama model", async () => {
  await assert.rejects(
    generateGoal("Learn Rust ownership", {
      fetcher: async () =>
        new Response(
          JSON.stringify({ error: "model 'qwen3:0.6b' not found, pull it first" }),
          { status: 404 },
        ),
    }),
    (error) =>
      error instanceof OllamaError && error.code === "MODEL_NOT_INSTALLED",
  );
});

test("reports connection failures and timeouts", async () => {
  await assert.rejects(
    generateGoal("Learn Rust ownership", {
      fetcher: async () => {
        throw new TypeError("fetch failed");
      },
    }),
    (error) =>
      error instanceof OllamaError && error.code === "CONNECTION_FAILED",
  );

  await assert.rejects(
    generateGoal("Learn Rust ownership", {
      timeoutMs: 20,
      fetcher: (_url, init) =>
        new Promise((_resolve, reject) => {
          init.signal.addEventListener(
            "abort",
            () => reject(new DOMException("Aborted", "AbortError")),
            { once: true },
          );
        }),
    }),
    (error) => error instanceof OllamaError && error.code === "TIMEOUT",
  );
});

test("rejects empty input without making an Ollama request", async () => {
  let requested = false;
  await assert.rejects(
    generateGoal(" \n ", {
      fetcher: async () => {
        requested = true;
        return ollamaResponse(generatedGoal);
      },
    }),
    (error) => error instanceof OllamaError && error.code === "EMPTY_INPUT",
  );
  assert.equal(requested, false);
});

test("generates, retrieves, replaces, and clears the active goal", async () => {
  const stored = new Map();
  const originalChrome = Object.getOwnPropertyDescriptor(globalThis, "chrome");
  Object.defineProperty(globalThis, "chrome", {
    configurable: true,
    value: {
      storage: {
        local: {
          async get(key) {
            return stored.has(key) ? { [key]: stored.get(key) } : {};
          },
          async set(values) {
            for (const [key, value] of Object.entries(values)) {
              stored.set(key, value);
            }
          },
          async remove(key) {
            for (const storageKey of Array.isArray(key) ? key : [key]) {
              stored.delete(storageKey);
            }
          },
        },
      },
    },
  });

  try {
    const firstGoal = await generateAndSaveGoal("Learn Rust ownership", {
      fetcher: async () => ollamaResponse(generatedGoal),
    });
    assert.deepEqual(firstGoal, generatedGoal);
    assert.deepEqual(await getActiveGoal(), generatedGoal);
    assert.equal(await isActiveGoalComplete(), false);
    await markActiveGoalComplete();
    assert.equal(await isActiveGoalComplete(), true);

    const replacement = {
      ...generatedGoal,
      title: "Practise graph algorithms",
      keywords: ["graphs", "BFS", "DFS"],
    };
    await replaceActiveGoal(replacement);
    assert.deepEqual(await getActiveGoal(), replacement);
    assert.equal(await isActiveGoalComplete(), false);

    await clearActiveGoal();
    assert.equal(await getActiveGoal(), null);
    assert.equal(await isActiveGoalComplete(), false);
    await assert.rejects(markActiveGoalComplete(), /no active goal/i);
  } finally {
    if (originalChrome) {
      Object.defineProperty(globalThis, "chrome", originalChrome);
    } else {
      delete globalThis.chrome;
    }
  }
});
