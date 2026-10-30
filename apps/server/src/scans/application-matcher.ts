import type {
  ApplicationCandidate,
  CandidateMatch,
  CandidateMatchResult,
  StoredCandidate,
} from "../storage/local-store.js";

export const APPLICATION_MATCH_THRESHOLD = 0.85;
const AMBIGUOUS_MATCH_THRESHOLD = 0.75;
const REQUIRED_FIELD_SIMILARITY = 0.8;
const MATCH_MARGIN = 0.1;

export function matchApplicationUpdate(
  update: ApplicationCandidate,
  knownApplications: readonly StoredCandidate[],
): CandidateMatchResult {
  if (!update.company || !update.role) {
    return {
      status: "no_match",
      reason:
        "Both company and role are required to match an update confidently.",
      candidates: [],
    };
  }

  const scored = knownApplications
    .filter(
      (application) =>
        application.reviewStatus === "approved" &&
        application.proposalType === "new_application",
    )
    .map((application) => scoreApplication(update, application))
    .sort(
      (left, right) =>
        right.score - left.score ||
        left.candidateId.localeCompare(right.candidateId),
    );

  const plausible = scored.filter(
    (match) => match.score >= AMBIGUOUS_MATCH_THRESHOLD,
  );
  const ranked = plausible.slice(0, 5);
  const top = scored[0];
  if (
    top &&
    (top.companySimilarity < REQUIRED_FIELD_SIMILARITY ||
      top.roleSimilarity < REQUIRED_FIELD_SIMILARITY)
  ) {
    return {
      status: "no_match",
      reason:
        "Company and role must each reach 80% similarity before an update can be matched.",
      candidates: ranked,
    };
  }
  if (!top || top.score < APPLICATION_MATCH_THRESHOLD) {
    return {
      status: "no_match",
      reason: `No application met the ${APPLICATION_MATCH_THRESHOLD.toFixed(2)} confidence threshold using company (60%) and role (40%) similarity.`,
      candidates: ranked,
    };
  }

  const second = scored[1];
  if (
    (second && second.score >= APPLICATION_MATCH_THRESHOLD) ||
    (second &&
      second.score >= AMBIGUOUS_MATCH_THRESHOLD &&
      top.score - second.score < MATCH_MARGIN)
  ) {
    return {
      status: "ambiguous",
      reason:
        "More than one application has a plausible company-and-role match; choose the correct application during review.",
      candidates: ranked,
    };
  }

  return {
    status: "matched",
    reason: `Company similarity ${(top.companySimilarity * 100).toFixed(0)}%; role similarity ${(top.roleSimilarity * 100).toFixed(0)}%; combined score ${(top.score * 100).toFixed(0)}% (threshold ${(
      APPLICATION_MATCH_THRESHOLD * 100
    ).toFixed(0)}%).`,
    candidates: ranked,
  };
}

function scoreApplication(
  update: ApplicationCandidate,
  known: StoredCandidate,
): CandidateMatch {
  const companySimilarity = tokenSimilarity(
    update.company ?? "",
    known.candidate.company ?? "",
  );
  const roleSimilarity = tokenSimilarity(
    update.role ?? "",
    known.candidate.role ?? "",
  );
  const score = companySimilarity * 0.6 + roleSimilarity * 0.4;
  return {
    candidateId: known.id,
    company: known.candidate.company,
    role: known.candidate.role,
    companySimilarity,
    roleSimilarity,
    score,
  };
}

function tokenSimilarity(left: string, right: string): number {
  const leftTokens = normalize(left);
  const rightTokens = normalize(right);
  if (leftTokens.length === 0 || rightTokens.length === 0) {
    return 0;
  }

  const leftSet = new Set(leftTokens);
  const rightSet = new Set(rightTokens);
  const shared = [...leftSet].filter((token) => rightSet.has(token)).length;
  return (2 * shared) / (leftSet.size + rightSet.size);
}

function normalize(value: string): string[] {
  return normalizedText(value)
    .replace(
      /\b(incorporated|inc|limited|ltd|llc|corporation|corp|company|co)\b/g,
      " ",
    )
    .split(/\s+/)
    .filter(Boolean);
}

function normalizedText(value: string): string {
  return value
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .replace(/\s+/g, " ");
}
