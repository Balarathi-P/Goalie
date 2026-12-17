import type { AccessDecision } from "./access-controller";
import type { ActivityRecord } from "./activity-manager";
import type { Goal } from "./goal";

export type MascotState =
  | "idle"
  | "focused"
  | "encouraging"
  | "happy"
  | "celebrating"
  | "concerned"
  | "disappointed"
  | "sleeping";

export type MascotEvent =
  | "goal.started"
  | "subtask.completed"
  | "goal.completed"
  | "activity.relevant"
  | "activity.irrelevant"
  | "inactivity";

export type TemporaryMascotState =
  | "happy"
  | "encouraging"
  | "celebrating"
  | "concerned";

export interface TemporaryReaction {
  state: TemporaryMascotState;
  label: string;
  priority: number;
  until: number;
}

export interface MascotStateInput {
  goal: Goal | null;
  completed: boolean;
  completedSubtasks?: readonly number[];
  latestDecision: AccessDecision | null;
  recentActivity: readonly ActivityRecord[];
  lastActivityAt?: number | null;
  now?: number;
  inactivityThresholdMs?: number;
  temporaryReaction?: TemporaryReaction | null;
}

export interface MascotPresentation {
  state: MascotState;
  label: string;
  ariaLabel: string;
  isTemporary: boolean;
}

export const DEFAULT_INACTIVITY_THRESHOLD_MS = 5 * 60 * 1_000;
export const REPEATED_DISTRACTION_THRESHOLD = 2;

export const REACTION_DURATIONS_MS: Record<TemporaryMascotState, number> = {
  celebrating: 4_000,
  happy: 2_600,
  encouraging: 2_800,
  concerned: 2_400,
};

export const EVENT_PRIORITIES: Record<MascotEvent, number> = {
  "goal.completed": 100,
  "subtask.completed": 80,
  "goal.started": 70,
  "activity.irrelevant": 40,
  "activity.relevant": 30,
  inactivity: 10,
};

const STATE_LABELS: Record<MascotState, string> = {
  idle: "READY",
  focused: "ON QUEST",
  encouraging: "KEEP GOING!",
  happy: "TASK DONE!",
  celebrating: "QUEST CLEAR",
  concerned: "OFF QUEST",
  disappointed: "DISTRACTED",
  sleeping: "Zzz... IDLE",
};

const STATE_ARIA_LABELS: Record<MascotState, string> = {
  idle: "Idle guardian",
  focused: "Focused guardian",
  encouraging: "Encouraging guardian",
  happy: "Happy guardian",
  celebrating: "Celebrating guardian",
  concerned: "Concerned guardian",
  disappointed: "Disappointed guardian",
  sleeping: "Sleeping guardian",
};

export function createTemporaryReaction(
  event: MascotEvent,
  now: number = Date.now(),
): TemporaryReaction | null {
  switch (event) {
    case "goal.completed":
      return {
        state: "celebrating",
        label: "QUEST CLEAR",
        priority: EVENT_PRIORITIES[event],
        until: now + REACTION_DURATIONS_MS.celebrating,
      };
    case "subtask.completed":
      return {
        state: "happy",
        label: "TASK DONE!",
        priority: EVENT_PRIORITIES[event],
        until: now + REACTION_DURATIONS_MS.happy,
      };
    case "goal.started":
      return {
        state: "encouraging",
        label: "QUEST READY!",
        priority: EVENT_PRIORITIES[event],
        until: now + REACTION_DURATIONS_MS.encouraging,
      };
    case "activity.irrelevant":
      return {
        state: "concerned",
        label: "OFF QUEST",
        priority: EVENT_PRIORITIES[event],
        until: now + REACTION_DURATIONS_MS.concerned,
      };
    case "activity.relevant":
    case "inactivity":
      return null;
  }
}

export function shouldReplaceReaction(
  current: TemporaryReaction | null | undefined,
  next: TemporaryReaction | null,
  now: number = Date.now(),
): boolean {
  if (!next) {
    return false;
  }
  if (!current || now >= current.until) {
    return true;
  }
  return next.priority >= current.priority;
}

export function countRecentDistractions(
  records: readonly ActivityRecord[],
): number {
  let count = 0;
  for (const record of records) {
    if (record.verdict === "IRRELEVANT") {
      count += 1;
    } else if (record.verdict === "RELEVANT") {
      break;
    }
  }
  return count;
}

function present(
  state: MascotState,
  label: string = STATE_LABELS[state],
  isTemporary = false,
): MascotPresentation {
  return {
    state,
    label,
    ariaLabel: STATE_ARIA_LABELS[state],
    isTemporary,
  };
}

export function computeMascotState(input: MascotStateInput): MascotPresentation {
  const now = input.now ?? Date.now();
  const threshold = input.inactivityThresholdMs ?? DEFAULT_INACTIVITY_THRESHOLD_MS;
  const completedSubtaskCount = input.completedSubtasks?.length ?? 0;
  const totalSubtasks = input.goal?.subtasks.length ?? 0;
  const allSubtasksCompleted =
    Boolean(input.goal) &&
    totalSubtasks > 0 &&
    completedSubtaskCount >= totalSubtasks;

  // Highest priority: goal completion always overrides browsing or temporary states.
  if (input.goal && (input.completed || allSubtasksCompleted)) {
    return present("celebrating", "QUEST CLEAR", false);
  }

  if (!input.goal) {
    return present("idle", "SET A MISSION");
  }

  // Temporary event-driven reaction (e.g., happy jump on subtask completion).
  if (input.temporaryReaction && now < input.temporaryReaction.until) {
    return present(
      input.temporaryReaction.state,
      input.temporaryReaction.label,
      true,
    );
  }

  if (input.latestDecision?.basis === "CLASSIFICATION_ERROR") {
    return present("idle", "SIGNAL LOST");
  }

  const latestVerdict =
    input.latestDecision?.classification?.verdict ??
    input.recentActivity[0]?.verdict ??
    null;

  if (latestVerdict === "IRRELEVANT") {
    const distractions = countRecentDistractions(input.recentActivity);
    if (distractions >= REPEATED_DISTRACTION_THRESHOLD) {
      return present("disappointed", "DISTRACTED");
    }
    return present("concerned", "OFF QUEST");
  }

  if (
    typeof input.lastActivityAt === "number" &&
    Number.isFinite(input.lastActivityAt) &&
    now - input.lastActivityAt >= threshold
  ) {
    return present("sleeping", "Zzz... IDLE");
  }

  if (latestVerdict === "RELEVANT") {
    return present("focused", "ON QUEST");
  }

  if (completedSubtaskCount > 0) {
    return present("encouraging", "KEEP GOING!");
  }

  if (latestVerdict === "UNCERTAIN") {
    return present("idle", "PAGE UNCLEAR");
  }

  return present("idle", "READY");
}
