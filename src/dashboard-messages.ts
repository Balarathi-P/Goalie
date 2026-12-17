import type { AccessDecision } from "./access-controller";
import type {
  ActivityRecord,
  ActivitySummary,
} from "./activity-manager";
import type { Goal } from "./goal";

export interface DashboardRequest {
  type: "dashboard.get";
}

export type DashboardResponse =
  | {
      ok: true;
      goal: Goal | null;
      completed: boolean;
      completedSubtasks?: number[];
      summary: ActivitySummary;
      currentActivity?: ActivityRecord | null;
      recentActivity: ActivityRecord[];
      latestDecision: AccessDecision | null;
    }
  | { ok: false; error: string };
