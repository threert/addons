# What the editor is for

People make Three.js games by talking to a coding agent. What they want to change next they see while they play: this wall is too dark, those birds should fly up, I want to jump. The editor lets them say it right there. They pause, point, talk, and play on in the changed game.

It is a layer over the game, not a part of it. It works with TypeScript, JavaScript and Three.js as the agent wrote them. A game needs no plugin, no import, no configuration and no change to be opened.

## What has to hold

Change a test below only together with its rule.

| Rule | Tested in |
| --- | --- |
| **The game does not know.** It is served by its own command, in a page of its own. The layer takes hold of time, input, sound, storage and the camera from outside, and puts nothing into the project. | `host`, `browser` |
| **A pause is a real one.** Clocks, frames, timers and input stand still, and go on without a leap. | `time`, `browser` |
| **Looking around leaves no trace.** The creator can fly anywhere in the paused game. The game finds its own camera where it left it. | `browser` |
| **One wish is one edit.** It may take many rounds: the agent asks, the creator flies somewhere and points, the agent goes on, the creator wants it a little different. It is one step to undo. A round that comes to nothing costs nothing that was finished before, and a question outlives the end of the editor. | `desk`, `browser` |
| **The game's own files are the result.** There is no list of patches and no export step. After a wish the project is as if the agent had always written it so. | `desk`, `host` |
| **The creator's work is theirs.** Undo gives back exactly what a wish changed. It never writes over what somebody has changed since. | `host`, `desk` |
| **Back to the same moment.** The changed game is loaded again and plays by itself to where the creator paused. If the camera comes out clearly somewhere else, or a button that was pressed is gone, the editor says so. | `time`, `browser` |
| **A broken game goes back to the agent.** New errors, type errors, a look at the picture, also from places that it names, and what it wants to try in play belong to the same wish. | `desk` |
| **Trying it leaves the creator where they were.** What the editor plays for the agent never becomes part of the creator's recording, or of the records that the game keeps in the browser. | `time`, `browser` |
| **The game does not choose who works on it.** The agent and the programs that it may run come from the creator's own setup. | `host` |

## What it stays out of

- It has no knowledge of any one game, engine feature or art style. What a thing is and how it should change is for the agent to find out from the picture and the code.
- It has no inspector, no property panels and no scene file. A value that a panel could set is a sentence.
- It does not replace modelling programs. An agent can run those that the creator has set up.
- It adds nothing to what a game draws. It lets Three.js draw the game's last picture again, and looks at that to find what was clicked.
