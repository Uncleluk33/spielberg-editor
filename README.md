# Spielberg Editor

A mobile-first page where Luke steps through a video frame by frame, draws on a frame, and saves a structured editing instruction for Spielberg. The screen is a dark preview, a frame strip, and a bottom tool bar. Each instruction can include optional free-form notes. Caption text is still a required field on the caption action.

The page is plain HTML, CSS, and JavaScript. Vercel serves it as static files. Small Node.js functions list videos and read, save, and delete instructions. Video bytes never pass through a function: the browser and `scripts/pull_instructions.py` upload them straight to Vercel Blob.

## Storage

Connect a **public** Vercel Blob store. Playback seeks by loading the blob URL in the video element, which needs HTTP range requests. A private store does not give the player a URL it can seek.

| Blob path | What it is |
| --- | --- |
| `videos/<filename>` | The video (`.mp4`, `.mov`, `.m4v`, `.webm`) |
| `instructions/<filename>.json` | JSON array of instructions for that video |
| `thumbs/<filename>_<id>.png` | PNG preview stored with each instruction |
| `meta/<filename>.json` | Cached frame-rate probe. Not part of the instruction schema |
| `ready/<filename>.json` | Marker written by Send to Spielberg: `sent_at` and `instruction_count`. It does not message anyone or change the video |

Uploading the same filename again replaces the video and leaves existing instructions in place. `video` in each instruction is the filename. `video_path` is the blob pathname, `videos/<filename>`.

## Vercel project settings

Create the project from this repo. Do not change these unless a setting below says otherwise.

| Setting | Value |
| --- | --- |
| Framework preset | **Other**. `vercel.json` sets `"framework": null`, which overrides the dashboard preset. |
| Build command | **Empty.** There is no build. If the wizard fills one in, clear it. |
| Output directory | **Project root** (the default for Other). Do not set `public` or `dist`. |
| Install command | `npm install` (the default). |
| Root directory | Repository root. |
| Node.js | 20 or newer. 22.x or 24.x is fine. |

`package.json` has no `build` script on purpose. The files in `/api` become Functions. Everything else the app serves (`index.html`, `app.js`, `app.css`, `manifest.webmanifest`, `icons/`, and the browser copies of `lib/validate.js`, `lib/blob-upload.js`, and `lib/paths.js`) is static.

### Environment variables

| Variable | Required | Purpose |
| --- | --- | --- |
| `BLOB_READ_WRITE_TOKEN` | Yes, on Vercel | Set by connecting the Blob store. Do not type a token in by hand and do not commit one. |
| `EDITOR_PASSCODE` | No | When set to a non-empty value, uploads, saves, deletes, and Send to Spielberg must send it in the `X-Editor-Passcode` header. When unset or empty, those actions are open. Reads stay open either way. Mark it Sensitive. Never commit it. |

Add `EDITOR_PASSCODE` for Production (and Preview, if preview deployments should be locked too). The browser stores the value in `localStorage` after it is entered once.

There is no service worker and no offline cache. Add to Home Screen uses `manifest.webmanifest` plus the icons in `icons/`.

## Run it locally

```bash
npm install
npm test
npm run dev
```

`npm run dev` listens on port 8787 and stores blobs in `.blob-local/` (gitignored) unless `BLOB_READ_WRITE_TOKEN` is already set, in which case it uses the real store. Set `BLOB_LOCAL_DIR` to choose another folder. Set `EDITOR_PASSCODE` in the environment to try the lock. `node scripts/phone-check.mjs /tmp` loads the page at 390×844 in headless Chrome, draws, saves, seeks, and writes screenshots.

Open `http://127.0.0.1:8787/`. This local server is only for development. The deployed app is the one Spielberg uses.

## How to use the page

The back button opens the clip menu, where you upload a video or pick one already stored. The preview prefers a tall frame. Play and pause sit with a clock like `00:04.21 / 00:09.28` and the frame number. Frame steps use the frame rate read from the MP4 or MOV sample table (`stts` / `mdhd`). WebM and files that cannot be parsed use 30 fps.

Under the preview, a filmstrip of frames stays under a fixed center playhead. Swipe or drag it to scrub. Prev and Next step one frame. The thumbnails are drawn in the browser from the video, sampled so a phone does not seek every frame of a long clip. Scrubbing itself is still frame by frame. Caption, Notes, and Edits tracks show saved instructions as pills. Tap a pill to seek there and delete it.

Draw is an overlay on the preview: Point, Freehand, Arrow, Box, or Circle, plus color, undo, and clear. Coordinates are normalized 0–1. While a finger is drawing, the page does not scroll.

The bottom bar opens a sheet for Trim, Cut, Caption, Notes, or Zoom. More holds Color grade and Speed change. Each sheet has Save. Notes for Spielberg are optional on every action. The Notes sheet, or notes with no other action, saves a notes-only instruction at the current frame with action `note` and no required region. The mic on that sheet, and the Mic button on the bar, listen with the browser speech API (`en-US`, interim text in the box, tap again to stop). Saving that text is the same as typing it. If the words came from the mic, the instruction includes `"source": "voice"`. If this browser has no speech recognition, or the microphone permission is denied, the sheet says to use the keyboard's microphone instead.

Trim asks for an in frame and an out frame. Set in and Set out copy the playhead. Nothing is cut on the file.

Send to Spielberg does not message anyone and does not edit the video. It writes `ready/<filename>.json` with `sent_at` and the current instruction count, then shows “Marked ready for Spielberg”.

Save is rejected, on the page and again on the server, until every required field is present. The error lists the missing keys. Nothing is filled in with a default.

Keyboard, when a hardware keyboard is attached: Space plays and pauses, Left or `,` steps back, Right or `.` steps forward, Z undoes the last stroke. Those shortcuts do not fire while you are typing in a text field.

## How Spielberg pulls instructions

On his machine, with Python 3 and no extra packages:

```bash
python3 scripts/pull_instructions.py pull \
  --base-url https://your-app.vercel.app \
  --out ./instructions
```

That writes one JSON file per video, named `<filename>.json`, including each instruction's optional `notes` string and optional `source` (`voice` when the note was dictated). It also downloads each `thumbnail_path` under `thumbs/...`. If the clip was marked ready, it prints `sent_at` and writes `ready/<filename>.json`. `--out` defaults to `./instructions`. `--passcode` is accepted but not required: reads are open.

To upload a local video (this does need the passcode when the deployment sets one):

```bash
python3 scripts/pull_instructions.py upload \
  --base-url https://your-app.vercel.app \
  --file ./clip.mp4 \
  --passcode "$EDITOR_PASSCODE"
```

The passcode can also come from the `EDITOR_PASSCODE` environment variable. The script sends it only as a header and does not print it. Files larger than 8 MB are sent as Blob multipart uploads directly to `https://vercel.com/api/blob`, not through the Vercel Function body limit.

Apply the JSON array in order, or by `frame` / `timestamp_sec` when that order is clearly better. Do not guess missing fields. Every saved entry was validated on the page and again on the server.

## Entry schema

Each element of `instructions/<filename>.json`:

```json
{
  "id": "hex id",
  "video": "seiko_world_time_tiktok.mp4",
  "video_path": "videos/seiko_world_time_tiktok.mp4",
  "frame": 372,
  "timestamp_sec": 6.206,
  "action": "cut | zoom | caption | color_grade | speed_change | trim | note",
  "params": {},
  "region": { "type": "box", "x": 0.1, "y": 0.2, "w": 0.3, "h": 0.4 },
  "drawing": [],
  "notes": "Optional free-form notes for Spielberg",
  "source": "voice",
  "thumbnail_path": "thumbs/<filename>_<id>.png",
  "created_at": "2026-11-30T00:00:00-05:00"
}
```

`created_at` is America/New_York with a numeric offset. `thumbnail_path` is a preview, not a source of truth. Coordinates in `region` and `drawing` are fractions of the video width and height:

- `point`: `x`, `y`
- `box`: `x`, `y`, `w`, `h` (top-left plus size; width and height must be greater than 0)
- `circle`: `cx`, `cy`, `rx`, `ry` (radii as fractions of width and height, both greater than 0)
- `arrow`: `x1`, `y1`, `x2`, `y2` (tail to head)
- `freehand`: `points` is an array of `{x, y}` with at least two points

Shapes may include `color` and `stroke_width`. Stroke width is a fraction of the shorter video side.

### Action params

The start of every action is `frame` and `timestamp_sec`. `notes` is an optional string, trimmed and capped at 2000 characters. It is stored when non-empty and omitted when empty. `source` is optional and, when present, must be `voice`. It is kept only when `notes` is non-empty. Every action except `note` and `trim` also requires `region` and a `drawing` array (the array may be empty only if `region` is still valid on its own; the page always records the shapes it drew). A `note` action is notes-only: `notes` is required, `region` may be omitted, and `drawing` may be an empty array. A `trim` action is the in and out of the clip: `region` may be omitted.

- `cut` — required `end_frame` (whole number, after the start frame) and `end_timestamp_sec` (after the start time). Remove this range.
- `zoom` — required `factor` (number greater than 0) and `duration_sec` (number greater than 0). Zoom in on `region` for that long, starting at this frame.
- `caption` — required `text` (non-empty) and `duration_sec` (number greater than 0). Place the caption at `region`.
- `color_grade` — required `preset`, one of: `exposure_up`, `exposure_down`, `contrast_up`, `contrast_down`, `saturation_up`, `saturation_down`, `warmer`, `cooler`, `shadows_lift`, `shadows_crush`, `highlights_recover`, `highlights_roll_off`, `fade`, `sharpen`, `soften`, `teal_orange`, `black_and_white`, `dial_pop`. Apply it, targeting `region` when the region is not the full frame.
- `speed_change` — required `factor` (number greater than 0), `end_frame`, and `end_timestamp_sec`. Change speed from this frame through the end frame.
- `note` — required `notes` (non-empty after trim). No action params and no required region. A free-form note at this frame. `source` is `voice` when the text came from the mic.
- `trim` — required `in_frame`, `out_frame` (whole number after the in frame), `in_timestamp_sec`, and `out_timestamp_sec` (after the in time). Keep the clip between those frames. The file itself is not changed.

## Layout

```
index.html              page
app.js                  player, drawing, upload
app.css
manifest.webmanifest
icons/                  home-screen icons
api/auth.js             whether a passcode is required
api/videos.js           list videos
api/meta.js             frame rate, size, duration
api/instructions.js     get, save, delete
api/ready.js            mark a clip ready for Spielberg
api/upload.js           Blob client-upload token
api/local-put.js        dev-only direct upload
api/file.js             thumbnails, and local video bytes with Range
lib/                    validation, blob client, storage
scripts/pull_instructions.py
scripts/dev-server.mjs
```
