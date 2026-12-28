# menoCuts MCP server

Lets an AI agent (Claude Code, Codex, Antigravity or any MCP client) edit video in a real menoCuts window. The agent imports files, reads beats and cuts, builds the timeline, looks at finished frames, compares them with a reference video and exports the MP4. You see every change happen and can undo it.

There are two ways to connect an agent:

- **Hosted**, nothing to install: open the editor, click **Connect AI** and add the link to any AI that takes remote MCP servers. It works in the open tab, on the footage dropped in there. The server is a relay in its own repo, menopixels-mcp.
- **On this computer**, described below: the agent also opens files by path and compares with a reference video.

## You need

- Google Chrome
- Node 20 or newer, and `npm install` in this folder
- ffmpeg on PATH (used to look at footage and find cuts)
- A menoCuts build with agent support:

```
npm run build
npm run start -- -p 3120
```

The server uses `http://localhost:3120` when it is running, otherwise https://menocuts.vercel.app. The hosted site works once this version is deployed there. Set `MENOCUTS_URL` to use another address.

## Connect an agent

Replace `/path/to/menoCuts` with the full path of this folder. On Windows use forward slashes.

**Claude Code**: open this folder and approve the `menocuts` server; `.mcp.json` is already here. For every folder:

```
claude mcp add --scope user menocuts -- node "/path/to/menoCuts/node_modules/tsx/dist/cli.mjs" "/path/to/menoCuts/mcp/server.ts"
```

**Codex**: in `~/.codex/config.toml`

```toml
[mcp_servers.menocuts]
command = "node"
args = ["/path/to/menoCuts/node_modules/tsx/dist/cli.mjs", "/path/to/menoCuts/mcp/server.ts"]
tool_timeout_sec = 120
```

**Antigravity** and other clients with a JSON config:

```json
{
  "mcpServers": {
    "menocuts": {
      "command": "node",
      "args": ["/path/to/menoCuts/node_modules/tsx/dist/cli.mjs", "/path/to/menoCuts/mcp/server.ts"]
    }
  }
}
```

Then ask for an edit, for example:

> Make a 20 second AMV from D:/clips/raw.mp4 with D:/clips/song.mp3. Match the style of D:/clips/reference.mp4: compare frames and keep fixing until it is close. End card: "Edited by: MENO". Export to D:/clips/out.mp4.

## Tools

| Step | Tools |
| --- | --- |
| Look at material | `import_media` (also font files and .cube colour tables), `get_beats`, `find_cuts`, `find_moments`, `view_footage` |
| Direct an edit | `list_shots` and `note_shots` (what is in the footage), `fit_blueprint` (the build of a proven edit, laid over the song), `plan_edit` (idea, a job for every shot, rough cut), `review_edit` (what is weak in it, with a score) |
| Make an ad | `list_options` with `ad-recipe` first, then `screen` in `set_clips` (floating phone or app window), `ui-card` stickers in `set_overlays` (typed prompt, to-do list, clean timeline, chat, counting number, headline, badge, pointer) and built-in sounds such as `sfx:click` in `set_project` |
| Edit somebody who talks | `list_options` with `talk-recipe` first, then `start_talk_edit` (writes down the words, cuts the pauses, frames the face, writes captions), `get_words`, `cut_talk`, `talk_captions` and `add_moments` (a word behind the head, crossed-out text, checklists that tick along, zooms, b-roll, each placed by the words it belongs to) |
| Work with the music | `sync_to_audio` (a whole cut on the song, first as a plan), `add_hits`, `fix_beats` |
| Edit | `set_clips`, `set_text`, `set_overlays`, `set_project`, `delete_items`, `undo`, `make_cutouts` |
| Colour and sound | `check_colors`, `match_colors`, `check_sound`, `mix_sound`; in the sounds of `set_project`: `peak_at` (an effect lands with its loudest moment) and `under_voice` (music dips while somebody speaks) |
| Check | `view_timeline`, `get_project`, `list_options` |
| Finish | `export_video`, `wait_for_job`, `save_project`, `open_project` |

## An edit without a reference

Copying an edit is easy for an AI, because somebody already chose the shots and decided where to hold and where to hit. These tools give an original edit the same start:

1. `list_shots` shows every shot of the footage as a picture, `note_shots` keeps what the agent saw: who, how near, the feeling, how strong.
2. `fit_blueprint` lays the build of an edit that works over this song. `blueprints.ts` holds three, measured on edits we rebuilt. They say how long, how near and why, never which pictures.
3. `plan_edit` takes one sentence for the idea and a job for each shot, says what is weak, and puts a rough cut on V1.
4. `review_edit` counts what can be counted (repeated shots, a weak picture on the drop, no calm before it, cuts off the beat, too many effects) and shows all shots in order. The score is a help, not a judge.

Notes and idea are saved with the project (`director` in the project file).

## Edits that follow the music

1. `get_beats` gives bars, beats, drops, sections and drum hits in timeline seconds. `fix_beats` corrects them when they are off.
2. `sync_to_audio` shows a plan: which cuts, speed ramps and hits land where. Nothing is changed yet, and the same arguments always give the same plan for the same project.
3. The same call with `apply: true` carries it out as one undo step. Look at it with `view_timeline`.
4. Own touches: `land` in `set_clips` puts a moment from `find_moments` exactly on a beat, `add_hits` adds single hits, and `follow` makes clips, text, effects and stickers move with a drum or the loudness.

## Colour and sound

First measure, then repair, then style, then measure again.

1. `check_colors` reads black, white, middle, the lean of the greys and the skin of every shot on V1, names the jumps between neighbours and shows all shots in one picture.
2. `match_colors` moves the clip sliders until the clips measure like the hero shot in `to`, or, without `to`, cleans each clip by itself. It cannot repair shadows and lights that lean to different colours, so a faint tint can stay in dark corners.
3. `check_sound` measures the finished mix as the export makes it: loudness (LUFS, ITU-R BS.1770), peaks, how far the voice stands above the music in every line, hard edges, joins off the beat, holes.
4. `mix_sound` evens out the voice, puts the music below it with a dip under the words, softens hard edges and sets the whole to -14 LUFS with a look-ahead limiter (`src/engine/limiter.ts`). One undo takes it back. Projects without an overall level sound as before.

It measures and cannot hear: whether a song fits is for a person to say. Voice lines are known once `get_words` or `start_talk_edit` has listened to the recording. In the live preview a clip's own sound cannot get louder than its file; the export has the full level.

## Good to know

- The first look through new footage can take a minute. The tool then answers with "Call wait_for_job", which brings the result.
- The agent gets its own Chrome window with its own profile in `.menocuts/agent-chrome` in your home folder. Your normal browser and projects are not touched.
- The agent can read any media file you name and writes only `.mp4` and `.json` files. It never replaces a file unless told to.
- `start_talk_edit` and `get_words` listen in the browser with Whisper. The first use downloads a 77 MB model (250 MB with `careful`). The recording stays on the computer; the words go to the AI that asked for them.
- `make_cutouts` runs in the browser and is slow. The first use downloads a 44 MB model, or a 13 MB one for people whose face was found. Its results are not stored by `save_project`; a matte video is.
- `MENOCUTS_HEADLESS=1` hides the window.
- If Chrome's window is closed, the next call opens a new one and restores the edit.
- `save_project` and the editor's own **Save file** write the same project file, so a person can open an agent's project (project name > Open file) and an agent a person's (`open_project`). Media files stay outside; colour tables and what was recorded or frozen in the app are inside. Media is looked for where it was, then beside the project file and in `media_folder`, by name and content, so renamed files are found too.

## Code

- `server.ts`: the server on this computer and the tools that need its files
- `tools.ts`: the tools it shares with the hosted server, which run in the tab (`src/components/remoteAgent.ts`, connected by `agentLink.ts`)
- `director.ts`, `blueprints.ts`: shot list, plan and critic, and the builds of good edits
- `finish.ts`: the colour and sound tools, on top of `src/engine/colorCheck.ts`, `loudness.ts`, `soundCheck.ts`.
- `guide.ts`: what agents read first. After a change to it or the tools: `npx tsx scripts/mcp-tools.ts ../menopixels-mcp/src/tools.json`
- `timeline.ts`: the agent's format and its conversion to the editor's document
- `editor.ts`: drives the Chrome window through `src/components/agentBridge.ts`
- `project.ts`: finds a project's media on this computer (the file format is in `src/engine/projectFile.ts`)
- `footage.ts`: ffmpeg
- Test without the app: `npx tsx scripts/qc/sync-mcp-test.ts`
- Test the director tools without the app: `npx tsx scripts/qc/director-test.ts`
- Test talking videos: `npx tsx scripts/qc/talk-test.ts` without the app, `npx tsx scripts/qc/talk-mcp-test.ts --video talk.mp4` with it and a recording of your own
- Test the hosted way: `npx tsx scripts/qc/hosted-mcp-test.ts`, see the top of the file
- Test: `npm run mcp:test -- --out qc-out/mcp` with the app running
