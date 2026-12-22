<div align="center">

# 🌍 meet-live-translator

### Hear a Google Meet call in your language and speak in theirs, live, on your own PC

[![tests](https://github.com/marketing-MEER/meet-live-translator/actions/workflows/ci.yml/badge.svg)](https://github.com/marketing-MEER/meet-live-translator/actions/workflows/ci.yml)
![Node.js](https://img.shields.io/badge/node-20.12%2B-blue?logo=nodedotjs&logoColor=white)
![License: MIT](https://img.shields.io/badge/license-MIT-green)
![API key](https://img.shields.io/badge/API%20key-bring%20your%20own-brightgreen)
![Windows](https://img.shields.io/badge/launcher-Windows-0078D6?logo=windows&logoColor=white)
[![LinkedIn](https://img.shields.io/badge/LinkedIn-Meer%20Hamza-0A66C2?logo=linkedin&logoColor=white)](https://www.linkedin.com/in/meerhamza-seo)

[🚀 Quick start](#quick-start) · [⚙️ How it works](#how-it-works) · [🎧 Audio setup](#audio-setup) · [❓ FAQ](#faq) · [👤 Author](#author)

</div>

---

## 💡 What it does

Google Meet's own live translation needs a paid Google plan. This tool gives you two-way voice translation in
any Meet call from a free Google AI Studio key. You speak English, the other person hears German. They speak
German, you hear English. Any language pair the model supports works the same way.

- ✅ **Two channels:** the meeting is translated into your language, your microphone into theirs
- ✅ **Your translated voice goes into Meet** as a microphone through the free VB-CABLE driver
- ✅ **"My real voice" button** to say something untranslated, then switch back
- ✅ **Live captions and transcript** with the original text, Markdown export and floating captions
- ✅ **One double-click to start** on Windows: `start.cmd` opens Chrome with the translator
- ✅ Free, MIT licensed. Your key stays on your PC and is never written into the project folder.

Built on **audio-live-translation** by [sacconazzo](https://github.com/sacconazzo) (MIT), with a Windows launcher,
Meet audio routing and a free-tier safety check added. The original repository is no longer public; this repo
keeps its full history and license.

## 📊 Why this matters

Calls across languages usually end in typed chat messages or a paid interpreter. Google's
[`gemini-4-live-translate`](https://blog.google/innovation-and-ai/models-and-research/gemini-models/gemini-4-live-gemini-4-live-translate/)
model translates speech to speech in real time. This project puts it inside a normal Meet call, with no
Meet add-on and no paid Google Workspace plan.

<a id="quick-start"></a>

## 🚀 Quick start

You need Windows, desktop Chrome, [Node.js 20.12+](https://nodejs.org), the free
[VB-CABLE](https://vb-audio.com/Cable/) driver and a key from
[Google AI Studio](https://aistudio.google.com/apikey).

```bash
git clone https://github.com/marketing-MEER/meet-live-translator.git
cd meet-live-translator
```

1. Save your key as one line in `%USERPROFILE%\.claude\secrets\gemini-api-key.txt`, or put it anywhere outside
   the project and set `GEMINI_KEY_FILE` to that file's path.
2. Double-click **`start.cmd`**. The first time, it asks you to confirm that the key's plan says **Free** in
   Google AI Studio (billing off). Type `yes`.
3. Chrome opens the translator at `http://127.0.0.1:5173`. Set up the audio once as shown in
   [Audio setup](#audio-setup), then click **Start** and share the Meet tab with **Also share tab audio** on.

> [!TIP]
> Try it without a key first: `start.cmd --demo` plays scripted sample speech and sends nothing to Google.
> Demo mode needs the dev packages once: `npm.cmd install --ignore-scripts --no-package-lock`.

<a id="how-it-works"></a>

## ⚙️ How it works

1. `start.cmd` runs `launcher.mjs`. It reads your key from the key file, checks you confirmed the Free plan
   (it remembers only a salted fingerprint of the key, never the key), and starts the local server on
   `127.0.0.1` only.
2. The server gives the browser short-lived single-use tokens. The key itself never reaches the browser.
3. **Meeting channel:** the shared Meet tab's audio streams to Gemini Live and comes back as speech in your
   language in your headphones.
4. **You channel:** your laptop microphone streams to Gemini Live and the translated speech plays into
   **CABLE Input**. Meet uses **CABLE Output** as its microphone, so the other person hears the translation.
5. If the cable is missing, the translated voice stays silent instead of playing on the wrong speaker.
6. Gemini connections last about 10 minutes, so the app opens a new one before that and switches at a pause.

<a id="audio-setup"></a>

## 🎧 Audio setup

| Where | Input | Output |
|---|---|---|
| Translator **Meeting** | Shared tab or screen | Your headphones |
| Translator **You** | Laptop microphone | **CABLE Input (VB-Audio Virtual Cable)** |
| Google Meet **Settings → Audio** | **CABLE Output** as the microphone | Your headphones as the speaker |

Leave **Play translation** on for both channels and **I wear headphones** checked. Full guide, a consent
sentence for the other person and the 3 most common problems: [docs/google-meet-setup.md](docs/google-meet-setup.md).

## 🧰 More free tools

More small, free tools by the same author: **[SEO Toolbox](https://github.com/marketing-MEER/seo-toolbox)**.

<a id="faq"></a>

## ❓ FAQ

<details><summary><b>Is it really free?</b></summary>

The tool is free. Google's price page lists the live translate model as free of charge on the free tier of the
Gemini API, with usage limits. Check that your key's plan says **Free** in Google AI Studio if you want to be
sure nothing is billed. With billing on, Google charges per minute of audio.
</details>

<details><summary><b>Is my data sent anywhere?</b></summary>

Call audio goes from your browser straight to Google for translation. Nothing is recorded; the transcript is
kept only in your browser. On the free tier Google may use the content to improve its products, so tell the
other person and ask before you start (a ready sentence is in the setup guide). The text Copilot from the
original project is switched off in this launcher.
</details>

<details><summary><b>Can I offer this to other people or run it on a server?</b></summary>

No, it is built for your own use on your own PC. The server only listens on `127.0.0.1`, and the Docker / Cloud
Run setup of the original project was removed. Google's terms also ask for the paid tier when an app is offered
to other users in the EEA.
</details>

<details><summary><b>Does it work on Mac?</b></summary>

The one-click launcher is Windows only. On a Mac, run the app directly (`corepack enable`, `yarn install`,
`cp .env.example .env` with your key, `yarn start`, then open `http://localhost:5173` in Chrome) and use
BlackHole as the virtual cable.
</details>

## 🧪 Tests

```bash
corepack enable
yarn install
yarn test        # unit and integration tests against a mock of the Gemini Live API
yarn test:e2e    # Chrome end-to-end test in demo mode
```

## 📄 License

[MIT](LICENSE). Free for personal and commercial use. Original project © sacconazzo, changes © Meer Hamza.
Not affiliated with Google.

<a id="author"></a>

## 👤 Author

**Meer Hamza** · SEO Team Lead · Berlin 🇩🇪
10+ years in SEO, AEO and GEO. I build small tools that take the busywork out of marketing.

[![LinkedIn](https://img.shields.io/badge/LinkedIn-Connect-0A66C2?logo=linkedin&logoColor=white)](https://www.linkedin.com/in/meerhamza-seo)
[![Email](https://img.shields.io/badge/Email-meerhamza5%40gmail.com-D14836?logo=gmail&logoColor=white)](mailto:meerhamza5@gmail.com)

<div align="center">

**If this saved you time, a ⭐ helps others find it.**

</div>
