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
