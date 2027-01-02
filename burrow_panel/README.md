# Burrow Panel (Android kiosk app)

A small Android WebView app that shows The Burrow's kitchen wall (`/panel`)
full screen. It is made for a tablet or touchscreen on the home network, so it
uses plain HTTP or HTTPS with no client certificate.

- Runs in landscape and reverse landscape only (it follows the sensor).
- Hides the status bar and navigation bar, and keeps the screen on.
- Has a size picker for the wall stage:
  - **Auto** lets `/panel` pick the stage from the size and shape of the screen.
  - **Small (1024×600)** forces the 1024×600 small wall stage (`?size=small`).
  - **Wide (16:9)** forces the 1920×1080 TV stage (`?size=tv`).
  - **Tall (4:3)** forces the 1920×1440 iPad stage (`?size=ipad`).
- Only loads the server you set in the app. Other links open in the device
  browser.

There are no third-party libraries and no AndroidX. The package is
`net.theburrow.panel`.

## Before you start

1. Run The Burrow on the same network as the tablet. Its address is usually
   `http://<server-ip>:7780`, and the panel is at `http://<server-ip>:7780/panel`.
2. **For touches that write** (timers, task rings, the grocery list, event adds),
   add the tablet's IP address or subnet to `BURROW_WALL_NETS` in your Burrow
   `.env`. This is the LAN wall guard. When unset it allows only `127.0.0.1` and
   `::1`. Example:

   ```
   BURROW_WALL_NETS=192.168.1.0/24
   ```

3. Open the panel from another device on the LAN first to confirm it loads at
   `http://<server-ip>:7780/panel`.

> The panel APIs return HTTP 404 if a request carries reverse-proxy headers
> unless `BURROW_TRUST_PROXY=1`. Open the Burrow server directly on the LAN, not
> through a reverse proxy. Do not expose this app or the panel to the internet.

## Build the app

You need JDK 17 and Android SDK platform 35 with build-tools 35.0.0.

```bash
cd burrow_panel
./gradlew assembleDebug
```

The debug APK is written to:

```
burrow_panel/app/build/outputs/apk/debug/burrow-panel.apk
```

Install it on the tablet:

```bash
adb install -r app/build/outputs/apk/debug/burrow-panel.apk
```

## First run

1. Open **Burrow Panel**.
2. Enter the Burrow address, for example `http://192.168.1.10:7780`. A bare
   address gets `http://` added. If you give no path, the app adds `/panel`.
3. Pick a size:
   - **Auto (fit this screen)** for most tablets. A 1024×600 screen gets the
     small stage; a screen wider than 16:10 gets the wide stage; a squarer 4:3
     screen gets the tall stage.
   - **Small (1024×600)** for a 7-inch panel or another 1024×600 touchscreen.
   - **Wide (16:9)** to force the TV stage.
   - **Tall (4:3)** to force the iPad stage, for example on a 16:9 tablet that
     stands in portrait-like proportions or to get bigger cards.
4. Tap **Open panel**. The app hides the system bars and shows the wall.

## Using the panel

- Turning the tablet rotates between landscape and reverse landscape.
- To show the system bars for a moment, swipe in from an edge. They hide again
  by themselves.
- Press **Back** on the panel to return to the address and size screen. Change
  the size or address and tap **Open panel** again. Press **Back** again on that
  screen to exit the app.
- If the panel cannot load, an error card shows **Try again** and **Change
  address**.

## Troubleshooting

| Problem | What to do |
|---|---|
| The panel does not load | Check the address and port (`7780` by default). Make sure the tablet and the server are on the same network, and that the server is running. |
| Error card says HTTP 404 | Check the address. If the server sits behind a reverse proxy, open it directly on the LAN instead. |
| The panel shows but taps do nothing or writes fail | Add the tablet's IP or subnet to `BURROW_WALL_NETS` in the Burrow `.env` and restart the Burrow server. |
| The layout looks cramped or has empty bands | Change **Panel size**. Use **Small** on a 1024×600 screen, **Wide** on a TV-shaped screen, **Tall** on a 4:3 screen, or **Auto**. |
| The screen turns off | The app keeps the screen on while it is in front. Check the device's battery saver or display timeout settings. |
| The address screen is hard to use with the keyboard | Turn the tablet to landscape and scroll the screen if needed. The system bars are shown on this screen so the keyboard fits. |
