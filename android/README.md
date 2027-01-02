# The Burrow Android App (Pangolin + mTLS)

A small Android app that opens The Burrow from outside the home through a
[Pangolin](https://pangolin.net) tunnel. The Pangolin resource requires a client
certificate (mTLS), and the certificate and key are installed on the phone.

The app is a WebView shell. It has no bundled keys and no analytics. It asks
Android's KeyChain for the installed client certificate only when the Pangolin
tunnel asks for it during the TLS handshake. The Burrow's own sign-in still
applies inside the WebView.

---

## 1. Set up The Burrow behind Pangolin

Run The Burrow on your home network as usual. In Pangolin, create a **public
HTTPS resource** that points to Burrow's address on the LAN (for example
`http://burrow:7780` through a Newt site). Use a hostname such as
`burrow.example.com`.

Then set these Burrow environment variables so the portal works behind the
tunnel:

| Variable | Value | Why |
|---|---|---|
| `BURROW_TRUST_PROXY` | `1` | Trust Pangolin's forwarded client address and `x-forwarded-proto: https`. This makes the session cookie `Secure` (`__Host-burrow_sid`) and keeps login rate limits keyed to the real client. |
| `BURROW_ALLOWED_HOSTS` | `burrow.example.com` | Refuse requests for any other `Host` header with HTTP 421. Use the public host name only (add `:port` only if the URL uses a non-default port). |

Example for `docker-compose.yml` or the Portainer stack environment panel:

```yaml
BURROW_TRUST_PROXY: "1"
BURROW_ALLOWED_HOSTS: "burrow.example.com"
```

> **Note:** `BURROW_TRUST_PROXY=1` also lifts the default proxy-header block on
> `/api/panel*`. This means the login-free kitchen wall (`/panel`) is reachable
> through Pangolin to clients that hold a valid client certificate. The app
> opens the portal (`/`) at the address you enter, which still requires a
> Burrow sign-in. If you do not want the wall reachable from outside the home,
> keep `/panel` off the phone and do not share the client certificate.

## 2. Create a CA and one client certificate per device

Pangolin does not issue client certificates. Create a small CA, keep the CA
private key offline, and upload only the CA certificate to Pangolin.

```bash
mkdir burrow-pki && cd burrow-pki

# 1. The CA. Upload ca.crt to Pangolin. Keep ca.key off the server and out of git.
openssl req -x509 -newkey rsa:4096 -days 3650 -nodes \
  -keyout ca.key -out ca.crt \
  -subj "/CN=Burrow-Home-CA"

# 2. One key and certificate per phone. CN = device name (it is forwarded to Burrow).
openssl req -newkey rsa:2048 -nodes \
  -keyout phone.key -out phone.csr \
  -subj "/CN=burrow-android-phone"

openssl x509 -req -in phone.csr -CA ca.crt -CAkey ca.key -CAcreateserial \
  -out phone.crt -days 365

# 3. Bundle the certificate and key into one PKCS#12 file for Android.
openssl pkcs12 -export \
  -in phone.crt -inkey phone.key \
  -out burrow-phone.p12 -name "burrow-phone"
```

Pick an export password and remember it; Android asks for it when you install
the file. Repeat step 2 and 3 for each additional phone, with a different file
name and CN.

If Android rejects the `.p12` file, export it again with OpenSSL's legacy
encryption:

```bash
openssl pkcs12 -export -legacy \
  -in phone.crt -inkey phone.key \
  -out burrow-phone.p12 -name "burrow-phone"
```

Keep one certificate per phone. Pangolin checks client certificates against the
uploaded CA certificates and does not use a revocation list here. If a phone is
lost or stolen, create a new CA and new certificates, upload the new `ca.crt`
(and remove the old one), and install the new `.p12` files on your remaining
phones.

## 3. Require mTLS in Pangolin

On the `burrow.example.com` resource:

1. Make sure **SSL** is enabled (HTTPS public resource).
2. Open **Authentication** and enable **Client Certificate (mTLS)** under
   **Other Methods**.
3. Upload `ca.crt` (the public CA certificate only). You can upload up to 20
   trusted CAs.

Pangolin checks the certificate during the TLS handshake, before any other
login method. A client without a valid certificate fails the handshake and
never reaches The Burrow.

## 4. Install the certificate on the Android phone

1. Copy `burrow-phone.p12` to the phone (for example with `adb push`, a USB
   cable, or your own file transfer).
2. Open **Settings → Security** (some phones: **Security & privacy → More
   security settings**) **→ Encryption & credentials → Install a certificate →
   VPN & app user certificate**.
3. Pick `burrow-phone.p12`, enter the export password, and give it a name.
4. Android asks for your screen lock. Client certificates need a secure lock
   screen.

Android stores the certificate and key in its KeyChain. The app cannot read the
key directly. It can only ask Android to use it after you allow it.

## 5. Build and install the app

You need **JDK 17** and the **Android SDK** with Platform 35 and Build-Tools
35.0.0. Point `ANDROID_HOME` at your SDK, or create `android/local.properties`
with `sdk.dir=/path/to/android-sdk`.

```bash
cd android
./gradlew assembleDebug
```

The debug APK is written to:

```
android/app/build/outputs/apk/debug/burrow-test.apk
```

Install it on the phone:

```bash
adb install -r app/build/outputs/apk/debug/burrow-test.apk
```

Or open the `android/` folder in Android Studio and run the `app` configuration.

For a release APK, add your own signing config and run `./gradlew assembleRelease`.
The app has no third-party dependencies and needs no Google services.

## 6. First run

1. Open **The Burrow** on the phone.
2. Enter the Pangolin address, for example `https://burrow.example.com`, and
   tap **Open The Burrow**. The address must be HTTPS.
3. If the certificate is not selected yet, tap **Choose certificate** and pick
   the certificate you installed. You can also do this from the address screen
   before opening the site.
4. If the connection fails, the error panel has **Choose certificate**. Pick
   the certificate and the app tries the page again.
5. Sign in with your Burrow account.

The app remembers the address and the chosen certificate. On the next launch it
opens the site directly. If the certificate was removed from Android, the app
asks you to choose one again.

The menu (⋮) has **Reload**, **Choose certificate**, **Change address**, and
**Open in browser**.

### What the app does not do

- It does not store, copy, or import the certificate or private key.
- It does not allow plain HTTP or mixed content.
- It does not ignore TLS errors. A bad server certificate stops the page.
- It loads only the configured Burrow host inside the WebView. Other HTTPS
  links open in the phone's browser.
- It does not enable Android backup.

## Troubleshooting

| Symptom | Check |
|---|---|
| "Cannot open The Burrow" with the certificate message | Is the `.p12` installed under **VPN & app user certificate**? Tap **Choose certificate** and pick it. Is its CA the same `ca.crt` uploaded to Pangolin? |
| The page asks for a certificate again and again | Choose the certificate in the app menu, then tap **Reload**. Make sure the certificate has not expired. |
| HTTP 421 "that host is not allowed" | `BURROW_ALLOWED_HOSTS` must exactly match the public host name in the URL. |
| Sign-in seems to succeed but you are signed out again | Set `BURROW_TRUST_PROXY=1` so the `Secure` session cookie is used, and make sure Pangolin forwards `X-Forwarded-Proto: https`. |
| `/panel` does not load in a phone browser | That is the default LAN-only wall guard. See the note in step 1. |
| Android rejects the `.p12` file | Re-export it with `openssl pkcs12 -export -legacy ...` (step 2). |

Never commit `ca.key`, `*.key`, or `*.p12` files. The `android/.gitignore` ignores
common key and keystore names as a safety net.
