<img src="App_Resources/iOS/Assets.xcassets/AppIcon.appiconset/AppIcon.png" width="96" alt="">

# SamOS: a custom OS for Even Realities G2 smart glasses

The best interface and operating system for the Even Realities G2. Open source, with its own apps.

Your glasses get a real home screen, real apps and a real remote. Talk to Claude Code on your own computers, take a call, follow the next turn, check your heart rate, put on a song, give a talk without looking down. All of it answers fast.

![Home, an incoming call, Spotify and a message banner](docs/pictures/home.png)

## Fast, and measured

Every swipe goes from your hand to the phone, becomes a picture, travels over Bluetooth and lights up on the glasses. We timed that whole trip on real G2 glasses with an iPhone 17, against the stock app that SamOS started from:

| | Faceclaw 0.9.1 | SamOS |
| --- | --- | --- |
| Gesture to the first new picture, typical | 259 ms | **105 ms** |
| Gesture to the first new picture, slowest 10% | 437 ms or more | **178 ms or more** |
| Last swipe to the final picture, typical | 438 ms | **206 ms** |
| Last swipe to the final picture, slowest 10% | 1000 ms or more | **459 ms or more** |

That is about 2.5 times faster, and the lowest latency we have measured on a G2.

<details>
<summary>How we measured</summary>

A log in both apps noted when a gesture arrived and when the glasses confirmed the picture. "Typical" is the median. Both ran on the same phone and glasses in ordinary use, on 24 December 2026. The samples are small: 43 gestures with SamOS for the first row, and 30 swipes with Faceclaw for the final picture. The final-picture times come from an earlier SamOS build. SamOS has changed since then, and today's version has not been timed again.

We only compared SamOS with Faceclaw. We have not timed Even's own app or any other. If you do, please open an issue with your numbers.

</details>

Where the time went: one Bluetooth stream per picture, input that no longer waits for the last picture to be confirmed, no repaints when nothing changed, fonts that are sent once, and drawing in native code.

## What it does

### Claude Code and your computers

- **One button starts Claude Code** on any of your computers. Hold to talk, let go, and your words are sent.
- **Your own machines over SSH**, at home or through [Tailscale](https://tailscale.com). No server of ours in between, and nothing to install on them but tmux 3.2 or newer.
- **Answer its questions from the glasses.** Scroll to a choice and tap. A tap only counts once the question has been in front of you for a second, so a stray double tap approves nothing.
- **Claude sessions in the cloud** (new): see them, ask what they are doing and write to them. It goes through the Claude Code that is already signed in on your computer, so there is no extra login.
- **Every session in one list**, grouped by computer. Name computers, give them icons, start shells, end sessions.
- Claude Code asks before it acts, as always. You can turn that off in the settings, behind a page that says what it risks.

![A coding agent asks, and you pick the answer on the glasses](docs/pictures/terminal.png)

### Spotify

- What is playing, with its cover, and controls that react at once.
- Your library, playlists, podcasts, search, the queue, Liked Songs, shuffle, repeat and volume.
- **Play on any device.** SamOS can open Spotify on your computers for you.

![The player, and picking a device](docs/pictures/spotify.png)

### Getting around

- Turn-by-turn directions with Apple Maps, walking, cycling or driving. No account and no key.
- Big signs and distances that you can read at a glance, with the exit marked on a roundabout, and a map when you want one.
- **Dark when there is nothing to do** (new): on a long stretch the display goes off, and comes back in time for the next turn.
- Works with the phone locked in your pocket, once you allow location "Always" (new).
- **Public transport:** which bus, how long until it comes, how many stops, and when to get off.
- Say or type where to go. Home, work and saved places are one tap away.

![A roundabout, an exit, two turns close together, and arriving](docs/pictures/navigate.png)

<details>
<summary>The signs</summary>

![Straight, turns, U-turns, keep left and right, merges and exits, each in three sizes](docs/pictures/navigate-signs.png)

</details>

<details>
<summary>A bus trip, from the first step to the last stop</summary>

![Walking to the stop, waiting, riding and getting off](docs/pictures/transit.png)

</details>

### Transcribe and Translate

- Captions for the people around you, in 63 languages.
- Translate goes both ways, so you can answer in their language.
- **Farsi, Arabic, Urdu and Hebrew are drawn properly**, joined and from right to left, also mixed with English. The one exception is the Teleprompter, which still places words from left to right.
- An iPhone does the languages it knows by itself. For the others, add a key for OpenAI, ElevenLabs or Soniox, or run your own Whisper server.

![Translating into English, and between Farsi and English](docs/pictures/translate.png)

### Teleprompter

- It uses the whole display and follows your voice, even when you skip a line or make one up.
- Or it scrolls at a steady speed that you set.
- **Your agent can write the script.** A small [MCP server](tools/teleprompter-mcp/README.md) lets Claude and other agents put a script on your glasses. Text files in a folder on your computer work too.

![Reading a script, and the list of scripts](docs/pictures/teleprompter.png)

### Health

Heart rate, steps, sleep, vitals and workouts from Apple Health, for today and the last seven days.

![Heart rate, steps and sleep](docs/pictures/health.png)

### Calculator

A real keypad with the answer as you type and a history beside it. You can also just say the sum.

![The keypad and its live answer](docs/pictures/calculator.png)

### Apple Watch

- **The whole watch face is a touch pad** for the glasses. Turn the crown to scroll, press it to select.
- A direct, encrypted Bluetooth link next to Apple's own. Whichever is first wins. In our test the direct one was first for 85% of inputs.
- Open the remote from your watch face or with a shortcut.
- **Hand gestures** (experimental): flick your arm to move, pinch to select, with your wrist down.

![The watch pad with hand control off and on](docs/pictures/watch.png)

<details>
<summary>The hand gestures</summary>

![Roll, sweep, tip, pinch, pinch twice, pinch and lift](docs/pictures/hand-gestures.png)

</details>

### Look up (new)

Lift your head and the display shows what you want to know, without opening anything.

- **A big clock**, the date, the weather, and the battery of your phone, watch, glasses and ring.
- **Two cards that you pick:** music, calendar, notifications, health, your terminal sessions and more.
- **Five shortcuts.** Scroll to one and tap, and that app opens.
- **Easy to change.** Settings > Look up > Edit the screen shows the real screen. Pick a part of it and choose what goes there.
- **Your own angle.** Set how far you have to look up on a dial that follows your head while you do it.

![The look-up screen, and picking a shortcut on it](docs/pictures/look-up.png)

<details>
<summary>Changing the screen and the angle</summary>

![Choosing a card and a shortcut, and the dial for the angle](docs/pictures/look-up-edit.png)

</details>

### A home screen that is yours

- Move, rename and remove apps, put them in folders, and undo it if you change your mind.
- **Immersive mode** uses as much of the display as possible, with larger text.
- **Calls** get their own card with Answer and Decline. New messages can be a banner that leaves your app usable.
- Notifications in one card per chat. Clear them once and they stay cleared.
- **Silent mode:** hold both sides of the glasses and they stay dark until you do it again.
- Every clock follows the time zone your phone is in (new), so it is right when you land.
- The display goes off by itself after ten seconds, and stays on while an app needs it.

### And the rest

Voice assistant with your own Anthropic or OpenAI key, or your own agent. Calendar, weather, timers, files, compass, music, Nightscout, T3 Code, Roam. Bluetooth keyboards. Most apps from Even's store. Five games, because why not.

**No statistics.** SamOS sends us nothing about you. Your keys and your data stay on your phone and go only to the services you set up. See [PRIVACY](PRIVACY).

**What "new" means here.** The parts marked (new) pass their tests on a computer, but nobody has tried them on real glasses yet. If something is off, please open an issue.

*The pictures are drawn by the app's own code with made-up names, not photographed. Some screens may look slightly different on your glasses.*

## Install

You need Even Realities G2 glasses, an iPhone, and a Mac to build with. There is no App Store version. A free Apple account works, but Apple then lets the app run for seven days before you have to install it again.

> [!WARNING]
> SamOS needs custom firmware on the glasses. The phone app installs it, and can put Even's own back. It has worked for us, but **flashing is at your own risk**: it can go wrong, it may cost you your warranty, and nobody here can replace your glasses. Charge them first and don't interrupt it.

### 1. iPhone

Install [Xcode](https://developer.apple.com/xcode/), Node.js 22 or newer, JDK 21, Go 1.26 or newer and CocoaPods. Then:

```bash
npm install -g nativescript
git clone https://github.com/sam-siavoshian/even-realities-g2-os.git
cd even-realities-g2-os
npm ci
cp build_paths.sh.template build_paths.sh
```

Open `build_paths.sh` and set your team ID (in Xcode under Settings > Accounts) and a bundle ID of your own, such as `com.yourname.samos`. Connect the iPhone, turn on its Developer Mode, and run:

```bash
npm run run:ios -- --release --no-hmr
```

### 2. Glasses

Open SamOS on the iPhone and follow its steps. It finds the glasses, downloads Even's firmware from Even, adds the changes and installs it. Close Even's own app first, since only one app can talk to the glasses at a time.

### 3. Apple Watch, if you have one

Set `FACECLAW_EMBED_WATCH=1` in `build_paths.sh`, then follow [apple-watch/README.md](apple-watch/README.md). It needs watchOS 10 or newer.

### 4. The parts you want

<details>
<summary>Claude Code and your computers</summary>

1. On the computer, turn on SSH (on a Mac: System Settings > General > Sharing > Remote Login) and install tmux and Claude Code.
2. To reach it from anywhere, install Tailscale on it and on the iPhone.
3. On the glasses, open **Terminal**, add a connection such as `ssh://you@your-computer`, and check the key it shows.

</details>

<details>
<summary>Spotify</summary>

SamOS comes with no Spotify app ID, so you make your own. Spotify asks for Premium.

1. Open <https://developer.spotify.com/dashboard> and choose **Create app**.
2. Add this Redirect URI exactly: `http://127.0.0.1:43823/spotify-callback`
3. Tick **Web API** and save.
4. On the glasses, open **Spotify**, tap **set up** and paste the **Client ID** on the phone. It never needs the client secret.
5. Choose **Sign in** and finish on the phone.

</details>

<details>
<summary>Scripts from your agent</summary>

See [tools/teleprompter-mcp](tools/teleprompter-mcp/README.md). It needs [Bun](https://bun.sh).

</details>

## What is experimental

- **Hand gestures.** They were tuned on one person's wrist. Walking makes a few stray moves.
- **Pressing the crown** uses a private Apple call. It is fine for your own build, but the App Store would refuse it.
- **Android, Wear OS, Even G1 and RayNeo iO.** The code is here and shared parts are tested, but SamOS itself has only been used with an iPhone, an Apple Watch and a G2.

## Contribute

SamOS gets better every time someone wears it and thinks "why doesn't it...". That someone can be you.

You don't need permission, and you don't need to be an expert. Fix a word, add a language, draw a better icon, build the app you always wanted on your face. Without glasses you can still help: the phone shows everything the glasses would.

Good first ones: time your own setup, try the hand gestures on your wrist, add your language's spelling to the teleprompter, or get SamOS running on Android. [CONTRIBUTING.md](CONTRIBUTING.md) has more ideas and shows you how to start.

If you like SamOS, give it a star. That is how others find it.

## License

[GPL-3.0](LICENSE). Use it, change it, share it. If you give others a changed version, give them its source too. [NOTICE](NOTICE) says what was changed and since when, and [ACKNOWLEDGEMENTS.md](ACKNOWLEDGEMENTS.md) names the work of others in it.

SamOS is not made or endorsed by Even Realities.

<sub>SamOS is a fork of [Faceclaw](https://github.com/jimrandomh/faceclaw).</sub>
