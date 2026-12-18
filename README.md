<img src="assets/icon.svg" width="64" height="64" alt="">

# homebridge-upsnap

[![CI](https://github.com/ZekNikZ/homebridge-upsnap/actions/workflows/ci.yml/badge.svg)](https://github.com/ZekNikZ/homebridge-upsnap/actions/workflows/ci.yml)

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
2. **Install the plugin.** In the Homebridge UI, open *Plugins*, search for `homebridge-upsnap` and install it. Without the UI, run `npm install -g homebridge-upsnap`.
3. **Configure it** in the plugin's settings in the Homebridge UI, or add this to `config.json`:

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

## Problems and ideas

Open an issue at [github.com/ZekNikZ/homebridge-upsnap/issues](https://github.com/ZekNikZ/homebridge-upsnap/issues). Include your Homebridge log with debug mode on, if you can.

## License

[Apache-2.0](LICENSE)
