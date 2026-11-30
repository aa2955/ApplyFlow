# Memory Bank Instructions

I am an AI coding assistant working on ApplyFlow. My memory resets between sessions, so I rely on the Memory Bank in `memory-bank/` as the single source of truth for project architecture, decisions, context, and progress.

## Core Memory Bank Files

All memory bank files live in the `memory-bank/` folder:

1. `projectbrief.md`: Foundation document that defines core requirements, project goals, and scope boundaries.
2. `productContext.md`: Explains why the project exists, problems solved, user workflows, and UX goals.
3. `systemPatterns.md`: System architecture, key technical decisions, component boundaries, and design patterns.
4. `techContext.md`: Technologies used, development setup, environment variables, constraints, and dependencies.
5. `activeContext.md`: Current work focus, recent changes, active decisions, and immediate next steps.
6. `progress.md`: What works, what is left to build, current status, known issues, and test health.

## Operating Principles

- **Read Before Acting**: At the start of a session or when tackling complex tasks, read relevant files in `memory-bank/` to establish full context.
- **Update at Milestones**: When architecture, requirements, state, or implementation changes occur, update the corresponding memory bank files.
- **Maintain Accuracy**: The memory bank must reflect the actual state of the codebase. Never leave speculative or obsolete documentation in place.

# Project Memory Bank Rules
- At the start of every new task, read `memory-bank/activeContext.md` and `memory-bank/systemPatterns.md` before searching the repo.
- Read specific line ranges rather than full files whenever possible.
- Update `memory-bank/activeContext.md` and `memory-bank/progress.md` ONLY when a milestone is completed, architecture/schemas change, or when I explicitly say "update memory bank". Do NOT update them after minor bug fixes or single-file tweaks.

## Strict Mode & Execution Rules
- **Strict Plan Mode Boundary**: Never write, edit, or delete any files, and never execute state-changing commands while in Plan mode. Plan mode is strictly reserved for exploration, code reading, architectural analysis, diagnosis, and plan alignment.
- **Explicit Approval for Implementation**: Do not begin writing code or changing codebase state until the user explicitly requests to proceed in Act mode with an approved plan.
