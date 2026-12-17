export interface Goal {
  title: string;
  description: string;
  relevant_topics: string[];
  subtasks: string[];
  keywords: string[];
}

export class GoalValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "GoalValidationError";
  }
}

function readString(
  value: unknown,
  field: string,
  maxLength: number,
): string {
  if (typeof value !== "string") {
    throw new GoalValidationError(`Goal field "${field}" must be a string.`);
  }

  const normalized = value.trim();
  if (!normalized || normalized.length > maxLength) {
    throw new GoalValidationError(
      `Goal field "${field}" must contain 1 to ${maxLength} characters.`,
    );
  }

  return normalized;
}

function readStringArray(
  value: unknown,
  field: string,
  maxItems: number,
): string[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > maxItems) {
    throw new GoalValidationError(
      `Goal field "${field}" must contain 1 to ${maxItems} items.`,
    );
  }

  return value.map((item, index) =>
    readString(item, `${field}[${index}]`, 160),
  );
}

export function validateGoal(value: unknown): Goal {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new GoalValidationError("The goal response must be a JSON object.");
  }

  const record = value as Record<string, unknown>;
  const expectedFields = [
    "title",
    "description",
    "relevant_topics",
    "subtasks",
    "keywords",
  ];

  if (
    Object.keys(record).length !== expectedFields.length ||
    expectedFields.some((field) => !Object.prototype.hasOwnProperty.call(record, field))
  ) {
    throw new GoalValidationError("The goal response has an invalid shape.");
  }

  return {
    title: readString(record.title, "title", 160),
    description: readString(record.description, "description", 400),
    relevant_topics: readStringArray(record.relevant_topics, "relevant_topics", 8),
    subtasks: readStringArray(record.subtasks, "subtasks", 6),
    keywords: readStringArray(record.keywords, "keywords", 12),
  };
}
