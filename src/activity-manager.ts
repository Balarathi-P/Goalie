import type { Goal } from "./goal";
import type { PageSnapshot } from "./page-analyzer";
import type {
  RelevanceClassification,
  RelevanceVerdict,
} from "./relevance-classifier";

const ACTIVITY_STATE_KEY = "activityState";
const ACTIVE_GOAL_KEY = "activeGoal";

export interface ActivityRecord {
  id: string;
  goalId: string;
  url: string;
  domain: string;
  title: string;
  verdict: RelevanceVerdict;
  visitStartedAt: number;
  visitEndedAt: number;
  estimatedActiveTabDurationMs: number;
}

export interface ActivityTotals {
  totalTrackedTimeMs: number;
  relevantTimeMs: number;
  irrelevantTimeMs: number;
  uncertainTimeMs: number;
  visitCount: number;
}

export interface ActivitySummary extends ActivityTotals {
  byGoal: Record<string, ActivityTotals>;
}

interface ActiveVisit {
  tabId: number;
  windowId: number;
  goalId: string;
  url: string;
  domain: string;
  title: string;
  verdict: RelevanceVerdict;
  visitStartedAt: number;
}

interface ActivityState {
  records: ActivityRecord[];
  activeVisit: ActiveVisit | null;
}

interface ActivityEvent<Listener> {
  addListener(listener: Listener): void;
}

export interface ActivityManagerChromeApi {
  storage: {
    local: {
      get(key: string): Promise<Record<string, unknown>>;
      set(items: Record<string, unknown>): Promise<void>;
    };
    onChanged: ActivityEvent<
      (changes: Record<string, { newValue?: unknown }>, areaName: string) => void
    >;
  };
  tabs: {
    onActivated: ActivityEvent<
      (activeInfo: { tabId: number; windowId: number }) => void
    >;
    onUpdated: ActivityEvent<
      (
        tabId: number,
        changeInfo: { url?: string },
        tab: { url?: string; title?: string },
      ) => void
    >;
    onRemoved: ActivityEvent<(tabId: number) => void>;
    query(queryInfo: {
      active?: boolean;
      windowId?: number;
    }): Promise<Array<{ id?: number }>>;
    sendMessage(tabId: number, message: unknown): Promise<unknown>;
  };
  windows: {
    onFocusChanged: ActivityEvent<(windowId: number) => void>;
    getLastFocused(): Promise<{ id?: number }>;
  };
  runtime: {
    onStartup: ActivityEvent<() => void>;
  };
}

export interface ActivityManagerOptions {
  now?: () => number;
  createId?: () => string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isVerdict(value: unknown): value is RelevanceVerdict {
  return (
    value === "RELEVANT" ||
    value === "IRRELEVANT" ||
    value === "UNCERTAIN"
  );
}

export function isPageSnapshot(value: unknown): value is PageSnapshot {
  return (
    isRecord(value) &&
    typeof value.url === "string" &&
    typeof value.domain === "string" &&
    typeof value.title === "string" &&
    typeof value.description === "string" &&
    Array.isArray(value.headings) &&
    value.headings.every((heading) => typeof heading === "string") &&
    typeof value.text === "string" &&
    typeof value.language === "string"
  );
}

export function isRelevanceClassification(
  value: unknown,
): value is RelevanceClassification {
  return (
    isRecord(value) &&
    isVerdict(value.verdict) &&
    typeof value.confidence === "number" &&
    Number.isFinite(value.confidence) &&
    value.confidence >= 0 &&
    value.confidence <= 1 &&
    typeof value.reason === "string" &&
    value.reason.trim().length > 0
  );
}

function isActivityRecord(value: unknown): value is ActivityRecord {
  return (
    isRecord(value) &&
    typeof value.id === "string" &&
    typeof value.goalId === "string" &&
    typeof value.url === "string" &&
    typeof value.domain === "string" &&
    typeof value.title === "string" &&
    isVerdict(value.verdict) &&
    typeof value.visitStartedAt === "number" &&
    Number.isFinite(value.visitStartedAt) &&
    typeof value.visitEndedAt === "number" &&
    Number.isFinite(value.visitEndedAt) &&
    typeof value.estimatedActiveTabDurationMs === "number" &&
    Number.isFinite(value.estimatedActiveTabDurationMs) &&
    value.estimatedActiveTabDurationMs >= 0
  );
}

function isActiveVisit(value: unknown): value is ActiveVisit {
  return (
    isRecord(value) &&
    typeof value.tabId === "number" &&
    typeof value.windowId === "number" &&
    typeof value.goalId === "string" &&
    typeof value.url === "string" &&
    typeof value.domain === "string" &&
    typeof value.title === "string" &&
    isVerdict(value.verdict) &&
    typeof value.visitStartedAt === "number" &&
    Number.isFinite(value.visitStartedAt)
  );
}

function readActivityState(value: unknown): ActivityState {
  if (value === undefined) {
    return { records: [], activeVisit: null };
  }
  if (!isRecord(value)) {
    throw new Error("Stored activity state is invalid.");
  }

  const records = value.records === undefined ? [] : value.records;
  if (!Array.isArray(records) || !records.every(isActivityRecord)) {
    throw new Error("Stored activity records are invalid.");
  }

  const activeVisit = value.activeVisit === undefined ? null : value.activeVisit;
  if (activeVisit !== null && !isActiveVisit(activeVisit)) {
    throw new Error("Stored active visit is invalid.");
  }

  return { records: records.slice(), activeVisit };
}

function getDomain(url: string): string {
  try {
    const parsedUrl = new URL(url);
    return parsedUrl.protocol === "http:" || parsedUrl.protocol === "https:"
      ? parsedUrl.hostname
      : "";
  } catch {
    return "";
  }
}

export async function getGoalId(goal: Goal): Promise<string> {
  const data = new TextEncoder().encode(JSON.stringify(goal));
  const digest = await crypto.subtle.digest("SHA-256", data);
  const hash = Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
  return `goal-${hash}`;
}

function emptyTotals(): ActivityTotals {
  return {
    totalTrackedTimeMs: 0,
    relevantTimeMs: 0,
    irrelevantTimeMs: 0,
    uncertainTimeMs: 0,
    visitCount: 0,
  };
}

function getActiveVisitRecord(
  visit: ActiveVisit,
  now: number,
): ActivityRecord {
  const visitEndedAt = Math.max(visit.visitStartedAt, now);
  return {
    id: `active-${visit.tabId}-${visit.visitStartedAt}`,
    goalId: visit.goalId,
    url: visit.url,
    domain: visit.domain,
    title: visit.title,
    verdict: visit.verdict,
    visitStartedAt: visit.visitStartedAt,
    visitEndedAt,
    estimatedActiveTabDurationMs: visitEndedAt - visit.visitStartedAt,
  };
}

function addRecord(totals: ActivityTotals, record: ActivityRecord): void {
  const duration = Math.max(0, record.estimatedActiveTabDurationMs);
  totals.totalTrackedTimeMs += duration;
  totals.visitCount += 1;

  switch (record.verdict) {
    case "RELEVANT":
      totals.relevantTimeMs += duration;
      break;
    case "IRRELEVANT":
      totals.irrelevantTimeMs += duration;
      break;
    case "UNCERTAIN":
      totals.uncertainTimeMs += duration;
      break;
  }
}

export function summarizeActivity(
  records: readonly ActivityRecord[],
): ActivitySummary {
  const summary: ActivitySummary = { ...emptyTotals(), byGoal: {} };

  for (const record of records) {
    addRecord(summary, record);
    const goalTotals = summary.byGoal[record.goalId] ?? emptyTotals();
    addRecord(goalTotals, record);
    summary.byGoal[record.goalId] = goalTotals;
  }

  return summary;
}

export class ActivityManager {
  private state: ActivityState = { records: [], activeVisit: null };
  private loaded = false;
  private installed = false;
  private queue: Promise<unknown> = Promise.resolve();
  private focusedWindowId: number | null = null;
  private activeTabId: number | null = null;
  private readonly now: () => number;
  private readonly createId: () => string;

  constructor(
    private readonly api: ActivityManagerChromeApi,
    private readonly getActiveGoal: () => Promise<Goal | null>,
    options: ActivityManagerOptions = {},
  ) {
    this.now = options.now ?? Date.now;
    this.createId = options.createId ?? (() => crypto.randomUUID());
  }

  install(): Promise<void> {
    if (this.installed) {
      return this.whenIdle();
    }
    this.installed = true;

    this.api.tabs.onActivated.addListener(({ tabId, windowId }) => {
      this.run(() => this.handleTabActivated(tabId, windowId));
    });
    this.api.tabs.onUpdated.addListener((tabId, changeInfo) => {
      const url = changeInfo.url;
      if (typeof url === "string") {
        this.run(() => this.handleNavigation(tabId, url));
      }
    });
    this.api.tabs.onRemoved.addListener((tabId) => {
      this.run(() => this.handleTabRemoved(tabId));
    });
    this.api.windows.onFocusChanged.addListener((windowId) => {
      this.run(() => this.handleWindowFocusChanged(windowId));
    });
    this.api.storage.onChanged.addListener((changes, areaName) => {
      if (areaName === "local" && ACTIVE_GOAL_KEY in changes) {
        this.run(() => this.handleGoalChanged());
      }
    });
    this.api.runtime.onStartup.addListener(() => {
      this.run(() => this.handleBrowserStartup());
    });

    return this.enqueue(() => this.reconcile());
  }

  recordPageSnapshot(tabId: number, page: PageSnapshot): Promise<void> {
    return this.enqueue(() => this.applyPageSnapshot(tabId, page));
  }

  recordClassification(
    tabId: number,
    page: PageSnapshot,
    goal: Goal,
    classification: RelevanceClassification,
  ): Promise<void> {
    return this.enqueue(() =>
      this.applyClassification(tabId, page, goal, classification),
    );
  }

  getActivityRecords(): Promise<ActivityRecord[]> {
    return this.enqueue(() => this.state.records.map((record) => ({ ...record })));
  }

  getCurrentActivityRecord(): Promise<ActivityRecord | null> {
    return this.enqueue(() => {
      const activeVisit = this.state.activeVisit;
      if (!activeVisit?.url || !activeVisit.domain) {
        return null;
      }
      return getActiveVisitRecord(activeVisit, this.now());
    });
  }

  getActivitySummary(): Promise<ActivitySummary> {
    return this.enqueue(() => {
      const records = this.state.records.slice();
      const activeVisit = this.state.activeVisit;
      if (activeVisit?.url && activeVisit.domain) {
        records.push(getActiveVisitRecord(activeVisit, this.now()));
      }
      return summarizeActivity(records);
    });
  }

  whenIdle(): Promise<void> {
    return this.queue.then(() => undefined);
  }

  private run(operation: () => Promise<void>): void {
    void this.enqueue(operation).catch((error: unknown) => {
      console.error("[Goalie] Activity tracking failed:", error);
    });
  }

  private enqueue<T>(operation: () => Promise<T> | T): Promise<T> {
    const result = this.queue.then(async () => {
      await this.ensureLoaded();
      return operation();
    });
    this.queue = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  private async ensureLoaded(): Promise<void> {
    if (this.loaded) {
      return;
    }
    const values = await this.api.storage.local.get(ACTIVITY_STATE_KEY);
    this.state = readActivityState(values[ACTIVITY_STATE_KEY]);
    this.loaded = true;
  }

  private async persist(): Promise<void> {
    await this.api.storage.local.set({ [ACTIVITY_STATE_KEY]: this.state });
  }

  private async reconcile(): Promise<void> {
    const window = await this.api.windows.getLastFocused();
    const windowId = window.id;
    const tabId =
      typeof windowId === "number" && windowId >= 0
        ? await this.getActiveTabId(windowId)
        : null;

    if (windowId === undefined || windowId < 0 || tabId === null) {
      await this.finishActive(this.now());
      this.focusedWindowId = null;
      this.activeTabId = null;
      return;
    }

    const goal = await this.getActiveGoal();
    const goalId = goal ? await getGoalId(goal) : null;
    const activeVisit = this.state.activeVisit;

    if (
      activeVisit?.tabId === tabId &&
      activeVisit.windowId === windowId &&
      activeVisit.goalId === goalId
    ) {
      this.focusedWindowId = windowId;
      this.activeTabId = tabId;
      this.requestPageSnapshot(tabId);
      return;
    }

    await this.finishActive(this.now());
    this.focusedWindowId = windowId;
    this.activeTabId = tabId;
    await this.startVisit(tabId, windowId);
    this.requestPageSnapshot(tabId);
  }

  private async handleBrowserStartup(): Promise<void> {
    // A prior browser session has no reliable stop time; discard its open segment.
    this.state.activeVisit = null;
    await this.persist();
    await this.reconcile();
  }

  private async handleTabActivated(
    tabId: number,
    windowId: number,
  ): Promise<void> {
    if (this.focusedWindowId !== windowId) {
      return;
    }
    await this.switchTo(tabId, windowId);
  }

  private async handleNavigation(tabId: number, url: string): Promise<void> {
    if (tabId !== this.activeTabId || this.focusedWindowId === null) {
      return;
    }

    const activeVisit = this.state.activeVisit;
    if (activeVisit?.tabId === tabId && activeVisit.url === url) {
      return;
    }

    const previous = activeVisit?.tabId === tabId ? activeVisit : null;
    await this.finishActive(this.now());
    await this.startVisit(tabId, this.focusedWindowId, {
      url,
      domain: getDomain(url),
      title: previous?.title ?? "",
    });
    this.requestPageSnapshot(tabId, url);
  }

  private async handleTabRemoved(tabId: number): Promise<void> {
    if (this.activeTabId !== tabId) {
      return;
    }
    await this.finishActive(this.now());
    this.activeTabId = null;
    this.focusedWindowId = null;
  }

  private async handleWindowFocusChanged(windowId: number): Promise<void> {
    if (windowId < 0) {
      await this.finishActive(this.now());
      this.focusedWindowId = null;
      this.activeTabId = null;
      return;
    }

    const tabId = await this.getActiveTabId(windowId);
    if (tabId === null) {
      await this.finishActive(this.now());
      this.focusedWindowId = windowId;
      this.activeTabId = null;
      return;
    }
    await this.switchTo(tabId, windowId);
  }

  private async handleGoalChanged(): Promise<void> {
    const goal = await this.getActiveGoal();
    const newGoalId = goal ? await getGoalId(goal) : null;
    const activeVisit = this.state.activeVisit;

    if (activeVisit?.goalId === newGoalId) {
      return;
    }

    const previous =
      activeVisit &&
      activeVisit.tabId === this.activeTabId &&
      activeVisit.windowId === this.focusedWindowId
        ? activeVisit
        : null;
    await this.finishActive(this.now());

    if (
      goal &&
      this.activeTabId !== null &&
      this.focusedWindowId !== null
    ) {
      await this.startVisit(this.activeTabId, this.focusedWindowId, previous ?? undefined);
      this.requestPageSnapshot(this.activeTabId);
    }
  }

  private async switchTo(tabId: number, windowId: number): Promise<void> {
    const sameTab =
      this.activeTabId === tabId && this.focusedWindowId === windowId;
    if (!sameTab) {
      await this.finishActive(this.now());
    }

    this.focusedWindowId = windowId;
    this.activeTabId = tabId;

    if (!sameTab || !this.state.activeVisit) {
      await this.startVisit(tabId, windowId);
    }
    this.requestPageSnapshot(tabId);
  }

  private async startVisit(
    tabId: number,
    windowId: number,
    page?: Pick<ActiveVisit, "url" | "domain" | "title">,
  ): Promise<void> {
    const goal = await this.getActiveGoal();
    if (!goal) {
      this.state.activeVisit = null;
      await this.persist();
      return;
    }

    this.state.activeVisit = {
      tabId,
      windowId,
      goalId: await getGoalId(goal),
      url: page?.url ?? "",
      domain: page?.domain ?? "",
      title: page?.title ?? "",
      verdict: "UNCERTAIN",
      visitStartedAt: this.now(),
    };
    await this.persist();
  }

  private async finishActive(endedAt: number): Promise<void> {
    const activeVisit = this.state.activeVisit;
    if (!activeVisit) {
      return;
    }

    const visitEndedAt = Math.max(activeVisit.visitStartedAt, endedAt);
    if (activeVisit.url && activeVisit.domain) {
      this.state.records.push({
        id: this.createId(),
        goalId: activeVisit.goalId,
        url: activeVisit.url,
        domain: activeVisit.domain,
        title: activeVisit.title,
        verdict: activeVisit.verdict,
        visitStartedAt: activeVisit.visitStartedAt,
        visitEndedAt,
        estimatedActiveTabDurationMs:
          visitEndedAt - activeVisit.visitStartedAt,
      });
    }
    this.state.activeVisit = null;
    await this.persist();
  }

  private async applyPageSnapshot(
    tabId: number,
    page: PageSnapshot,
  ): Promise<void> {
    if (!isPageSnapshot(page)) {
      throw new Error("Activity Manager received an invalid page snapshot.");
    }
    if (
      this.activeTabId !== tabId ||
      this.focusedWindowId === null ||
      !page.url
    ) {
      return;
    }

    const activeVisit = this.state.activeVisit;
    if (activeVisit?.tabId !== tabId) {
      await this.startVisit(tabId, this.focusedWindowId);
    } else if (activeVisit.url && activeVisit.url !== page.url) {
      await this.finishActive(this.now());
      await this.startVisit(tabId, this.focusedWindowId);
    }

    const currentVisit = this.state.activeVisit;
    if (!currentVisit || currentVisit.tabId !== tabId) {
      return;
    }
    currentVisit.url = page.url;
    currentVisit.domain = page.domain || getDomain(page.url);
    currentVisit.title = page.title;
    await this.persist();
  }

  private async applyClassification(
    tabId: number,
    page: PageSnapshot,
    goal: Goal,
    classification: RelevanceClassification,
  ): Promise<void> {
    if (!isRelevanceClassification(classification)) {
      throw new Error("Activity Manager received an invalid classification.");
    }
    const activeGoal = await this.getActiveGoal();
    if (!activeGoal) {
      return;
    }

    const [activeGoalId, classifiedGoalId] = await Promise.all([
      getGoalId(activeGoal),
      getGoalId(goal),
    ]);
    if (activeGoalId !== classifiedGoalId) {
      return;
    }

    await this.applyPageSnapshot(tabId, page);
    const activeVisit = this.state.activeVisit;
    if (
      activeVisit?.tabId === tabId &&
      activeVisit.goalId === activeGoalId &&
      activeVisit.url === page.url
    ) {
      activeVisit.verdict = classification.verdict;
      await this.persist();
    }
  }

  private async getActiveTabId(windowId: number): Promise<number | null> {
    const tabs = await this.api.tabs.query({ active: true, windowId });
    return typeof tabs[0]?.id === "number" ? tabs[0].id : null;
  }

  private requestPageSnapshot(tabId: number, expectedUrl?: string): void {
    void this.api.tabs
      .sendMessage(tabId, {
        type: "activity.request-page-snapshot",
        expectedUrl,
      })
      .then((response) => {
        if (isRecord(response) && isPageSnapshot(response.snapshot)) {
          return this.recordPageSnapshot(tabId, response.snapshot);
        }
        return undefined;
      })
      .catch((error: unknown) => {
        console.debug(
          "[Goalie] Page snapshot is not available for the active tab:",
          error,
        );
      });
  }
}
