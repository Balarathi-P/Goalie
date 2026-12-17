import type { Goal } from "./goal";
import type {
  RelevanceClassification,
} from "./relevance-classifier";
import type { PageSnapshot } from "./page-analyzer";

export type CurrentTabInfo = Pick<chrome.tabs.Tab, "id" | "url"> & {
  id: number;
  url: string;
};

export type DistractionHandlingBehavior = "allow" | "review" | "block";
export type AccessAction = "ALLOW" | "REVIEW" | "BLOCK";
export type AccessDecisionBasis =
  | "RELEVANT"
  | "IRRELEVANT"
  | "UNCERTAIN"
  | "NO_ACTIVE_GOAL"
  | "CLASSIFICATION_ERROR";

/** A tab-scoped recommendation; it does not intercept navigation or mutate the page. */
export interface AccessDecision {
  tabId: number;
  pageUrl: string;
  action: AccessAction;
  basis: AccessDecisionBasis;
  reason: string;
  classification?: RelevanceClassification;
  error?: string;
}

export type PageClassifier = (
  page: PageSnapshot,
  goal: Goal,
) => Promise<RelevanceClassification>;

export interface AccessControllerOptions {
  classify: PageClassifier;
  distractionBehavior: DistractionHandlingBehavior;
}

interface CachedDecision {
  key: string;
  result: Promise<AccessDecision>;
}

export class AccessController {
  private readonly cache = new Map<number, CachedDecision>();

  constructor(private readonly options: AccessControllerOptions) {}

  evaluate(
    tab: CurrentTabInfo,
    page: PageSnapshot,
    goal: Goal | null,
  ): Promise<AccessDecision> {
    if (!goal) {
      return Promise.resolve({
        tabId: tab.id,
        pageUrl: tab.url,
        action: "ALLOW",
        basis: "NO_ACTIVE_GOAL",
        reason: "No active goal is set, so the page was not classified.",
      });
    }

    const key = JSON.stringify({ tabUrl: tab.url, page, goal });
    const cached = this.cache.get(tab.id);
    if (cached?.key === key) {
      return cached.result;
    }

    const result = this.classifyAndDecide(tab.id, tab.url, page, goal);
    const entry = { key, result };
    this.cache.set(tab.id, entry);

    return result.then((decision) => {
      if (
        decision.basis === "CLASSIFICATION_ERROR" &&
        this.cache.get(tab.id) === entry
      ) {
        this.cache.delete(tab.id);
      }
      return decision;
    });
  }

  forgetTab(tabId: number): void {
    this.cache.delete(tabId);
  }

  clear(): void {
    this.cache.clear();
  }

  private async classifyAndDecide(
    tabId: number,
    pageUrl: string,
    page: PageSnapshot,
    goal: Goal,
  ): Promise<AccessDecision> {
    try {
      const classification = await this.options.classify(page, goal);
      switch (classification.verdict) {
        case "RELEVANT":
          return {
            tabId,
            pageUrl,
            action: "ALLOW",
            basis: "RELEVANT",
            reason: classification.reason,
            classification,
          };
        case "UNCERTAIN":
          return {
            tabId,
            pageUrl,
            action: "REVIEW",
            basis: "UNCERTAIN",
            reason: classification.reason,
            classification,
          };
        case "IRRELEVANT":
          return {
            tabId,
            pageUrl,
            action: this.getDistractionAction(),
            basis: "IRRELEVANT",
            reason: classification.reason,
            classification,
          };
      }
    } catch (error) {
      const message =
        error instanceof Error && error.message.trim()
          ? error.message
          : "The relevance classifier failed.";
      return {
        tabId,
        pageUrl,
        action: "ALLOW",
        basis: "CLASSIFICATION_ERROR",
        reason: "Classification failed; allowing the page rather than treating it as irrelevant.",
        error: message,
      };
    }
  }

  private getDistractionAction(): AccessAction {
    switch (this.options.distractionBehavior) {
      case "block":
        return "BLOCK";
      case "review":
        return "REVIEW";
      case "allow":
        return "ALLOW";
    }
  }
}
