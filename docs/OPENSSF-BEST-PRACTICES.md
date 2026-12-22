# OpenSSF Best Practices Badge - Application Draft

The [OpenSSF Best Practices Badge](https://www.bestpractices.dev) (formerly CII)
is applied for interactively on the website. This file drafts the answers for
the **passing** level from the actual repository state, so the submission is
mostly copy-paste.

## Project info for the form

| Field | Value |
|---|---|
| Project name | StackPanel |
| Description | Free, open-source, self-hosted web hosting control panel (websites, email, databases, Docker, DNS, security) for VPS and dedicated servers. |
| Homepage URL | https://stackpanel.astrixstudio.tech |
| Source code URL | https://github.com/ProTechPh/StackPanel |
| License | AGPL-3.0-only (`LICENSE`) |
| Documentation | `README.md`, `INSTALL.md`, `docs/` |
| Discussion / issue tracker | GitHub Issues |
| Contribution guide | `CONTRIBUTING.md` |
| Code of conduct | `CODE_OF_CONDUCT.md` |

## Draft answers (passing level)

Legend: **YES** = supported by the repo today, **CHECK** = needs your
confirmation, **NOT YET** = would be answered "no" today.

### Basics

| Question (short) | Answer | Evidence |
|---|---|---|
| Does the project have a descriptive name/description? | YES | `README.md`, this file |
| Homepage URL? | YES | https://stackpanel.astrixstudio.tech |
| Can you get the source code? | YES | GitHub repo, AGPL-3.0 |
| Is it a free OSS license? | YES | AGPL-3.0-only |
| Is the license in `LICENSE`? | YES | `LICENSE` |
| Docs for how to install/use? | YES | `INSTALL.md`, `docs/INSTALL-VPS.md` |
| Docs written in English? | YES | All docs |
| Public discussion forum? | YES | GitHub Issues |
| Contribution guide? | YES | `CONTRIBUTING.md` |
| Code of conduct? | YES | `CODE_OF_CONDUCT.md` |

### Change control

| Question (short) | Answer | Evidence |
|---|---|---|
| Public version-controlled source? | YES | GitHub |
| Public issue tracker? | YES | GitHub Issues + templates |
| Unique version numbering? | YES | `VERSION`, `v*` tags |
| Releases on GitHub Releases? | NOT YET | `release.yml` is ready; no `v*` release cut yet |
| Changelog? | YES | `CHANGELOG.md` |

### Reporting

| Question (short) | Answer | Evidence |
|---|---|---|
| Bug reporting process? | YES | Issue templates + `CONTRIBUTING.md` |
| Vulnerability reporting process (private)? | YES | `SECURITY.md` - GitHub private advisory + email |
| Response time to vulnerability report (≤14 days to acknowledge)? | YES | `SECURITY.md` commits to ≤72h acknowledgement |
| Vulnerabilities fixed/disclosed? | YES | Policy: coordinated disclosure after a fix |

### Quality

| Question (short) | Answer | Evidence |
|---|---|---|
| Builds from source? | YES | `ci.yml` builds api, agent, cli, web |
| Working build system? | YES | `Makefile` + CI |
| Automated test suite? | YES | Go tests (`go test`) |
| Tests run in CI? | YES | `ci.yml` (with `-race`) |
| Test policy documented? | YES | `CONTRIBUTING.md` |
| Measures test coverage? | YES | `coverage.out` artifact, ~69% |
| Static analysis / linters? | YES | `go vet`, CodeQL, ShellCheck, Biome |
| Compiler warnings enabled? | YES | `go vet`, `tsc -b` |
| Coding style documented/enforced? | YES | Biome config; Go standard formatting |

### Security

| Question (short) | Answer | Evidence |
|---|---|---|
| Secure design explained? | YES | `docs/SECURITY-HARDENING.md` |
| Uses cryptography correctly? | YES | Argon2id, mTLS, AES-256-GCM (see `SECURITY.md`) |
| Delivers securely? | YES | HTTPS install script, checksums |
| No known unpatched vulnerabilities? | YES | Dependabot: 0 open alerts |
| Signed releases? | NOT YET | `release.yml` signs checksums with cosign + attests provenance; takes effect on the first release |
| 2FA required for sensitive operations? | CHECK | Your GitHub account setting - enable it if not already |
| Vulnerability (CVE) process? | CHECK | Decide: request CVEs via GitHub Security Advisories on disclosure |

### Analysis

| Question (short) | Answer | Evidence |
|---|---|---|
| Dynamic analysis? | YES | `go test -race`, fuzzing (`apps/api/fuzz_test.go`) |
| Memory-safe / memory safety explained? | YES | Go (memory-safe); agent has no arbitrary shell |
| Assertions in tests? | YES | Standard Go test assertions |

## How to submit

1. Open https://www.bestpractices.dev and sign in with GitHub.
2. Add the project (name, URLs above) and fill the form using this draft.
3. For every CHECK/NOT YET row, answer honestly - a lower level now beats an
   inaccurate submission; you can level up later.
4. Once you have the badge ID, add it to `README.md` (I can do that for you).

## Notes

- The badge also feeds the OpenSSF Scorecard `CII-Best-Practices` check (0 today).
- `NOT YET` rows are mostly waiting on the first `v*` release, which the
  release workflow handles end to end.
