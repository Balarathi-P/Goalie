import { GoalValidationError, validateGoal, type Goal } from "./goal";

export const DEFAULT_OLLAMA_MODEL = "qwen3:0.6b";
const OLLAMA_CHAT_ENDPOINT = "http://localhost:11434/api/chat";
const DEFAULT_TIMEOUT_MS = 120_000;

const GOAL_SCHEMA = {
  type: "object",
  properties: {
    title: { type: "string" },
    description: { type: "string" },
    relevant_topics: { type: "array", items: { type: "string" } },
    subtasks: { type: "array", items: { type: "string" } },
    keywords: { type: "array", items: { type: "string" } },
  },
  required: ["title", "description", "relevant_topics", "subtasks", "keywords"],
  additionalProperties: false,
};

const GOAL_SYSTEM_PROMPT = `Turn the user's goal into concise JSON matching the supplied schema.
Preserve its intent, quantities, difficulty, deadlines/time limits, and named topics, technologies, or tools. Put constraints in the description or relevant subtasks; add no new requirements.
Relevant topics are specific concepts or areas. Keywords are search terms for useful pages: infer the core subject, synonyms, alternative names, and related terminology; add relevant technologies, tools, methods, skills, resources, or practical terms (tutorials, examples, exercises, instructions, troubleshooting) when useful. Keep keywords distinct from topics, specific to the goal, and free of generic labels; omit categories that do not apply.
Subtasks are concrete actions. Use fewer for simple goals; add steps only for genuinely separate work in larger goals. Never pad the list or split one concept into trivial steps.
Base the output on the user's goal, not the examples; do not copy unrelated example content.

Goal: "Understand binary search."
JSON: {"title":"Understand binary search","description":"Learn how binary search narrows a search in sorted data.","relevant_topics":["Binary search","Sorted arrays"],"subtasks":["Trace binary search on a sorted list.","Work through one basic example."],"keywords":["search interval","midpoint selection","binary-search walkthrough"]}

Goal: "Build a full-stack e-commerce application with React, Node.js, and PostgreSQL, including product search and checkout."
JSON: {"title":"Build a full-stack e-commerce application","description":"Build an e-commerce app with product search and checkout using React, Node.js, and PostgreSQL.","relevant_topics":["E-commerce","React","Node.js","PostgreSQL"],"subtasks":["Define product, cart, and order data and API routes.","Implement product search and cart flows in React.","Build Node.js endpoints for products, carts, and checkout.","Persist inventory and orders in PostgreSQL.","Test search, checkout, and failure cases."],"keywords":["online store","product catalog","shopping cart","checkout flow","order management"]}

Goal: "Research three caching strategies for an intermediate-level report due Friday."
JSON: {"title":"Compare three caching strategies","description":"Prepare an intermediate-level report comparing three caching strategies, due Friday.","relevant_topics":["Caching strategies","Cache invalidation","Performance"],"subtasks":["Choose three strategies and comparison criteria.","Compare them using credible sources.","Write and review the report by Friday."],"keywords":["cache-aside","write-through cache","write-back cache","caching benchmarks"]}`;

export type OllamaErrorCode =
  | "EMPTY_INPUT"
  | "INVALID_CONFIGURATION"
  | "CONNECTION_FAILED"
  | "MODEL_NOT_INSTALLED"
  | "TIMEOUT"
  | "INVALID_RESPONSE"
  | "REQUEST_FAILED";

export class OllamaError extends Error {
  constructor(
    readonly code: OllamaErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "OllamaError";
  }
}

export interface OllamaClientOptions {
  model?: string;
  timeoutMs?: number;
  fetcher?: typeof fetch;
  temperature?: number;
  numPredict?: number;
  numCtx?: number;
  keepAlive?: string | number;
}

export interface OllamaChatMessage {
  role: "system" | "user";
  content: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function errorName(error: unknown): string | undefined {
  if (isRecord(error) && typeof error.name === "string") {
    return error.name;
  }
  return undefined;
}

function parseModelGoal(value: unknown): Goal {
  try {
    return validateGoal(value);
  } catch (error) {
    if (error instanceof OllamaError) {
      throw error;
    }
    if (error instanceof GoalValidationError) {
      throw new OllamaError(
        "INVALID_RESPONSE",
        `Ollama returned invalid goal data: ${error.message}`,
      );
    }
    throw error;
  }
}

export async function requestOllamaChat(
  messages: OllamaChatMessage[],
  format: unknown,
  options: OllamaClientOptions = {},
): Promise<unknown> {
  const model = options.model ?? DEFAULT_OLLAMA_MODEL;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const temperature = options.temperature ?? 0.2;
  if (!model.trim() || !Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    throw new OllamaError(
      "INVALID_CONFIGURATION",
      "The Ollama model and timeout must be valid.",
    );
  }
  if (!Number.isFinite(temperature) || temperature < 0) {
    throw new OllamaError(
      "INVALID_CONFIGURATION",
      "The Ollama temperature must be a non-negative number.",
    );
  }

  const fetcher = options.fetcher ?? fetch;
  const controller = new AbortController();
  let timedOut = false;
  const timeoutId = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);

  const ollamaOptions: Record<string, number> = { temperature };
  if (typeof options.numPredict === "number" && Number.isFinite(options.numPredict) && options.numPredict > 0) {
    ollamaOptions.num_predict = Math.floor(options.numPredict);
  }
  if (typeof options.numCtx === "number" && Number.isFinite(options.numCtx) && options.numCtx > 0) {
    ollamaOptions.num_ctx = Math.floor(options.numCtx);
  }

  try {
    let response: Response;
    try {
      response = await fetcher(OLLAMA_CHAT_ENDPOINT, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal: controller.signal,
        body: JSON.stringify({
          model: model.trim(),
          messages,
          stream: false,
          think: false,
          keep_alive: options.keepAlive ?? "10m",
          format,
          options: ollamaOptions,
        }),
      });
    } catch (error) {
      if (timedOut || errorName(error) === "AbortError") {
        throw new OllamaError("TIMEOUT", "The Ollama request timed out.");
      }
      throw new OllamaError(
        "CONNECTION_FAILED",
        "Could not connect to Ollama at http://localhost:11434. Check that Ollama is running and its OLLAMA_ORIGINS includes this extension.",
      );
    }

    let responseText: string;
    try {
      responseText = await response.text();
    } catch (error) {
      if (timedOut || errorName(error) === "AbortError") {
        throw new OllamaError("TIMEOUT", "The Ollama request timed out.");
      }
      throw new OllamaError(
        "REQUEST_FAILED",
        "Ollama returned a response that could not be read.",
      );
    }

    if (!response.ok) {
      if (
        response.status === 404 &&
        /model.{0,80}not found/i.test(responseText)
      ) {
        throw new OllamaError(
          "MODEL_NOT_INSTALLED",
          `Ollama model "${model.trim()}" is not installed. Run: ollama pull ${model.trim()}`,
        );
      }
      throw new OllamaError(
        "REQUEST_FAILED",
        `Ollama returned HTTP ${response.status}: ${responseText.slice(0, 240)}`,
      );
    }

    let payload: unknown;
    try {
      payload = JSON.parse(responseText) as unknown;
    } catch {
      throw new OllamaError(
        "INVALID_RESPONSE",
        "Ollama returned malformed JSON.",
      );
    }

    if (isRecord(payload) && typeof payload.error === "string") {
      if (/model.{0,80}not found/i.test(payload.error)) {
        throw new OllamaError(
          "MODEL_NOT_INSTALLED",
          `Ollama model "${model.trim()}" is not installed. Run: ollama pull ${model.trim()}`,
        );
      }
      throw new OllamaError("REQUEST_FAILED", `Ollama error: ${payload.error}`);
    }

    if (!isRecord(payload) || !isRecord(payload.message)) {
      throw new OllamaError(
        "INVALID_RESPONSE",
        "Ollama returned an unexpected chat response.",
      );
    }

    if (typeof payload.message.content !== "string") {
      throw new OllamaError(
        "INVALID_RESPONSE",
        "Ollama did not return JSON in its chat response.",
      );
    }

    try {
      return JSON.parse(payload.message.content) as unknown;
    } catch {
      throw new OllamaError(
        "INVALID_RESPONSE",
        "Ollama returned malformed structured output JSON.",
      );
    }
  } finally {
    clearTimeout(timeoutId);
  }
}

export async function generateGoal(
  input: string,
  options: OllamaClientOptions = {},
): Promise<Goal> {
  if (!input.trim()) {
    throw new OllamaError("EMPTY_INPUT", "Enter a goal before generating.");
  }

  const value = await requestOllamaChat(
    [
      { role: "system", content: GOAL_SYSTEM_PROMPT },
      { role: "user", content: input.trim() },
    ],
    GOAL_SCHEMA,
    options,
  );
  return parseModelGoal(value);
}
