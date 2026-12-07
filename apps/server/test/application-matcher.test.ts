import { describe, expect, it } from "vitest";
import {
  APPLICATION_MATCH_THRESHOLD,
  matchApplicationUpdate,
} from "../src/scans/application-matcher.js";
import type {
  ApplicationCandidate,
  StoredCandidate,
} from "../src/storage/local-store.js";

const now = "2026-10-29T12:00:00.000Z";

describe("conservative application matching", () => {
  it("matches normalized company and similar role with a clear explanation", () => {
    const result = matchApplicationUpdate(
      candidate({ company: "Example Corp.", role: "Senior Software Engineer" }),
      [knownApplication("app-1", "Example, Inc", "Software Engineer")],
    );

    expect(result.status).toBe("matched");
    expect(result.candidates[0]).toMatchObject({
      candidateId: "app-1",
      companySimilarity: 1,
      roleSimilarity: 0.8,
      score: 0.92,
    });
    expect(result.reason).toContain("threshold 85%");
    expect(APPLICATION_MATCH_THRESHOLD).toBe(0.85);
  });

  it("returns no match when company or role evidence is missing", () => {
    const result = matchApplicationUpdate(
      candidate({ company: "Example Corp", role: null }),
      [knownApplication("app-1", "Example Corp", "Software Engineer")],
    );

    expect(result.status).toBe("no_match");
    expect(result.reason).toContain("Both company and role are required");
    expect(result.candidates).toEqual([]);
  });

  it("returns no match when either identity field is too dissimilar", () => {
    const result = matchApplicationUpdate(
      candidate({ company: "Example Corp", role: "Product Designer" }),
      [knownApplication("app-1", "Example Corp", "Software Engineer")],
    );

    expect(result.status).toBe("no_match");
    expect(result.reason).toContain("each reach 80% similarity");
  });

  it("returns ambiguous when multiple known applications clear the threshold", () => {
    const result = matchApplicationUpdate(
      candidate({ company: "Example Corp", role: "Software Engineer" }),
      [
        knownApplication("app-1", "Example Corp", "Software Engineer"),
        knownApplication("app-2", "Example Inc", "Software Engineer"),
      ],
    );

    expect(result.status).toBe("ambiguous");
    expect(result.candidates.map(({ candidateId }) => candidateId)).toEqual([
      "app-1",
      "app-2",
    ]);
    expect(result.reason).toContain("More than one application");
  });

  it("does not match dismissed candidates", () => {
    const dismissed = {
      ...knownApplication("app-1", "Example Corp", "Software Engineer"),
      reviewStatus: "dismissed" as const,
    };
    const result = matchApplicationUpdate(
      candidate({ company: "Example Corp", role: "Software Engineer" }),
      [dismissed],
    );

    expect(result.status).toBe("no_match");
    expect(result.candidates).toEqual([]);
  });
});

function candidate(
  overrides: Partial<ApplicationCandidate>,
): ApplicationCandidate {
  return {
    company: null,
    role: null,
    location: null,
    jobUrl: null,
    dateApplied: null,
    status: "Interview",
    lastUpdated: null,
    nextStep: null,
    contact: null,
    notes: null,
    ...overrides,
  };
}

function knownApplication(
  id: string,
  company: string,
  role: string,
): StoredCandidate {
  return {
    id,
    sourceGmailMessageId: `source-${id}`,
    candidate: candidate({ company, role, status: "Applied" }),
    proposalType: "new_application",
    matchResult: {
      status: "not_evaluated",
      reason: "New application",
      candidates: [],
    },
    reviewStatus: "approved",
    createdAt: now,
    updatedAt: now,
  };
}
