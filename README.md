<img src="assets/icon.svg" width="64" height="64" alt="">

# homebridge-upsnap

A [Homebridge](https://homebridge.io) plugin that brings the devices from your [UpSnap](https://github.com/seriousm4x/UpSnap) Wake-on-LAN dashboard into Apple Home.

Each UpSnap device appears as a switch:

- **On** means UpSnap sees the device online.
- **Turning it on** sends the Wake-on-LAN packet through UpSnap.
- **Turning it off** runs the device's shutdown command in UpSnap, or sends it to sleep with sleep-on-lan, if you've set one up.

The device list comes from UpSnap, so new, renamed and deleted devices show up in Home on their own. Homebridge needs no extra network permissions, because UpSnap sends the packets.

## Requirements

- UpSnap 5.x reachable from the Homebridge host
- Homebridge 1.8 or 2.x, Node.js 22.12 or newer

## Setup

1. **Create an UpSnap user for Homebridge.** In UpSnap, go to *Users*, add a user (for example `homebridge`), and give it **Read** and **Power** permission on the devices you want in HomeKit. You can use an admin (superuser) account instead, but a limited user is safer.
2. **Install the plugin** and configure it in the Homebridge UI, or add this to `config.json`:

```json
{
  "platforms": [
    {
      "platform": "UpSnap",
      "url": "http://192.168.1.10:8090",
      "username": "homebridge",
      "password": "your-password"
    }
  ]
}
```

### Options

| Option | Default | Description |
|---|---|---|
| `url` | required | The address you open UpSnap at. A sub-path behind a reverse proxy works. |
| `username`, `password` | required | The UpSnap account to log in as. |
| `accountType` | `user` | `superuser` to log in as an UpSnap admin. |
| `offAction` | `shutdown` | What turning a switch off does: `shutdown`, `sleep` (sleep-on-lan) or `none`. If a device has no shutdown command (or sleep-on-lan) set up, its switch flips back on. |
| `realtime` | `true` | Follow UpSnap's realtime stream so status changes reach HomeKit at once. |
| `pollInterval` | `30` | Seconds between full refreshes of the device list. Minimum 5. |
| `requestTimeout` | `10` | Seconds before an UpSnap request is abandoned. |
| `includeDevices` | all | Only show these devices (names or ids). |
| `excludeDevices` | none | Hide these devices (names or ids). |

## Good to know

- **How fast the status updates** depends on UpSnap's own ping interval (*Settings → Ping interval*). This plugin only passes the status along.
- **"Lazy ping".** With this UpSnap setting on, UpSnap pauses pinging while nobody has the dashboard open. With `realtime` on (the default), this plugin counts as a connected viewer, so pings keep running. If you turn `realtime` off, turn lazy ping off too, or the status freezes.
- **While a device boots or shuts down** UpSnap reports it as *pending*. If the change came from HomeKit, the switch shows where the device is heading. If the device doesn't come up within UpSnap's wake timeout, the switch flips back off.
- **If UpSnap is unreachable**, the switches show *No Response* and come back on their own. The accessories are kept, so your rooms and automations survive an outage.
- **Keep UpSnap on your LAN.** Access to UpSnap's API can amount to shell access on your network. HomeKit remote access goes through your home hub, so UpSnap never needs to be exposed.

## Development

```sh
npm install
npm test             # build, type-check the tests, run unit + fake-server tests
npm run lint
npm run fake-upsnap  # a fake UpSnap on http://127.0.0.1:8090 (login homebridge / secret)
npm run watch        # rebuild and run Homebridge with test/hbConfig on every change
```

For `npm run watch`, put a `config.json` in `test/hbConfig/` (git-ignored) pointing at the fake UpSnap or your real one.

## Releasing

CI (`.github/workflows/ci.yml`) lints and tests every push and pull request on Node 22, 24 and 26.

To publish to npm:

1. Bump the version: `npm version patch` (or `minor` / `major`, or `prerelease --preid beta`), then `git push --follow-tags`.
2. Create a GitHub release for that tag, for example `gh release create v0.1.1 --generate-notes`. Mark it as a pre-release to publish under the `beta` dist-tag instead of `latest`.

Publishing the release runs `.github/workflows/publish.yml`. It runs CI again, checks that the tag matches `package.json`, and runs `npm publish`.

**One-time npm setup.** npm only lets you configure trusted publishing for a package that already exists, so the first release needs a token:

1. On npmjs.com, create a granular access token with read and write access to packages and "bypass 2FA" enabled. Save it as the repository secret `NPM_TOKEN` (`gh secret set NPM_TOKEN`).
2. Publish the first release.
3. On npmjs.com, open the package's *Settings → Trusted publishing* and add GitHub Actions with repository `ZekNikZ/homebridge-upsnap` and workflow `publish.yml`.
4. Delete the `NPM_TOKEN` secret and the token. Later releases log in through OIDC, so no stored secret is needed. npm only adds provenance attestations while the repository is public.

## License

[Apache-2.0](LICENSE)
