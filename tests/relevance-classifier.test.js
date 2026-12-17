import assert from "node:assert/strict";
import test from "node:test";
import {
  classifyPageRelevance,
  verifyPagePurpose,
} from "../src/relevance-classifier.ts";
import {
  DEFAULT_OLLAMA_MODEL,
  OllamaError,
} from "../src/ollama-client.ts";

const dynamicProgrammingGoal = {
  title: "Learn Dynamic Programming",
  description: "Understand and practise core dynamic programming techniques.",
  relevant_topics: ["Memoization", "Tabulation", "Knapsack"],
  subtasks: ["Learn memoization", "Practise tabulation"],
  keywords: ["dynamic programming", "DP", "memoization", "tabulation"],
};

function pageSnapshot(overrides = {}) {
  return {
    url: "https://example.com/",
    domain: "example.com",
    title: "",
    description: "",
    headings: [],
    text: "",
    language: "en",
    ...overrides,
  };
}

function ollamaResponse(result, status = 200) {
  return new Response(
    JSON.stringify({
      message: { content: typeof result === "string" ? result : JSON.stringify(result) },
    }),
    { status, headers: { "Content-Type": "application/json" } },
  );
}

const relevantResult = {
  verdict: "RELEVANT",
  confidence: 0.96,
  reason: "The tutorial explains dynamic programming and demonstrates memoization.",
};

test("classifies a Dynamic Programming tutorial as relevant", async () => {
  const page = pageSnapshot({
    url: "https://example.com/dp/knapsack",
    title: "0/1 Knapsack with Dynamic Programming",
    description: "A tutorial on deriving and applying the knapsack recurrence.",
    headings: ["The recurrence", "Memoization and tabulation"],
    text: "Follow a worked example that solves the 0/1 knapsack problem with dynamic programming.",
  });
  let requestUrl;
  let requestBody;

  const result = await classifyPageRelevance(page, dynamicProgrammingGoal, {
    fetcher: async (url, init) => {
      requestUrl = url;
      requestBody = JSON.parse(init.body);
      return ollamaResponse(relevantResult);
    },
  });

  assert.equal(requestUrl, "http://localhost:11434/api/chat");
  assert.equal(requestBody.model, DEFAULT_OLLAMA_MODEL);
  assert.deepEqual(requestBody.format.required, [
    "reason",
    "verdict",
    "confidence",
  ]);
  assert.deepEqual(requestBody.format.properties.verdict.enum, [
    "RELEVANT",
    "IRRELEVANT",
    "UNCERTAIN",
  ]);
  assert.equal(requestBody.options.temperature, 0);
  assert.equal(requestBody.messages[0].role, "system");
  assert.equal(requestBody.messages[1].role, "user");
  assert.deepEqual(JSON.parse(requestBody.messages[1].content), {
    goal: dynamicProgrammingGoal,
    page,
  });
  assert.deepEqual(result, relevantResult);
});

test("classifies an unrelated entertainment page as irrelevant", async () => {
  const page = pageSnapshot({
    title: "Best Comedy Shows This Year",
    description: "Reviews and rankings of popular television comedies.",
    headings: ["Top shows", "What to watch next"],
    text: "This entertainment guide compares sitcoms, actors, and streaming releases.",
  });
  const result = await classifyPageRelevance(page, dynamicProgrammingGoal, {
    fetcher: async () =>
      ollamaResponse({
        verdict: "IRRELEVANT",
        confidence: 0.98,
        reason: "The page reviews entertainment and does not help with the goal.",
      }),
  });

  assert.equal(result.verdict, "IRRELEVANT");
});

test("recognizes relevant programming content with different terminology", async () => {
  const page = pageSnapshot({
    title: "Overlapping Subproblems and Optimal Substructure",
    description: "Build solutions from reusable results and a recurrence relation.",
    headings: ["Avoiding repeated work", "Deriving the recurrence"],
    text: "This lesson shows how to store answers to smaller states and combine them to solve a larger problem.",
  });
  const result = await classifyPageRelevance(page, dynamicProgrammingGoal, {
    fetcher: async () => ollamaResponse(relevantResult),
  });

  assert.equal(result.verdict, "RELEVANT");
});

test("judges a specific tutorial page on a mixed-purpose website", async () => {
  const page = pageSnapshot({
    url: "https://youtube.com/watch?v=coin-change",
    domain: "youtube.com",
    title: "Memoization vs Tabulation: Coin Change",
    description: "A worked programming tutorial for the coin change problem.",
    headings: ["Build the recurrence", "Compare both approaches"],
    text: "The lesson implements memoization and tabulation, then compares their time and space costs.",
  });
  let requestBody;
  const result = await classifyPageRelevance(page, dynamicProgrammingGoal, {
    fetcher: async (_url, init) => {
      requestBody = JSON.parse(init.body);
      return ollamaResponse(relevantResult);
    },
  });

  assert.equal(result.verdict, "RELEVANT");
  assert.equal(JSON.parse(requestBody.messages[1].content).page.domain, "youtube.com");
});

test("returns uncertain without calling Ollama for a sparse page", async () => {
  let requested = false;
  const result = await classifyPageRelevance(
    pageSnapshot({ title: "Home", text: "Welcome. Sign in." }),
    dynamicProgrammingGoal,
    {
      fetcher: async () => {
        requested = true;
        return ollamaResponse(relevantResult);
      },
    },
  );

  assert.equal(requested, false);
  assert.equal(result.verdict, "UNCERTAIN");
  assert.equal(result.confidence, 0);
});

test("propagates Ollama timeout and malformed classification errors", async () => {
  const page = pageSnapshot({
    title: "Dynamic Programming Tutorial",
    text: "A detailed lesson explains recurrence relations, memoization, and tabulation.",
  });

  await assert.rejects(
    classifyPageRelevance(page, dynamicProgrammingGoal, {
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

  await assert.rejects(
    classifyPageRelevance(page, dynamicProgrammingGoal, {
      fetcher: async () => ollamaResponse("{not json"),
    }),
    (error) => error instanceof OllamaError && error.code === "INVALID_RESPONSE",
  );
});

test("rejects verdicts outside the schema and confidence range", async () => {
  const page = pageSnapshot({
    title: "Dynamic Programming Tutorial",
    text: "A detailed lesson explains recurrence relations, memoization, and tabulation.",
  });

  await assert.rejects(
    classifyPageRelevance(page, dynamicProgrammingGoal, {
      fetcher: async () =>
        ollamaResponse({
          verdict: "MAYBE",
          confidence: 1.2,
          reason: "The page looks useful.",
        }),
    }),
    (error) => error instanceof OllamaError && error.code === "INVALID_RESPONSE",
  );
});

test("verifies a stated purpose against both the goal and actual page content", async () => {
  const page = pageSnapshot({
    title: "A Guide to Algorithms",
    description: "An overview of common computer science ideas.",
    headings: ["Introduction", "Choosing an approach"],
    text: "Algorithms describe steps for solving problems with runtime and memory tradeoffs.",
  });
  let requestBody;

  const allowed = await verifyPagePurpose(
    page,
    dynamicProgrammingGoal,
    "Checking algorithm tradeoffs before studying DP.",
    {
      fetcher: async (_url, init) => {
        requestBody = JSON.parse(init.body);
        return ollamaResponse({
          page_topic: "Algorithms overview",
          purpose_matches_goal: true,
          page_matches_purpose: true,
          reason: "Supports the goal and matches the page content.",
          verdict: "ALLOW",
          confidence: 0.88,
        });
      },
    },
  );
  assert.equal(allowed.verdict, "ALLOW");
  assert.deepEqual(requestBody.format.required, [
    "page_topic",
    "purpose_matches_goal",
    "page_matches_purpose",
    "reason",
    "verdict",
    "confidence",
  ]);
  assert.deepEqual(requestBody.format.properties.verdict.enum, ["ALLOW", "BLOCK"]);
  assert.equal(requestBody.options.temperature, 0);

  const chatAssistantPage = pageSnapshot({
    url: "https://chatgpt.com/",
    domain: "chatgpt.com",
    title: "ChatGPT",
    description: "AI assistant for brainstorming, explanations, and planning.",
    headings: ["What can I help with?"],
    text: "Ask anything. Brainstorm ideas, learn, write, and plan with ChatGPT.",
  });
  const resumeGoal = {
    title: "Research project ideas to improve my resume",
    description: "Research project ideas for resume optimization.",
    relevant_topics: ["Project ideas", "Resume optimization"],
    subtasks: ["Find and evaluate project ideas."],
    keywords: ["resume", "project ideas", "portfolio"],
  };
  const toolAllowed = await verifyPagePurpose(
    chatAssistantPage,
    resumeGoal,
    "Ask ChatGPT to brainstorm project ideas and assess which would strengthen my resume.",
    {
      fetcher: async (_url, init) => {
        const request = JSON.parse(init.body);
        assert.match(request.messages[0].content, /capabilities of an identified interactive service/);
        return ollamaResponse({
          page_topic: "Interactive AI assistant",
          purpose_matches_goal: true,
          page_matches_purpose: true,
          reason: "The assistant can brainstorm and assess project ideas for the resume goal.",
          verdict: "ALLOW",
          confidence: 0.9,
        });
      },
    },
  );
  assert.equal(toolAllowed.verdict, "ALLOW");

  const blocked = await verifyPagePurpose(
    page,
    dynamicProgrammingGoal,
    "Studying memoization.",
    {
      fetcher: async () =>
        ollamaResponse({
          page_topic: "TV comedy reviews",
          purpose_matches_goal: true,
          page_matches_purpose: false,
          reason: "Page does not support studying memoization.",
          verdict: "ALLOW",
          confidence: 0.92,
        }),
    },
  );
  assert.equal(blocked.verdict, "BLOCK");

  await assert.rejects(
    verifyPagePurpose(page, dynamicProgrammingGoal, "   "),
    (error) => error instanceof OllamaError && error.code === "EMPTY_INPUT",
  );
});

test("prompt covers direct, supporting, and tool relevance without domain whitelisting", async () => {
  const missionTrackerGoal = {
    title: "Create a mission tracker",
    description: "Plan, design, and build a web app to track missions and subtasks.",
    relevant_topics: ["Mission tracker", "Web development"],
    subtasks: ["Design data model.", "Build UI."],
    keywords: ["mission tracker", "JavaScript", "HTML", "CSS"],
  };

  const cases = [
    {
      name: "Claude for mission tracker (tool relevance)",
      goal: missionTrackerGoal,
      page: pageSnapshot({
        url: "https://claude.ai/new",
        domain: "claude.ai",
        title: "Claude",
        description: "Talk with Claude, an AI assistant from Anthropic.",
        headings: ["How can I help?"],
        text: "Ask Claude to plan projects, write code, analyze data, and debug ideas.",
      }),
      verdict: "RELEVANT",
      reason: "General-purpose AI assistant useful for planning and building a mission tracker.",
    },
    {
      name: "ChatGPT for mission tracker (tool relevance)",
      goal: missionTrackerGoal,
      page: pageSnapshot({
        url: "https://chatgpt.com/",
        domain: "chatgpt.com",
        title: "ChatGPT",
        description: "Conversational AI assistant for brainstorming and coding.",
        headings: ["What can I help with?"],
        text: "Generate and debug code, plan projects, and explain technical concepts.",
      }),
      verdict: "RELEVANT",
      reason: "General-purpose AI assistant useful for designing and coding a mission tracker.",
    },
    {
      name: "JavaScript tutorial for mission tracker (supporting relevance)",
      goal: missionTrackerGoal,
      page: pageSnapshot({
        url: "https://developer.mozilla.org/en-US/docs/Learn/JavaScript",
        domain: "developer.mozilla.org",
        title: "JavaScript Tutorial",
        description: "Learn DOM manipulation and browser storage.",
        headings: ["Events", "localStorage"],
        text: "Build interactive web apps using JavaScript functions, events, and storage.",
      }),
      verdict: "RELEVANT",
      reason: "Supports implementing the mission tracker UI and storage.",
    },
    {
      name: "Mission tracker tutorial (direct relevance)",
      goal: missionTrackerGoal,
      page: pageSnapshot({
        url: "https://example.dev/mission-tracker",
        domain: "example.dev",
        title: "Build a Mission Tracker App",
        description: "Step-by-step guide to creating a mission tracker.",
        headings: ["Design", "Implementation"],
        text: "Create goals, track subtasks, and save progress locally.",
      }),
      verdict: "RELEVANT",
      reason: "Directly addresses creating a mission tracker.",
    },
    {
      name: "Claude for immediate physical task (tool not relevant)",
      goal: {
        title: "Drink a glass of water now",
        description: "Get up, pour a glass of water, and drink it now.",
        relevant_topics: ["Drinking water"],
        subtasks: ["Pour and drink a glass of water."],
        keywords: ["water", "hydration"],
      },
      page: pageSnapshot({
        url: "https://claude.ai/new",
        domain: "claude.ai",
        title: "Claude",
        description: "Talk with Claude, an AI assistant from Anthropic.",
        headings: ["How can I help?"],
        text: "Ask Claude to plan projects, write code, analyze data, and debug ideas.",
      }),
      verdict: "IRRELEVANT",
      reason: "Claude cannot provide water or perform this immediate physical action.",
    },
    {
      name: "music video for dynamic programming goal (irrelevant)",
      goal: dynamicProgrammingGoal,
      page: pageSnapshot({
        url: "https://www.youtube.com/watch?v=music",
        domain: "www.youtube.com",
        title: "Official Music Video - The Example Band",
        description: "Watch the official music video for the latest single.",
        headings: ["Official Music Video"],
        text: "Watch the official video and listen to the song. Subscribe for more music videos, live performances, and new releases.",
      }),
      verdict: "IRRELEVANT",
      reason: "The music video does not teach or support dynamic programming.",
    },
    {
      name: "Unrelated movie streaming page",
      goal: missionTrackerGoal,
      page: pageSnapshot({
        url: "https://stream.example/movies",
        domain: "stream.example",
        title: "Trending Movies to Stream",
        description: "Blockbusters and trailers for movie night.",
        headings: ["Top picks"],
        text: "Watch action films, browse trailers, and discover weekend movies.",
      }),
      verdict: "IRRELEVANT",
      reason: "Movie streaming does not help create a mission tracker.",
    },
  ];

  for (const tc of cases) {
    let systemPrompt = "";
    const result = await classifyPageRelevance(tc.page, tc.goal, {
      fetcher: async (_url, init) => {
        const body = JSON.parse(init.body);
        systemPrompt = body.messages[0].content;
        return ollamaResponse({
          reason: tc.reason,
          verdict: tc.verdict,
          confidence: 0.9,
        });
      },
    });
    assert.equal(result.verdict, tc.verdict, tc.name);
    assert.match(systemPrompt, /directly teaches it/i);
    assert.match(systemPrompt, /supports a needed skill/i);
    assert.match(systemPrompt, /provides a tool that materially helps do it/i);
    assert.match(systemPrompt, /general ability to discuss many topics is not enough/i);
    assert.match(systemPrompt, /never copy facts from examples/i);
    assert.match(systemPrompt, /Classify the page's main subject/i);
  }
});
