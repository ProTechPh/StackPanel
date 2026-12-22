# Verifying a StackPanel Release

Every release published by `.github/workflows/release.yml` ships with:

| Asset | What it is |
|---|---|
| `SHA256SUMS.txt` | SHA-256 of every archive and SBOM in the release |
| `SHA256SUMS.txt.sigstore` | Keyless cosign signature of the checksums (Sigstore bundle) |
| `*.intoto.jsonl` | Build provenance attestation for the main archive |
| `*.sbom.spdx.json` | SPDX SBOM for each release archive |
| Attestation | Build provenance recorded by GitHub Actions |

The default `-node` archive is built for **linux/amd64**. The
`-node-arm64` archive is built for **linux/arm64** (the installer does
not select it automatically yet).

## 1. Check the checksums

Download the assets you need plus `SHA256SUMS.txt` into one directory, then:

```bash
sha256sum -c SHA256SUMS.txt --ignore-missing
```

## 2. Verify the signature

```bash
cosign verify-blob \
  --bundle SHA256SUMS.txt.sigstore \
  --certificate-identity-regexp '^https://github.com/<owner>/<repo>/\.github/workflows/release\.yml@refs/tags/v' \
  --certificate-oidc-issuer https://token.actions.githubusercontent.com \
  SHA256SUMS.txt
```

Replace `<owner>/<repo>` with the repository you downloaded from. A valid
result proves the checksums were produced by `release.yml` in that
repository, running from a `v*` tag, via GitHub Actions OIDC.

## 3. Verify build provenance

```bash
gh attestation verify stackpanel-v<version>-node.tar.gz --repo <owner>/<repo>
```

This checks that the archive was built by the release workflow in this
repository, not uploaded by hand.
