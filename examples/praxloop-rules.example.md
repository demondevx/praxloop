# Praxloop Custom Rules Example

Copy this file to `.praxloop/rules.md` in your project root to customize Praxloop quality checks for your repository.

Praxloop loads `.praxloop/rules.md` during discovery and verifies these rules automatically during build, visual review, and final audit gates (maximum 30 rules, 200 characters per rule).

## Copy and Typography Rules

- [no_em_dashes] Use standard hyphens (`-`) or colons (`:`) instead of Unicode em dashes or en dashes in all user-facing docs and UI copy.
- [forbidden_terms] Never ship placeholder copy: TODO, FIXME, Lorem ipsum, coming soon, TBD.
- [forbidden_terms] Keep UI text free of raw debug markers: console.log, stack trace, undefined, NaN.

## Repository and Security Hygiene Rules

- [required_files] Keep README.md, SECURITY.md, and .gitignore present at the repository root.
- [forbidden_terms] Never commit real secrets or private key filenames: .env.local, id_rsa, private_key.
- [subjective] Every public CLI option and environment variable added to source code must be documented in README.md.

## Reliability and Testing Rules

- [subjective] Every new public route, command handler, or state transition must include at least one automated happy-path and one error-path test.
- [subjective] Surface actionable error messages that tell the user how to fix misconfiguration rather than swallowing exceptions silently.
- [subjective] Keep interactive forms and keyboard navigation accessible with visible focus indicators and descriptive labels.
