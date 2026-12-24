# Docket repo release staging

**Read when:** You are working in the Docket repo and staging a reviewed release.
**Don't read when:** You are working in another project's repo.

Docket's staging copy is `docket-dev` at `http://127.0.0.1:7421`. For a reviewed release, use `docket-deploy stage --sha <commit>` from the Docket checkout as documented in `tools/docket-deploy/README.md`. Name that container, URL and candidate version in the packet's first step. The stage command makes a verified backup and stops before production swap. Follow the Docket Workflow notes for deploy authority and the production gate.
