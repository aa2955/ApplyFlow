# CI and build artifact policy

ApplyFlow is currently a local-only application. These workflows verify pull
requests and publish compiled build artifacts; they do not deploy the app to a
host or upload personal data.

## Workflow lanes

- Pull requests targeting `dev` run lint, formatting, type, test, build, and
  production-dependency audit checks.
- Pushes to `dev` rerun those checks and attach a development build artifact
  to the workflow run. Development artifacts are retained for 7 days.
- Version tags beginning with `v` (for example, `v1.0.0`) run the same checks
  and attach a production build artifact. Production artifacts are retained
  for 90 days.

The GitHub Actions environments are named `development` and `production`.
There are no required reviewers, approval gates, environment secrets, or
cloud-deployment credentials. Do not add Gmail OAuth credentials, Gemini API
keys, email content, or workbooks to GitHub Actions. Those are intended to
remain local to the user's machine.

## Repository settings

Configure a branch rule for `dev` requiring changes to arrive through a pull
request, requiring the `CI / verify` status check to pass, and preventing force
pushes and branch deletion. No approving review is required for this
single-maintainer repository. Work on `feature/<short-description>` branches
and merge them into `dev` through pull requests.

The GitHub `development` environment is limited to the `dev` branch and
`production` is limited to tags matching `v*`. Required reviewers are disabled.
These environment branch policies are configured in the repository settings;
the workflow also limits which refs can start a build.

The current repository is private on GitHub Free, which does not support
branch protection for private repositories. Until the repository plan changes,
the CI status is reported on pull requests but cannot be enforced as a merge
requirement by GitHub. Once branch protection is available, require pull
requests and the `CI / verify` job on `dev`, but do not require approving
reviews.
