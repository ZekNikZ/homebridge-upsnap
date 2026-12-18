# Maintainer setup

Notes for developing and releasing homebridge-upsnap. User documentation is in [README.md](README.md).

## Development

Needs Node.js 22.18 or newer: the tests use Node's built-in TypeScript support.

```sh
npm install
npm test             # build, type-check the tests, run unit + fake-server tests
npm run lint
npm run fake-upsnap  # a fake UpSnap on http://127.0.0.1:8090 (login homebridge / secret)
npm run watch        # rebuild and run Homebridge with test/hbConfig on every change
```

For `npm run watch`, put a `config.json` in `test/hbConfig/` (git-ignored) pointing at the fake UpSnap or your real one:

```json
{
  "bridge": { "name": "UpSnap Dev", "username": "0E:12:34:56:78:9A", "port": 51899, "pin": "031-45-154" },
  "accessories": [],
  "platforms": [
    { "platform": "UpSnap", "url": "http://127.0.0.1:8090", "username": "homebridge", "password": "secret" }
  ]
}
```

## Releasing

CI (`.github/workflows/ci.yml`) lints and tests every push to `main` and every pull request on Node 22, 24 and 26.

To publish a new version to npm:

1. Bump the version: `npm version patch` (or `minor` / `major`, or `prerelease --preid beta`), then `git push --follow-tags`.
2. Create a GitHub release for that tag: `gh release create v0.1.1 --generate-notes`. Mark it as a pre-release to publish under the `beta` dist-tag instead of `latest`.
3. Publishing the release runs `.github/workflows/publish.yml`. It reruns CI, checks that the tag matches `package.json`, and runs `npm publish`.
4. Check that the version is live: `npm view homebridge-upsnap dist-tags`. If npm shows it as staged instead, approve it under *Staged Packages* in your npmjs.com account settings (or `npm stage list homebridge-upsnap`, then `npm stage approve <stage-id>`). Approving needs your 2FA.

## One-time npm setup

npm only lets you set up trusted publishing for a package that already exists, so the first release used a token.

- [x] Create a granular npm token (read/write, bypass 2FA) and save it as the repository secret `NPM_TOKEN`.
- [x] Publish and approve the first release (0.1.0, staged by npm and approved by hand).
- [ ] On npmjs.com, open the package's *Settings → Trusted publishing* and add GitHub Actions with repository `ZekNikZ/homebridge-upsnap` and workflow `publish.yml`.
- [ ] Delete the secret (`gh secret delete NPM_TOKEN -R ZekNikZ/homebridge-upsnap`) and revoke the token on npmjs.com. Later releases log in through OIDC with no stored secret, and get provenance attestations because the repository is public.
