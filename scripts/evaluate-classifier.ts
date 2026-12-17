import { readFileSync } from "node:fs";
import { classifyPageRelevance } from "../src/relevance-classifier";
import {
  DEFAULT_OLLAMA_MODEL,
  type OllamaClientOptions,
} from "../src/ollama-client";
import type { Goal } from "../src/goal";
import type { PageSnapshot } from "../src/page-analyzer";

interface EvaluationCase {
  id: string;
  category: string;
  expectedVerdict: "RELEVANT" | "IRRELEVANT" | "UNCERTAIN";
  goal: Goal;
  page: PageSnapshot;
}

const cases = JSON.parse(
  readFileSync("tests/fixtures/relevance-evaluation.json", "utf8"),
) as EvaluationCase[];

const options: OllamaClientOptions = {
  model: process.env.GOALIE_OLLAMA_MODEL ?? DEFAULT_OLLAMA_MODEL,
  fetcher: (input, init) =>
    fetch(
      typeof input === "string"
        ? input.replace("http://localhost:11434", "http://127.0.0.1:11434")
        : input,
      init,
    ),
};
const outcomes: Array<{
  id: string;
  category: string;
  expected: EvaluationCase["expectedVerdict"];
  actual?: string;
  confidence?: number;
  reason?: string;
  error?: string;
}> = [];

async function main(): Promise<void> {
  for (const testCase of cases) {
    try {
      const result = await classifyPageRelevance(
        testCase.page,
        testCase.goal,
        options,
      );
      outcomes.push({
        id: testCase.id,
        category: testCase.category,
        expected: testCase.expectedVerdict,
        actual: result.verdict,
        confidence: result.confidence,
        reason: result.reason,
      });
    } catch (error) {
      outcomes.push({
        id: testCase.id,
        category: testCase.category,
        expected: testCase.expectedVerdict,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  const percent = (value: number, total: number) =>
    total === 0 ? "n/a" : `${((value / total) * 100).toFixed(1)}%`;
  const matchingFor = (expected: "RELEVANT" | "IRRELEVANT") => {
    const expectedCases = completed.filter((item) => item.expected === expected);
    const correct = expectedCases.filter((item) => item.actual === expected).length;
    return `${correct}/${expectedCases.length} (${percent(correct, expectedCases.length)})`;
  };
  const completed = outcomes.filter((item) => item.actual !== undefined);
  const uncertainCount = completed.filter((item) => item.actual === "UNCERTAIN").length;
  const incorrect = completed.filter((item) => item.actual !== item.expected);
  const errors = outcomes.filter((item) => item.error !== undefined);
  const correctCount = completed.length - incorrect.length;

  console.log(`Model: ${options.model}`);
  console.log(`Cases: ${cases.length}; completed: ${completed.length}; errors: ${errors.length}`);
  console.log("Accuracy uses completed classifications only; errors are reported separately.");
  console.log(`Relevant accuracy: ${matchingFor("RELEVANT")}`);
  console.log(`Irrelevant accuracy: ${matchingFor("IRRELEVANT")}`);
  console.log(`Overall exact accuracy: ${correctCount}/${completed.length} (${percent(correctCount, completed.length)})`);
  console.log(`UNCERTAIN frequency: ${uncertainCount}/${completed.length} (${percent(uncertainCount, completed.length)})`);
  console.log("Case results:");
  for (const outcome of outcomes) {
    console.log(
      JSON.stringify({
        id: outcome.id,
        category: outcome.category,
        expected: outcome.expected,
        actual: outcome.actual ?? "ERROR",
        confidence: outcome.confidence,
        reason: outcome.reason ?? outcome.error,
      }),
    );
  }

  if (errors.length > 0) {
    process.exitCode = 1;
  }
}

void main();
