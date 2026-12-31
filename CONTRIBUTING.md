# Contributing to SamOS

Welcome. If you have an idea for SamOS, you are the right person to build it.

Small changes are as welcome as big ones, and a half-finished pull request with a question in it is fine too. Someone will help you finish it.

## Start here

```bash
git clone https://github.com/sam-siavoshian/even-realities-g2-os.git
cd even-realities-g2-os
npm ci
npm test
```

That needs only Node.js. You can change most of SamOS and test it without glasses, an iPhone or a Mac. To put it on a phone, see [Install](README.md#install).

No glasses? The iPhone app draws the same picture on its own screen, and you can touch it there.

For Android you need a JDK (21) and the Android SDK (36). `./build.sh` builds it, `./build_and_run.sh` also installs it.

## Good first issues

**No glasses needed**
- Teach the teleprompter your language's spelling variants (`app/apps/teleprompter/script-language.ts`).
- Try SamOS in your language and fix the sentences that read badly.
- Draw an icon for an app that deserves a better one (`app/graphics/icons.ts`).
- Find an error that only says something failed, and make it say what to do.
- Get the Android version building and say what broke.

**With glasses**
- Time your own setup and post the numbers: phone, iOS version, which gesture, how long.
- Use the hand gestures for a day and tell us which ones were missed.
- Try directions, transit or Translate where you live, and report what looked wrong.

**Bigger**
- A new Glanceboard card (`app/apps/glanceboard/widgets/`).
- A new app. Copy a small one, such as `app/apps/compass`, and add it to `app/apps/all-apps.ts`.
- Make something faster. Measure it before and after.

## Where things are

| Folder | What |
| --- | --- |
| `app/apps/` | the apps, one folder each |
| `app/ui/` | the home screen, menus, windows and settings |
| `app/graphics/` | drawing, fonts, icons |
| `app/native/` | what talks to the phone |
| `native/kotlin/` | Bluetooth and the picture protocol, shared by iPhone and Android |
| `App_Resources/iOS/src/` | the iPhone's own code |
| `apple-watch/` | the Apple Watch app |
| `tools/teleprompter-mcp/` | the MCP server for scripts |
| `tests/` | the tests |

Inside, much is still called `faceclaw`. That is on purpose: it keeps it easy to take fixes from the project SamOS is based on.

## Before you open a pull request

- `npm test` passes, and so does `./lint.sh` for the files you changed.
- Something new has a test.
- You say what you tried on real glasses and what you didn't. "Not tried on glasses" is a fine answer.
- A picture helps if it changes a screen. Use made-up names in it.
- No keys, tokens, addresses or names of real people in the code, the tests or the pictures.
- If it talks to a new service, add that service to [PRIVACY](PRIVACY).
- Only add code, fonts and icons that may be shared under the GPL, and name them in [ACKNOWLEDGEMENTS.md](ACKNOWLEDGEMENTS.md).

One thing per pull request makes it quick to review.

## Firmware

SamOS runs on the phone and can't harm the glasses, with one exception: the part that installs firmware (`app/g2/firmware/`). Changes there need extra care and a test on real hardware. The firmware changes themselves live in [g2flash](https://github.com/jimrandomh/g2flash).

## Security

Found a way to get at someone's keys, computers or data? Please don't open a public issue. Use **Report a vulnerability** in the repository's Security tab.

## License

What you contribute is shared under [GPL-3.0](LICENSE), like the rest of SamOS. You keep your copyright.
