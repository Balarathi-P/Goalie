import { generateGoal, type OllamaClientOptions } from "./ollama-client";
import { validateGoal, type Goal } from "./goal";

const ACTIVE_GOAL_KEY = "activeGoal";
const ACTIVE_GOAL_COMPLETED_KEY = "activeGoalCompleted";
const ACTIVE_GOAL_COMPLETED_SUBTASKS_KEY = "activeGoalCompletedSubtasks";

export async function generateAndSaveGoal(
  input: string,
  options: OllamaClientOptions = {},
): Promise<Goal> {
  const goal = await generateGoal(input, options);
  return replaceActiveGoal(goal);
}

export async function getActiveGoal(): Promise<Goal | null> {
  const values = await chrome.storage.local.get(ACTIVE_GOAL_KEY);
  if (!Object.prototype.hasOwnProperty.call(values, ACTIVE_GOAL_KEY)) {
    return null;
  }

  const value: unknown = values[ACTIVE_GOAL_KEY];
  return validateGoal(value);
}

export async function isActiveGoalComplete(): Promise<boolean> {
  if (!(await getActiveGoal())) {
    return false;
  }
  const values = await chrome.storage.local.get(ACTIVE_GOAL_COMPLETED_KEY);
  return values[ACTIVE_GOAL_COMPLETED_KEY] === true;
}

export async function getCompletedSubtasks(): Promise<number[]> {
  const goal = await getActiveGoal();
  if (!goal) {
    return [];
  }
  const values = await chrome.storage.local.get(ACTIVE_GOAL_COMPLETED_SUBTASKS_KEY);
  const raw = values[ACTIVE_GOAL_COMPLETED_SUBTASKS_KEY];
  if (!Array.isArray(raw)) {
    return [];
  }
  return Array.from(
    new Set(
      raw.filter(
        (index): index is number =>
          typeof index === "number" &&
          Number.isInteger(index) &&
          index >= 0 &&
          index < goal.subtasks.length,
      ),
    ),
  ).sort((a, b) => a - b);
}

export async function toggleSubtaskComplete(
  index: number,
  completed: boolean,
): Promise<{ completedSubtasks: number[]; goalCompleted: boolean }> {
  const goal = await getActiveGoal();
  if (!goal) {
    throw new Error("There is no active goal.");
  }
  if (!Number.isInteger(index) || index < 0 || index >= goal.subtasks.length) {
    throw new Error("Invalid subtask index.");
  }

  const current = new Set(await getCompletedSubtasks());
  if (completed) {
    current.add(index);
  } else {
    current.delete(index);
  }

  const completedSubtasks = Array.from(current).sort((a, b) => a - b);
  const goalCompleted =
    goal.subtasks.length > 0 && completedSubtasks.length === goal.subtasks.length;
  await chrome.storage.local.set({
    [ACTIVE_GOAL_COMPLETED_SUBTASKS_KEY]: completedSubtasks,
    [ACTIVE_GOAL_COMPLETED_KEY]: goalCompleted,
  });
  return { completedSubtasks, goalCompleted };
}

export async function markActiveGoalComplete(): Promise<void> {
  const goal = await getActiveGoal();
  if (!goal) {
    throw new Error("There is no active goal to complete.");
  }
  await chrome.storage.local.set({
    [ACTIVE_GOAL_COMPLETED_KEY]: true,
    [ACTIVE_GOAL_COMPLETED_SUBTASKS_KEY]: goal.subtasks.map((_, index) => index),
  });
}

export async function replaceActiveGoal(value: unknown): Promise<Goal> {
  const goal = validateGoal(value);
  await chrome.storage.local.set({
    [ACTIVE_GOAL_KEY]: goal,
    [ACTIVE_GOAL_COMPLETED_KEY]: false,
    [ACTIVE_GOAL_COMPLETED_SUBTASKS_KEY]: [],
  });
  return goal;
}

export async function clearActiveGoal(): Promise<void> {
  await chrome.storage.local.remove([
    ACTIVE_GOAL_KEY,
    ACTIVE_GOAL_COMPLETED_KEY,
    ACTIVE_GOAL_COMPLETED_SUBTASKS_KEY,
  ]);
}
