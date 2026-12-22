# Live translation in Google Meet: setup and use

## Before the call

1. Install [VB-CABLE](https://vb-audio.com/Cable/) and restart Windows. Windows must still play sound through
   your headphones, not through CABLE.
2. Use the **laptop's built-in microphone** in the translator and headphones for listening. A Bluetooth
   headset's microphone can make its audio sound worse.
3. In Google AI Studio, open **API keys**. Check that the key's **Plan** says **Free** and billing is off. Save
   the key as one line in `%USERPROFILE%\.claude\secrets\gemini-api-key.txt` (or set `GEMINI_KEY_FILE`).
4. Double-click `start.cmd`. At the first launch, or after changing keys, type **yes** only after checking the
   plan. Chrome opens the translator at `http://127.0.0.1:5173`. Leave the launcher window open during the call.
5. Click **Show audio devices** and allow microphone access in Chrome. Use these settings:

   | Where | Input | Output |
   | --- | --- | --- |
   | Translator **Meeting** | Shared tab or screen | Your headphones |
   | Translator **You** | Laptop microphone | Automatic CABLE Input, or select **CABLE Input (VB-Audio Virtual Cable)** |
   | Google Meet **Settings → Audio** | **CABLE Output (VB-Audio Virtual Cable)** as the microphone | Your headphones as the speaker |

6. In the translator, leave **Play translation** on for both channels and **I wear headphones** checked. Set
   the **You** target to the other person's language and the **Meeting** target to yours.

For a practice run without a key, use `start.cmd --demo` from Command Prompt (needs
`npm.cmd install --ignore-scripts --no-package-lock` once).

## During the call

1. Before starting translation, ask the other person in the Meet chat, for example in German:

   > Ich nutze eine Live-Übersetzung. Dafür wird unser Gesprächston an Google übertragen. Ist das für Sie in Ordnung?

   (English: "I am using live translation. Our call audio is sent to Google for this. Is that OK for you?")
2. Click **Start**, choose the Google Meet **Chrome tab** in the picker, and turn on **Also share tab audio**.
   Both cards should say **Listening**.
3. Say one short sentence and ask the other person to confirm they heard it translated. Ask them to reply and
   check that you hear the translation in your headphones.
4. For a short untranslated message, click **My real voice**: your microphone goes straight to the cable. Click
   **Back to translation** to resume.
5. Click **Stop** before closing the translator or the launcher window.

## Three common problems

1. **The other person hears nothing, or CABLE Input is missing.** Check that VB-CABLE is installed and that Meet
   is unmuted with **CABLE Output** as its microphone. Click **Show audio devices** again and select
   **CABLE Input** in the translator. The translated voice stays silent until that output is available.
2. **The translation disappears from your headphones.** Reconnect the headphones and pick them under
   **Meeting → Output** if Chrome lists them as a new device.
3. **The Meeting meter stays flat or you hear two voices.** Stop, share the Meet tab again and tick
   **Also share tab audio**. If the original voice overlaps the translation, enable
   **Mute original audio from the shared tab**, then stop and share the tab again. If translation fails during
   a call, fall back to typed messages in the Meet chat.
