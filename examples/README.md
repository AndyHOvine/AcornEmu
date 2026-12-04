# Example configs

Ready-made `config.js` files. Pick the one closest to yours, copy it into
place, change the file name and title, and build.

| File | For |
| --- | --- |
| `game.js` | a BBC Micro disc (`.ssd` or `.dsd`); Hewco BASIC's release step uses it |
| `electron.js` | an Electron tape (`.uef`) with the First Byte joystick |
| `program.js` | a machine code program file (`.bin`) with its load and run addresses |
| `itch-minimal.js` | a locked-down page for players, with the minimal toolbar |
| `no-crt.js` | sharp pixels, no CRT effects |
| `all-options.js` | every option with its default value, to start from scratch |

## Using one

1. **Put your disc or tape in `web/games/`**, for example `web/games/mygame.ssd`.

2. **Copy the example over `web/config.js`.** This replaces the config that is
   there, so copy `web/config.js` somewhere first if you have changed it.

   Windows:
   ```
   copy examples\game.js web\config.js
   ```
   Linux / macOS:
   ```
   cp examples/game.js web/config.js
   ```

3. **Edit `web/config.js`**: change the file name after `games/` to your
   disc's file name, and the title to your game's name. For example:
   ```js
   ui: { title: 'My Game' },
   media: { disc: 'games/mygame.ssd' },
   ```
   Paths are relative to `index.html`, so they always start with `games/`.

4. **Try it** in the browser:

   | Windows | Linux / macOS |
   | --- | --- |
   | `run.bat` | `./run.sh` |

5. **Build the package** for itch.io:

   | Windows | Linux / macOS |
   | --- | --- |
   | `build.bat --name mygame --release` | `./build.sh --name mygame --release` |

   You get `dist/mygame/` and `dist/mygame-itch.zip`. If the build warns that
   `web/config.js` does not load a file in `web/games/`, the name in `media`
   doesn't match the file: check step 3.

## Giving the disc or tape to the build instead

The build can also take the disc or tape itself, on top of a config copied into
place. Hewco BASIC's release step does this with `game.js`:

```
copy examples\game.js web\config.js
node tools\build.mjs C:\games\mygame.ssd --name mygame title="My Game" model=electron --release
```

The disc is copied into the package as `games/mygame.ssd` and replaces the
config's `media`; the settings on the command line replace the config's own.

Every option is described in the main [README](../README.md), under
*Reference: All config options*.
