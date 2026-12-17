import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { JSDOM } from "jsdom";
import { analyzePage, analyzePageWhenReady } from "../src/page-analyzer.ts";

function analyze(html, url = "https://example.com/path") {
  const { window } = new JSDOM(html, { url });
  return analyzePage(window.document);
}

test("extracts a normal article page", () => {
  const snapshot = analyze(`
    <!doctype html>
    <html lang="en">
      <head>
        <title>  Article   title </title>
        <meta name="description" content=" An article description ">
      </head>
      <body>
        <main>
          <h1> Main heading </h1>
          <article>
            <h2>Section heading</h2>
            <p>Readable article content.</p>
          </article>
        </main>
      </body>
    </html>
  `);

  assert.deepEqual(snapshot, {
    url: "https://example.com/path",
    domain: "example.com",
    title: "Article title",
    description: "An article description",
    headings: ["Main heading", "Section heading"],
    text: "Main heading Section heading Readable article content.",
    language: "en",
  });
});

test("uses Open Graph description when the standard description is missing", () => {
  const snapshot = analyze(`
    <html>
      <head><meta property="og:description" content="Fallback description"></head>
      <body><article>Article content</article></body>
    </html>
  `);

  assert.equal(snapshot.description, "Fallback description");
  assert.equal(snapshot.title, "");
  assert.deepEqual(snapshot.headings, []);
});

test("uses the body when neither main nor article exists", () => {
  const snapshot = analyze(`
    <body>
      <p>Body content</p>
      <script>not readable</script>
    </body>
  `);

  assert.equal(snapshot.text, "Body content");
});

test("uses a meaningful article when main contains navigation only", () => {
  const snapshot = analyze(`
    <body>
      <main><nav><a href="/home">Home</a><a href="/topics">Topics</a></nav></main>
      <article>
        <h1>Article title</h1>
        <p>This is the useful article text.</p>
      </article>
    </body>
  `);

  assert.equal(snapshot.text, "Article title This is the useful article text.");
  assert.deepEqual(snapshot.headings, ["Article title"]);
});

test("extracts meaningful content from an article", () => {
  const snapshot = analyze(`
    <article>
      <h1>Research summary</h1>
      <p>The article contains evidence and a clear conclusion.</p>
    </article>
  `);

  assert.match(snapshot.text, /evidence and a clear conclusion/);
});

test("does not mistake navigation and footer text for page content", () => {
  const snapshot = analyze(`
    <body>
      <main><nav><a href="/home">Home</a><a href="/topics">Topics</a></nav></main>
      <footer>Contact us about our site policies.</footer>
    </body>
  `);

  assert.equal(snapshot.text, "");
});

test("prefers the content around a heading over unrelated main controls", () => {
  const snapshot = analyze(`
    <main>
      <div><button>Run</button><span>Workspace tab</span></div>
      <section>
        <h1>Problem title</h1>
        <p>Return the indices that satisfy the stated condition.</p>
      </section>
    </main>
  `);

  assert.equal(
    snapshot.text,
    "Problem title Return the indices that satisfy the stated condition.",
  );
});

test("re-analyzes when headingless main content is inserted asynchronously", async () => {
  const { window } = new JSDOM("<main><div>Loading</div></main>", {
    url: "https://example.com/problem",
  });
  const snapshotPromise = analyzePageWhenReady(window.document);

  window.setTimeout(() => {
    window.document.querySelector("main").innerHTML =
      "<div>Upcoming contests, recent community discussions, and useful learning content " +
      "were added after the initial page render.</div>";
  }, 0);

  const snapshot = await snapshotPromise;

  assert.deepEqual(snapshot.headings, []);
  assert.match(snapshot.text, /recent community discussions/);
  window.close();
});

test("returns empty content safely", () => {
  const snapshot = analyze("<html><body><main> \n </main></body></html>");

  assert.equal(snapshot.text, "");
});

test("excludes navigation, footer, and form content", () => {
  const snapshot = analyze(`
    <body>
      <main>
        <nav>Navigation text</nav>
        <p>Keep this article text.</p>
        <form><label>Form text</label></form>
        <footer>Footer text</footer>
      </main>
    </body>
  `);

  assert.equal(snapshot.text, "Keep this article text.");
});

test("limits extracted text to 8,000 characters", () => {
  const snapshot = analyze(`<main>${"a".repeat(8_500)}</main>`);

  assert.equal(snapshot.text.length, 8_000);
});

test("the built content script logs a snapshot when run on a webpage", async () => {
  const { window } = new JSDOM(
    "<!doctype html><title>Test page</title><main><h1>Test heading</h1><p>Page text</p></main>",
    { url: "https://test.example/page", runScripts: "outside-only" },
  );
  const script = readFileSync("dist/content-script.js", "utf8");
  let loggedSnapshot;
  let logCount = 0;
  let sentMessage;
  let contentScriptListener;
  window.console.log = (_message, snapshot) => {
    loggedSnapshot = snapshot;
    logCount += 1;
  };
  window.chrome = {
    runtime: {
      onMessage: {
        addListener(listener) {
          contentScriptListener = listener;
        },
      },
      async sendMessage(message) {
        sentMessage = message;
        return { ok: true };
      },
    },
  };

  window.eval(script);
  await new Promise((resolve) => setImmediate(resolve));

  assert.equal(loggedSnapshot.url, "https://test.example/page");
  assert.equal(loggedSnapshot.domain, "test.example");
  assert.equal(loggedSnapshot.title, "Test page");
  assert.equal(loggedSnapshot.text, "Test heading Page text");
  assert.equal(logCount, 1);
  assert.equal(sentMessage.type, "activity.page-snapshot");
  assert.deepEqual(
    JSON.parse(JSON.stringify(sentMessage.snapshot)),
    JSON.parse(JSON.stringify(loggedSnapshot)),
  );

  let requestedSnapshot;
  contentScriptListener(
    { type: "activity.request-page-snapshot" },
    {},
    (response) => {
      requestedSnapshot = response.snapshot;
    },
  );
  assert.deepEqual(
    JSON.parse(JSON.stringify(requestedSnapshot)),
    JSON.parse(JSON.stringify(loggedSnapshot)),
  );
});

test("shows, traps interaction behind, and dismisses an irrelevant-page overlay", async () => {
  const url = "https://example.com/distracting";
  const { window } = new JSDOM(
    "<!doctype html><title>Distracting page</title><main><p>Page content</p></main>",
    { url, runScripts: "outside-only" },
  );
  const script = readFileSync("dist/content-script.js", "utf8");
  let contentScriptListener;
  window.console.log = () => undefined;
  window.chrome = {
    runtime: {
      onMessage: {
        addListener(listener) {
          contentScriptListener = listener;
        },
      },
      async sendMessage() {
        return { ok: true };
      },
    },
  };
  window.eval(script);
  await new Promise((resolve) => setImmediate(resolve));

  const goal = {
    title: "Learn Dynamic Programming",
    description: "Understand memoization.",
    relevant_topics: ["Dynamic programming"],
    subtasks: ["Study memoization."],
    keywords: ["memoization"],
  };
  const message = {
    type: "access.decision",
    decision: {
      tabId: 7,
      pageUrl: url,
      action: "BLOCK",
      basis: "IRRELEVANT",
      reason: "This page does not help with the mission.",
      classification: {
        verdict: "IRRELEVANT",
        confidence: 0.95,
        reason: "This page does not help with the mission.",
      },
    },
    goal,
  };

  contentScriptListener(message, {}, () => undefined);
  const host = window.document.querySelector("[data-goalie-intervention]");
  assert.ok(host);
  assert.equal(window.document.body.inert, true);
  assert.match(host.shadowRoot.textContent, /Learn Dynamic Programming/);
  assert.ok(host.shadowRoot.querySelector('button.back'));
  const keyEvent = new window.KeyboardEvent("keydown", {
    key: "a",
    bubbles: true,
    cancelable: true,
  });
  window.document.dispatchEvent(keyEvent);
  assert.equal(keyEvent.defaultPrevented, true);

  host.shadowRoot.querySelector("button.continue").click();
  assert.equal(window.document.querySelector("[data-goalie-intervention]"), null);
  assert.equal(window.document.body.inert, false);

  contentScriptListener(message, {}, () => undefined);
  assert.equal(window.document.querySelector("[data-goalie-intervention]"), null);
  window.close();
});

test("ignores stale access decisions and removes the overlay for an allow decision", async () => {
  const url = "https://example.com/current";
  const { window } = new JSDOM(
    "<!doctype html><title>Current page</title><main><p>Current content</p></main>",
    { url, runScripts: "outside-only" },
  );
  const script = readFileSync("dist/content-script.js", "utf8");
  let contentScriptListener;
  window.console.log = () => undefined;
  window.chrome = {
    runtime: {
      onMessage: {
        addListener(listener) {
          contentScriptListener = listener;
        },
      },
      async sendMessage() {
        return { ok: true };
      },
    },
  };
  window.eval(script);
  await new Promise((resolve) => setImmediate(resolve));

  const goal = {
    title: "Learn Dynamic Programming",
    description: "Understand memoization.",
    relevant_topics: ["Dynamic programming"],
    subtasks: ["Study memoization."],
    keywords: ["memoization"],
  };
  const decision = {
    tabId: 7,
    pageUrl: url,
    action: "BLOCK",
    basis: "IRRELEVANT",
    reason: "Not relevant.",
  };
  contentScriptListener(
    {
      type: "access.decision",
      decision: { ...decision, pageUrl: "https://example.com/old" },
      goal,
    },
    {},
    () => undefined,
  );
  assert.equal(window.document.querySelector("[data-goalie-intervention]"), null);

  contentScriptListener(
    { type: "access.decision", decision, goal },
    {},
    () => undefined,
  );
  assert.equal(window.document.body.inert, true);
  contentScriptListener(
    {
      type: "access.decision",
      decision: {
        ...decision,
        action: "ALLOW",
        basis: "CLASSIFICATION_ERROR",
      },
      goal,
    },
    {},
    () => undefined,
  );
  assert.equal(window.document.querySelector("[data-goalie-intervention]"), null);
  assert.equal(window.document.body.inert, false);
  window.close();
});

test("asks for a purpose on review pages and allows or blocks based on verification", async () => {
  const url = "https://example.com/review-page";
  const { window } = new JSDOM(
    "<!doctype html><title>Algorithms overview</title><main><p>General overview of algorithms and tradeoffs.</p></main>",
    { url, runScripts: "outside-only" },
  );
  const script = readFileSync("dist/content-script.js", "utf8");
  let contentScriptListener;
  let verifyResponse;
  window.console.log = () => undefined;
  window.chrome = {
    runtime: {
      onMessage: {
        addListener(listener) {
          contentScriptListener = listener;
        },
      },
      async sendMessage(message) {
        if (message.type === "access.verify-purpose") {
          return verifyResponse;
        }
        return { ok: true };
      },
    },
  };
  window.eval(script);
  await new Promise((resolve) => setImmediate(resolve));

  const goal = {
    title: "Learn Dynamic Programming",
    description: "Understand memoization.",
    relevant_topics: ["Dynamic programming"],
    subtasks: ["Study memoization."],
    keywords: ["memoization"],
  };
  const reviewMessage = {
    type: "access.decision",
    decision: {
      tabId: 7,
      pageUrl: url,
      action: "REVIEW",
      basis: "UNCERTAIN",
      reason: "The page purpose is unclear.",
    },
    goal,
  };

  // Block path: purpose does not match mission/page
  verifyResponse = {
    ok: true,
    decision: {
      tabId: 7,
      pageUrl: url,
      action: "BLOCK",
      basis: "IRRELEVANT",
      reason: "The stated purpose does not match the page.",
    },
  };
  contentScriptListener(reviewMessage, {}, () => undefined);
  let host = window.document.querySelector("[data-goalie-intervention]");
  assert.ok(host);
  assert.equal(host.dataset.goalieMode, "review");
  assert.equal(window.document.body.inert, true);
  assert.match(host.shadowRoot.querySelector(".reason").textContent, /page purpose is unclear/i);
  assert.match(host.shadowRoot.textContent, /WHY THIS PAGE WAS FLAGGED/);
  const explanationInput = host.shadowRoot.querySelector("#goalie-purpose-input");
  assert.equal(window.document.activeElement, host);
  const typingEvent = new window.KeyboardEvent("keydown", {
    key: "a",
    bubbles: true,
    composed: true,
    cancelable: true,
  });
  explanationInput.dispatchEvent(typingEvent);
  assert.equal(typingEvent.defaultPrevented, false);
  explanationInput.value = "I am checking this page for my mission.";
  assert.equal(explanationInput.value, "I am checking this page for my mission.");
  assert.equal(host.shadowRoot.querySelector("button.continue"), null);

  host.shadowRoot.querySelector("#goalie-purpose-input").value = "Taking a break.";
  host.shadowRoot
    .querySelector("form.purpose-form")
    .dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true }));
  await new Promise((resolve) => setTimeout(resolve, 0));

  host = window.document.querySelector("[data-goalie-intervention]");
  assert.ok(host);
  assert.equal(host.dataset.goalieMode, "review-blocked");
  assert.equal(host.shadowRoot.querySelector("button.continue"), null);
  assert.match(host.shadowRoot.textContent, /does not match the page/);

  // Allow path: purpose matches mission and page
  verifyResponse = {
    ok: true,
    decision: {
      tabId: 7,
      pageUrl: url,
      action: "ALLOW",
      basis: "RELEVANT",
      reason: "Purpose matches both the mission and the page.",
    },
  };
  contentScriptListener(reviewMessage, {}, () => undefined);
  host = window.document.querySelector("[data-goalie-intervention]");
  assert.equal(host.dataset.goalieMode, "review");
  host.shadowRoot.querySelector("#goalie-purpose-input").value = "Studying algorithm tradeoffs before DP.";
  host.shadowRoot
    .querySelector("form.purpose-form")
    .dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true }));
  await new Promise((resolve) => setTimeout(resolve, 0));

  assert.equal(window.document.querySelector("[data-goalie-intervention]"), null);
  assert.equal(window.document.body.inert, false);
  window.close();
});
