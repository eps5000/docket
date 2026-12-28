# Docket repo release staging

**Read when:** You are working in the Docket repo and staging a reviewed release.
**Don't read when:** You are working in another project's repo.

Docket's review copy is `docket-dev` at `http://127.0.0.1:7421`. For a reviewed release, use `docket-deploy stage --sha <commit>` from the Docket checkout as documented in `tools/docket-deploy/README.md`. Name that container, URL and candidate version in the packet's first step. The stage command makes a verified backup and stops before production swap. Close the epic after review-environment evidence and any declared owner acceptance; production is the owner's later Update, never a gate.
