# @threert/editor

Play a Three.js game, pause it, point at something and say what should be different. A coding agent changes the game's own code, and you play on from the same moment.

The game needs no preparation. The editor opens the project as it is, with the project's own `npm run dev`. If there is a lock file of pnpm, yarn or bun beside its `package.json`, it takes that, and `start` or `serve` if there is no `dev`.

## Start

You need Node.js 24.12 or later, Chrome or Edge, and one of the commands [`claude`](https://code.claude.com/docs) or [`codex`](https://developers.openai.com/codex/cli), signed in. Install this workspace with `npm ci`, and the game's own dependencies as its README says. Then, from the root of this workspace:

```sh
node packages/editor/src/cli.ts ../EdinburghRT
```

Give it the folder in which you would run `npm run dev`, or the page of a game that is plain files. Add `--agent codex` to work with Codex this time. `--help` lists the other options.

| | |
| --- | --- |
| Pause and play on | The <kbd>`</kbd> key, or the button at the top |
| Look around while paused | Drag to turn around what is under the pointer. W A S D to fly, E and Q for up and down, Shift to fly faster. Drag with Shift or the right button to move, use the wheel to come closer. **Game view** goes back. |
| Point | Click things, places or the texts on the screen. Each click is a numbered mark that you can talk about: "make 1 as tall as 2". |
| Say it | Type and press Enter. You can change what is there, how it moves and sounds, particles, physics, light, rules, controls and texts, or just ask a question. Escape gives the keys back to the flying camera. |
| Answer | The agent may ask where something should go. Fly or play there, click and send. |
| Not right yet | **Go on with this** under the last wish. It stays one change. If you stop that, you are back at what was finished before. If the agent breaks off by itself, for example at a usage limit, what it has done so far stays, and you can go on with it or undo it. |
| Take it back | **Undo** under a wish. **Bring back** does it again. After a round that went wrong, **Undo this round** goes back to what was finished before it. If later changes are in the same files, they go first. |
| Start over | **Restart** loads the game from its beginning. |

When a wish is done, the files of your project are changed, and nothing else. Look at them with `git status` and `git diff`, and commit them as always.

## Programs for models

The agent changes code by itself. For shapes that are hard to make in code you can let it run programs that you have installed. Set them up once, for every game, in `~/.config/threert-editor.json`.

```json
{
  "agent": "claude",
  "programs": [
    {
      "run": "/Applications/Blender.app/Contents/MacOS/Blender",
      "use": "makes and changes GLB models with a Python script, in the background",
      "guide": "/Users/me/notes/blender-from-the-shell.md"
    }
  ]
}
```

`use` tells the agent what the program is good for. `guide` is a file that says how to call it. `run` can't have spaces: make a link to such a program. `agent`, `model` and `effort` choose who does the work. Without them it is `claude`, with the model and effort that you have chosen for it yourself, or else its own default. The panel names the model that you have chosen. Nothing else in your settings for `claude` or `codex` counts here.

Once there is a program, the agent also gets the shape of what you click as a GLB file if the game builds it in code. It does without if the game has freed the shape's memory or the shape is very large. If a loader of Three.js has made the whole model from a file, the agent hears which one.

It need not be a modelling program. With `{ "run": "node", "use": "runs this game's tests and small scripts that try its rules" }` the agent can check rules and physics by calculation before it answers. That is of great use for games whose logic can run without a browser. It also means that the agent may run any script on your computer.

## What it can and can't do

- **WebGPU and WebGL.** It works with `WebGPURenderer` from r176 on, when it began to tell browser tools about itself, and with `WebGLRenderer`. The game may load Three.js from a package, a bundle or a CDN.
- **Back to the moment.** After a change the game starts again and is played to the same moment from what was recorded: input, time, when each file came that Three.js loads, the numbers of `Math.random` and storage. If the change makes the game go another way, you get the moment that it leads to. The editor says so when the camera stands clearly somewhere else, or when a button that you pressed is gone or hidden. A game that does not get there at all stands where it stopped, and what it saves from then on is not kept. A physics engine that arrives while the game already moves arrives at another moment each time. Gamepads, workers, servers, IndexedDB and cookies are not recorded: whatever the game sends or writes there while it plays by itself is sent or written once more. The recording ends after 500,000 frames, timers and events: that is some 45 minutes with the mouse in motion on a screen of 60 Hz, and half of that at 120 Hz.
- **The pause** does not stop workers and servers. With `WebGLRenderer`, effects that the game puts together from several passes can look different in it: those that need the camera's place follow the game's camera, and a simulation on the graphics card may run on. With both renderers, a shader follows the game's camera as well if the game itself copies the camera's place into it.
- **What the game has not drawn** is not there when you fly to it. Three.js leaves out what a camera does not see, and that works for your view, too. A game that does it with code of its own shows holes, and one that loads its world piece by piece shows only what is there already.
- **What the agent sees.** It gets pictures of the game before and after its change, with pieces around your marks from close by, and the words on the page. It can also look from up to four places that it names, such as from the other side of what it has built. It reads the code. When play matters, it can have the game played on from your moment, in real time, with keys that it names and clicks in the middle of the window, for up to eight seconds, and sees where that leads. Then your game is loaded once more. What the page has saved in its storage, in records of IndexedDB and in `document.cookie` meanwhile is not kept. What it has sent to a server, or done in a frame of its own, is done. It can't turn the view with the mouse. Whether a jump feels right is yours to say.
- **Servers.** The editor holds back what Vite would put into the running game while the agent works. Other dev servers may load the game again in the middle of a change. If the page is out of sight, the changed game waits until you look. Games that need `SharedArrayBuffer` and pages over https don't work.

## Trust

Open only projects that you would run with `npm run dev`, because that is what happens. The project's TypeScript is run as well, if it has one in `node_modules`.

Your agent gets what you say, pictures of the game and the project's files, and sends them to its provider as it always does. Claude can read files, change those of the project, and run the programs in your setup. It does not write to `package.json`, `*.config.*`, `node_modules` and hidden files, unless one of those programs does. Codex works in its own sandbox: it can run commands there, and write only to the project and a temporary folder. While the agent works, whatever changes in the project counts as its work. A file that the project writes by itself can therefore stand in the way of **Undo**. If git ignores it, it stays as it is, and the editor names it. Hidden files, logs and the results of builds are not watched at all.

The address that the editor opens has a key in it. Whoever has it can speak to your agent. Only one window at a time shows the editor. Each game gets an address of its own that stays the same, so what it saves in the browser is there the next time. If another program is using that address, the terminal says so. It is not what the game has saved at the address of your own dev server.

The editor keeps its wishes and a copy of the project's files in `~/.cache/threert-editor`, or where `XDG_CACHE_HOME` says. On a disk where copies share their room, such as every Mac's, it takes hardly any. On others it is as large as the project without its packages. It leaves out files of more than 64 MB there, and a change to one of those can't be undone. Pictures and models for the agent go to `threert-editor` in the system's temporary folder. Delete both to forget them.

## How it is built

```
src/page   runs in the game's page: time, input, camera, picking, the recording
src/host   runs in Node: the game's server, the agent, checkpoints of the project, checks
src/ui     the editor's page around the game
```

[INTENTION.md](INTENTION.md) says what has to stay true. `npm test -w @threert/editor` runs without a browser. `npm run test:browser -w @threert/editor` plays, pauses, changes and undoes a small game with both renderers in Chrome, or in the browser that `WEBGPU_BROWSER_PATH` names.
