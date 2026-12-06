# Firescope shim for Bullet R1 v2, firmware 668

Firescope 1.0.3's own Bullet R1 driver does not work with firmware 668: the USB endpoint and data layout changed, and Windows shows the roaster as a COM port. This replaces that driver with one that uses the COM port.

**Other models:** it should also work with the Aillio R2 and R2 Pro, since they use the same protocol as the Bullet R1 v2 on firmware 668. **This is untested.** Only the Bullet R1 v2 has been checked. On an R2 or R2 Pro, select the Bullet R1 machine in Firescope. The USB product ID may differ, so set `FIRESCOPE_R1_PORT` to the COM port or device path if it is not found.

Files (keep them in one folder):

- `README.md`
- `install-firescope-shim.ps1`: installer
- `bullet-r1.driver.js`: the driver

## Install (Windows)

You need Firescope 1.0.3, Node.js, and internet access the first time (to fetch `@electron/asar`).

1. In Device Manager the roaster must appear as **USB Serial Device (COMx)**. If it uses a WinUSB/Zadig driver, uninstall that driver first.
2. Close Firescope and RoasTime.
3. Open PowerShell in this folder and run:

```powershell
powershell -ExecutionPolicy Bypass -File .\install-firescope-shim.ps1
```

`-ExecutionPolicy Bypass` applies to this one run only. It is needed on PCs that allow only signed scripts.

The installer finds Firescope by itself. If it can't, add `-Resources "C:\path\to\Firescope\resources"` (run as Administrator if that is under Program Files).

What it does: unpacks `app.asar` into `resources\app`, puts the driver there, and renames `app.asar` to `app.asar.bak`. The rename is required, because Firescope loads `app.asar` first if it exists.

## Undo

Close Firescope, then:

```powershell
powershell -ExecutionPolicy Bypass -File .\install-firescope-shim.ps1 -Undo
```

Or rename `app.asar.bak` back to `app.asar` by hand. Do **not** just delete `resources\app`: without `app.asar`, Firescope will not start.

## After a Firescope update

An update will probably bring back `app.asar` and the old driver. Run the installer again. It stops if the version is not 1.0.3, because the driver has not been checked against other versions. `-Force` skips that check.

## Using it

- BT is the bean probe. ET is the infrared bean sensor (IBTS), not air temperature.
- To open the controls, click the two-arrow icon at the top of the ET/BT panel.
- Power and fan move one step at a time. Each step is confirmed by the roaster before the next, at about 0.5 to 0.7 s per step. They work only while the roaster reports that it is roasting.
- If a step does not go as expected, the change stops and the reason is written to the log.
- PRS is the same as the roaster's main button: it moves to the next stage. It is never greyed out.
- The roaster's own button does not start or stop a roast in Firescope.
- The port is found automatically (USB VID 0483). To set it yourself, use the environment variable `FIRESCOPE_R1_PORT=COM3`.
- Log: `%APPDATA%\Firescope\logs\main.log`

## Safety

- Stay at the roaster. In an emergency use its own controls: P9 to P0 from Firescope takes about 6 s.
- If the connection drops, Firescope can keep showing the last values. Trust the roaster's display.

## Status on 2026-12-06 (Firescope 1.0.3, firmware 668)

Confirmed on a real roaster:

- connection; power, fan and drum readings
- power, fan and drum control
- PRS from preheating to roasting, and from roasting to cooling
- BT and ET match the roaster's display when cold

Not confirmed:

- temperatures at roasting heat, or a full roast
- PRS from any other stage
- `ET_SOURCE = 'exhaust'`

## Protocol notes

`30 01` returns 64 bytes starting with `A0`:

| Offset | Value |
|---|---|
| 4 (float) | IBTS temperature |
| 16 (float) | bean probe temperature |
| 50 | power, 0-9 |
| 51 | fan |
| 53 | drum |
| 59 | status: 0 off, 2 preheating, 6 roasting, 8 cooling, 10 shutdown (names partly inferred) |

The roaster has new data up to about every 0.5 s. Asked sooner, it can answer with 64 zero bytes.

| Command | Bytes |
|---|---|
| Power up / down one | `34 01 AA AA` / `34 02 AA AA` |
| Fan up / down one | `31 01 AA AA` / `31 02 AA AA` |
| Drum speed n | `32 01 n 00` |
| Main button | `30 01 00 00` |

`bullet_mcp.py` reads power, fan, drum and status from 49, 50, 52 and 57. On firmware 668 those are wrong; use the offsets above.

## macOS

```bash
./install-firescope-shim-mac.sh          # needs Node.js; builds "~/Applications/Firescope R1.app"
./install-firescope-shim-mac.sh --undo   # deletes that copy
```

The original `/Applications/Firescope.app` is never modified. The copy is unpacked, patched and re-signed ad hoc. If macOS blocks it, right-click > Open once. Env: `SRC`, `DST`, `FORCE=1` (skip the 1.0.3 version check).
