# ApplyFlow repository instructions

## Branch and change workflow

- Make all repository changes on a feature branch named
  `feature/<short-kebab-case-description>`.
- Never commit or push directly to `dev`. Use a feature branch and a pull
  request targeting `dev` for development work.
- Do not commit directly to `main`; production changes flow through the
  repository's established pull-request and release process.
- If work starts on `dev` or `main`, switch to a suitable feature branch before
  editing. Do not commit unless the user explicitly asks for a commit.

## Backlog and sprint workflow

- Track product work as GitHub Issues in the ApplyFlow Product Backlog project.
  Use parent issues/sub-issues for hierarchy; labels classify work but do not
  create hierarchy. Pull requests describe code changes and should link the
  issue they implement.
- Use the project's weekly `Sprint` iteration field for time-boxed work.
- Before starting a sprint, refine and order the backlog, check dependencies
  and open user decisions, then agree on one sprint goal and a small set of
  ready issues that fit the user's solo capacity. Do not assign every open
  issue to the current sprint.
- Keep issues small enough to make visible progress within a week. Use
  checklists for implementation subtasks unless a task needs independent
  tracking, status, or dependencies.
- During the sprint, keep issue/project status current. If scope changes, make
  the tradeoff explicit rather than silently expanding the commitment.
- At sprint end, review what works, close only completed issues, return
  unfinished work to the backlog for replanning, and use a brief retrospective
  to adjust the next sprint. Do not invent velocity estimates before there is
  enough completed sprint history.

## Teaching and collaboration

- When the user asks how a DevOps, GitHub, or software-delivery concept works,
  explain the common industry practice, why teams use it, and relevant
  alternatives or tradeoffs; relate the explanation to ApplyFlow's workflow.
- Treat questions as learning opportunities, not just requests for a terse
  definition. Give useful context while keeping the advice practical for a
  solo-maintained project.

## Billing and external services

- Do not make changes involving billing or alter external services without the
  user's explicit permission for the specific change.
- This includes enabling, disabling, creating, deleting, upgrading, or
  reconfiguring paid plans, subscriptions, accounts, hosted services, or
  provisioned resources.
- If a task appears to require one of these actions, pause and ask before
  making the change. General authorization to work on the repository is not
  permission to change billing or external services.

## Local-first privacy

- Keep Gmail OAuth credentials, tokens, Gemini API keys, email content, and
  user workbooks out of source control and GitHub Actions.
- Keep personal data and credentials on the user's machine unless the user
  explicitly authorizes a specific data flow.
