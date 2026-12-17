import type { Goal } from "./goal";
import type { OllamaErrorCode } from "./ollama-client";

export type GoalManagerRequest =
  | { type: "goal.generate"; input: string; model?: string }
  | { type: "goal.get" }
  | { type: "goal.replace"; goal: Goal }
  | { type: "goal.clear" }
  | { type: "goal.complete" }
  | { type: "goal.subtask.toggle"; index: number; completed: boolean };

export type GoalManagerResponse =
  | {
      ok: true;
      goal: Goal | null;
      completed: boolean;
      completedSubtasks?: number[];
    }
  | { ok: false; error: string; code?: OllamaErrorCode | "GOAL_MANAGER_ERROR" };
