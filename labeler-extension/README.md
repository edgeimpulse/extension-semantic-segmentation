# Segmentation Labeler — Edge Impulse Studio extension

Label **semantic segmentation masks** with **your own classes** (`floor` /
`obstacle` / `ignore` for a robot by default; templates for street scenes and
basketball, or any list of 2–32 classes) directly inside Edge Impulse Studio, and
**import masks** made elsewhere (CVAT, COCO, plain PNG). The masks are stored
in the project in a form a **custom learning block** can read, so you can
train a segmentation model in Studio and deploy it to an Arduino UNO Q with a
USB camera.

> Status: **v0.1, first review.** The labeler, uploader and importers work
> and are unit-tested; the extension has been smoke-tested in headless Chrome
> against a mocked Studio API, **not yet against a real project**. See
> [Known limitations and things to verify](#known-limitations-and-things-to-verify).

---

## Contents

1. [How it works](#how-it-works)
2. [Quick start (run it locally, step by step)](#quick-start-run-it-locally-step-by-step)
3. [Run it inside Studio (Enterprise organization)](#run-it-inside-studio-enterprise-organization)
4. [Using the extension](#using-the-extension)
5. [Keyboard shortcuts](#keyboard-shortcuts)
6. [Import formats](#import-formats)
7. [Data format: how masks are stored](#data-format-how-masks-are-stored)
8. [Decoding masks in the learning block (Python)](#decoding-masks-in-the-learning-block-python)
9. [Project layout](#project-layout)
10. [Development](#development)
11. [Deploying to Cloudflare (later)](#deploying-to-cloudflare-later)
12. [Security notes](#security-notes)
13. [Known limitations and things to verify](#known-limitations-and-things-to-verify)
14. [Roadmap](#roadmap)

---

## How it works

```
 phone photos ─┐                               ┌──────────── Studio project ─────────────┐
 CVAT / COCO ──┼─► extension (this repo) ──►   │ image samples (640×480 JPEG)            │
 PNG masks  ───┘   · crop/resize to 640×480    │ bounding boxes  = mask as "run-boxes"   │──► custom learning block
                   · paint / fix masks         │ metadata        = seg_status, session … │     (decodes run-boxes
                   · encode mask → run-boxes   │ extension state = exact mask (RLE) +    │      back into masks)
                                               │                   class config          │
                                               └─────────────────────────────────────────┘
```

A learning block only receives the images and their **bounding boxes**: no
metadata and no network access. So the mask itself has to travel in the
bounding boxes:

1. The full-resolution mask is reduced to a **160 × 120 grid** (4 × 4 px cells on
   a 640 × 480 image) by majority vote per cell.
2. Each grid row is split into runs of the same class.
3. Every run that is **not the default class** (`floor`) becomes **one bounding
   box, one cell high**, labelled with the class name.

Every cell not covered by a box is `floor`. The learning block reverses this
(see [the decoder](#decoding-masks-in-the-learning-block-python)). For that
reason the project must use the **Bounding boxes (object detection)** labeling
method. The extension checks this and offers to switch it.

Next to the boxes, the extension keeps the **exact full-resolution mask** in
extension *shared state*, so reopening a sample in the editor loses nothing.
The boxes are the source of truth for training; the exact copy is only for
editing.

### Classes

The class list is yours: define it on the **Classes** tab. The defaults, for
a floor / obstacle robot:

| id | name | default colour | meaning |
| --- | --- | --- | --- |
| 0 | `floor` | green `#2dce89` | where the robot can drive. **Default class**: not written as boxes |
| 1 | `obstacle` | red `#f5365c` | anything the robot must avoid |
| 2 | `ignore` | grey `#8898aa` | **Ignore class**: pixels that should not count in training (blur, glare, the robot's own body) |

Class ids are the order in the class list. Every class has a name (it becomes
the box label in Studio), a colour and an optional description shown to
labelers. One class is the **default** (never written as boxes; pick the one
that covers most of a typical image) and one can be the **ignore** class
(left out of training by the learning block). The settings live in shared
state, so editing them needs the extension to be opened from Studio.

**`ignore`** is a training-only class: the
[learning block](https://github.com/mpous/semantic-segmentation-custom-learning-block)
gives it zero loss weight rather than predict it. At inference time, the UNO Q web UI shows pixels where the model's top
probability is below ~0.6 as "uncertain" instead.

---

## Quick start (run it locally, step by step)

You need **Node.js 22 or newer** (`node --version`) and Chrome, Edge or Firefox.

### 1. Get the code and install

```bash
git clone git@github.com:mpous/semantic-segmentation-labeler-ei-extension.git
cd semantic-segmentation-labeler-ei-extension
npm install
```

If npm warns that the `esbuild` install script was skipped, run
`npm rebuild esbuild`. The build works without it on most machines.

### 2. Check that everything is fine

```bash
npm run check        # TypeScript typecheck + unit tests + production build
```

You should see the tests pass (40 at the time of writing) and
`site/dist/app.js` built.

### 3. Start the dev server

```bash
npm run dev
```

This bundles `src/` into `site/dist/app.js`, rebuilds on every change and
serves `site/` on **http://localhost:8080/**. Reload the page after an edit.
Other ports: `PORT=8090 npm run dev`.

### 4. Open it standalone

This is the fastest way to work on the UI, with no registration needed.

1. In Studio, open the project you want to label → **Dashboard → Keys** →
   **Add new API key**, role **Admin** (the extension uploads images and edits
   labels). Copy the key, which starts with `ei_`.
2. Open **http://localhost:8080/**.
3. Paste the key and click **Connect**.

The key stays in the page's memory only: it is never saved, logged or put in
a URL, so a reload asks again. The key decides the project; you are never
asked for a project ID.

**Limits of standalone mode.** A Dashboard key isn't attached to an extension,
so Studio refuses the shared-state API. The extension tells you so and keeps
working:

- labels (run-boxes), status and metadata **are** saved;
- the **exact** mask is **not** saved, so reopening a sample decodes it from
  the boxes at grid resolution (4 px steps);
- classes **can** be edited: they are saved in the project metadata (see
  [Class settings](#class-settings)).

For an internal or staging Studio, open **Advanced** on the connect screen, or
pass `?studioHost=https://studio.<env>.edgeimpulse.com&ingestionHost=https://ingestion.<env>.edgeimpulse.com`.
Only `https://*.edgeimpulse.com` hosts are accepted (plus `localhost` when you
are on `localhost` yourself). This check is deliberate: it stops a link from
sending your key elsewhere.

---

## Run it inside Studio (Enterprise organization)

Embedded mode is the real target. Studio hands the extension its own key
through `postMessage` (no copy and paste), and shared state works.

### 1. Keep the dev server running

```bash
npm run dev
```

`server.js` sends `Content-Security-Policy: frame-ancestors 'self' https://studio.edgeimpulse.com`,
which Studio needs in order to frame the page. For another Studio origin, run
`STUDIO_ORIGIN=https://studio.<env>.edgeimpulse.com npm run dev`.

### 2. Register the extension in your organization

In Studio, open your **Enterprise organization → Extensions** and add a new
extension:

| Field | Value |
| --- | --- |
| Name | `Segmentation Labeler (dev)` |
| URL | `http://localhost:8080/` (Studio accepts `http://` for `localhost` only) |
| Visibility / location (`navbarLocation`) | `project` |
| Required API key role | `admin` (it uploads data and writes labels) |
| Auth method | `api_key_via_postmessage` |

Chrome and Firefox treat `http://localhost` as a secure origin, so Studio
(over HTTPS) can frame it. If your browser blocks it as mixed content, put an
HTTPS tunnel in front (for example `cloudflared tunnel --url http://localhost:8080`)
and register the tunnel URL instead.

Studio sends the key only to the **origin of the registered URL**. Changing
the URL or the role later makes every user grant access again.

### 3. Enable it in a project

1. Open the project → **Dashboard**. Find the extension in the project's
   extension list and enable it.
2. Open it from the left navigation. The first time, Studio asks you to grant
   access, then mints a key with the `admin` role for the extension.
3. On the **Overview** tab, if the yellow notice *"This project is not labeled
   with bounding boxes"* appears, click **Switch to bounding boxes**. You can
   also change it under **Dashboard → Project info → Labeling method**.

You can keep a production registration (Cloudflare URL) and this dev one side
by side.

---

## Using the extension

The extension has four tabs.

### Overview

- **Progress**: number of images, labeled / to label / needs review, and the
  train/test split.
- **Classes**: the class list with how many samples use each class, and an
  **Edit classes** button that opens the Classes tab.
- **Samples**: every image sample with its status, session and box count,
  filterable by status. **Label** opens the sample in the editor.

### Classes

- **Class list**: add, delete, rename, recolour, describe and reorder
  (↑ / ↓) classes; choose the **default** and the **ignore** class. *Start
  from a template* fills in a robot (floor / obstacle), street scene, basketball
  or blank background / object list; nothing is saved until **Save classes**.
- **Label grid**: grid columns and rows (8–1024), and the size uploaded photos
  are resized to.
- **Labels in your dataset that are not classes**: box labels nobody has made
  a class yet, for example drawn in Studio's own labeling queue. The extension
  ignores those boxes until you add the label as a class (one click, nothing
  is rewritten). Names are matched exactly, case included; labels with spaces
  can't be classes, so rename them in Studio first.
- Before saving, a summary lists the changes and says whether existing labels
  have to be rewritten.
- **Learning block settings**: the block's *Semantic segmentation* parameters
  to copy (background class name = the default class, ignore label, grid),
  the command-line flags, the model's outputs in order, and warnings (box
  labels that aren't classes, classes nobody has labeled yet). The block takes
  the classes from the project's labels, so there is no class list to copy.

**Changing classes that are already in labels.** Boxes and stored masks refer
to classes by name, so these changes don't touch existing labels: reordering,
recolouring, descriptions, adding a class, deleting a class no label uses.
These do, and the extension rewrites every labeled sample when you save:

- renaming a class;
- deleting a class that labels use: choose which class its pixels become;
- choosing another default class;
- changing the grid.

The new classes are saved first, with a record of the previous ones and how
they map. Then every labeled sample is read with the previous classes and
saved again with the new ones. Labeling keeps working meanwhile: a sample not
converted yet is converted when it's opened. If the update stops (tab closed,
network error), the Classes tab shows how many samples are left and
**Continue updating labels** resumes it, from any browser. Classes can't be
changed again until it finishes. Retrain the model after any change to the
class list.

### Upload & import

**Upload photos** (phone first, robot camera later):

1. Choose the photos. The **session** defaults to `phone-YYYY-MM-DD`; use one
   session per room or capture run.
2. Choose the source (phone / USB camera / other) and the dataset
   (Training, Test, or an automatic 80/20 split).
3. Click **Upload**.

Each photo is turned upright using EXIF, **centre-cropped to 4:3** and
resized to **640 × 480 JPEG** (quality 0.9), the same as the USB camera on the
robot. It is uploaded unlabeled with metadata
`source`, `session`, `seg_status=todo`, `original_name` and `original_size`.
"Skip images that are already in the project" turns on the ingestion API's
duplicate check.

Tips for phone photos: hold the phone **landscape at robot height**
(10–30 cm) with the camera tilted slightly down. Put **whole sessions** in
Test instead of splitting a session across Training and Test. Neighbouring
frames are near-duplicates, and splitting them gives an optimistic test score.

**Import masks**: see [Import formats](#import-formats).

1. Choose the zip and click **Read zip**. Nothing is uploaded yet. The
   extension detects the layout, pairs images with masks, and lists any
   problems.
2. Map every imported label to one of your classes. The suggestions match by
   name, then by colour, then treat "background" as the default class.
3. Pick the dataset, the status (*Labeled* or *Needs review*) and a session.
   Click **Import**.

Each image gets the same crop and resize as its mask (masks use nearest
neighbour, so no new classes appear at edges). It is uploaded, and its labels
are saved exactly as the editor would save them.

**Resize existing images.** This card appears when some samples aren't
640 × 480 (or the size you configured), typically images added in Studio. Studio
can't replace a sample's image, so for each one the extension:

1. crops and resizes the image exactly like a photo upload (4:3 centre crop,
   JPEG);
2. sends its mask (exact or decoded from the boxes) through the same crop,
   nearest neighbour;
3. uploads it as a new sample in the same dataset, with the same metadata plus
   `resized_from` (the old sample id) and `original_size`, the same status and
   labels, and disabled if the original was;
4. deletes the original, only once the copy is fully saved.

Samples whose boxes use labels that aren't classes are skipped (their boxes
would be lost): add those labels as classes first, or rename them in Studio.
The new samples get new ids and land at the end of the Label queue. Pixels
cropped away are gone; if part of a labeled sample was unlabeled, it becomes
the default class and the sample goes to *Needs review*. The Label tab offers
the same for the open sample (**Resize to 640×480…** in the size note).

### Label

- The **Queue** card lists samples by status (*To label* by default), oldest
  first. Click one to open it.
- The **Mask** card is the editor: the photo with the mask painted over it.
  - **Brush**, **Eraser** (back to *unlabeled*), **Polygon** (click points;
    close by clicking the first point, double-clicking or pressing Enter) and
    **Fill** (flood-fills the connected region under the click).
  - Class buttons (keys `1`–`9`, `0` for the tenth), brush size and overlay
    opacity. The selected class and its description are shown under the
    toolbar.
  - **Unlabeled** highlights pixels not labeled yet in yellow.
  - **Rest → *selected class*** turns every unlabeled pixel into the selected
    class. A fast workflow: paint everything else, select the class that
    covers the rest of the image, then press `R`.
  - The line under the image shows the class percentages and how many boxes
    the mask will become.
- **Every pixel must be labeled before saving.** A new sample starts fully
  unlabeled, so nothing is guessed silently.
- **Save** or **Save & next** (`Enter`) writes the boxes, then the exact mask,
  then the status (*Labeled* or *Needs review*).
- If someone else saved the same sample's exact mask while you were editing,
  you get a choice: **Keep theirs (reload)** or **Overwrite with mine**.
- Above 2,000 boxes in one sample the extension warns you. A very fragmented
  mask makes Studio slow to show the sample.

Samples labeled with boxes but no exact mask (standalone mode, or labels
written by another tool) open decoded from their boxes, and a note says so.

---

## Keyboard shortcuts

Shortcuts work on the Label tab when the focus is not in a text field.

| Key | Action |
| --- | --- |
| `B` / `E` / `P` / `F` | Brush / Eraser / Polygon / Fill |
| `1`…`9`, `0` | Select class id 0…8, and 9 (with the defaults `1` = `floor`, `2` = `obstacle`, `3` = `ignore`) |
| `[` / `]` | Smaller / bigger brush |
| `U` | Highlight unlabeled pixels |
| `R` | Rest → selected class (fill every unlabeled pixel) |
| `Ctrl`/`Cmd` + `Z` | Undo (up to 40 steps) |
| `Shift` + `Ctrl`/`Cmd` + `Z`, `Ctrl`/`Cmd` + `Y` | Redo |
| `Enter` | Close the polygon being drawn; otherwise **Save & next** |
| `Backspace` | Polygon: remove the last point |
| `Esc` | Polygon: cancel |
| `←` / `→` | Previous / next sample in the queue (asks if there are unsaved changes) |

---

## Import formats

Upload **one zip** containing images and masks. `__MACOSX/` and dotfiles are
ignored. Images are paired with masks by file name without the extension.

### CVAT: "Segmentation mask 1.1"

Export the task with **Save images** ticked. The zip contains:

```
labelmap.txt               # name:r,g,b::  per label
SegmentationClass/*.png    # colour masks (used)
SegmentationObject/*.png   # instance masks (ignored)
JPEGImages/*.jpg
ImageSets/...
```

Colours are mapped to label names with `labelmap.txt`. Annotate in CVAT with
labels named like your classes (`floor`, `obstacle`, `ignore`) and the mapping
is filled in for you.

### COCO 1.0 (CVAT, Label Studio, Roboflow, …)

One `.json` (instances: `images`, `categories`, `annotations`) plus the
images, anywhere in the zip. Both **polygons** and **RLE** segmentations
(uncompressed `counts: [...]` and compressed string) are supported. Pixels
outside every annotation get the label **(background)**, which you map to
`floor` normally. Larger annotations are painted first, so small objects on
top of big regions stay visible.

### PNG masks

```
images/IMG_0001.jpg        # images anywhere
masks/IMG_0001.png         # same name, in masks/, labels/ or SegmentationClass/
classes.txt                # optional: one class name per line (line 1 = value 0)
```

- **Greyscale / index masks**: pixel value N is class N. With
  `classes.txt`, value N gets the name on line N+1.
- **Colour masks**: each distinct colour is a label. Colours equal to your
  class colours are suggested automatically.

### Important: image orientation

Masks are matched to the image **after** EXIF rotation. If a tool exported
masks for the un-rotated image, the sizes won't match and that pair is
skipped with an explanation. Re-export the images without EXIF rotation, or
label rotated copies.

---

## Data format: how masks are stored

This is the contract between this extension and the learning block (and any
other tool).

### Images

640 × 480 (configurable, 4:3) JPEG samples in the project, `training` or
`testing`.

### Run-boxes (training labels, the source of truth)

Defaults: `gridCols = 160`, `gridRows = 120`, `defaultClass = 0` (`floor`).

```
cellSpan(i, cells, size) = [ floor(i * size / cells), floor((i + 1) * size / cells) )
```

- **Encoding**: cell (r, c) covers rows `cellSpan(r, gridRows, H)` and
  columns `cellSpan(c, gridCols, W)`. Its class is the majority class of those
  pixels. Ties go to the lowest non-default class id, so obstacle wins a tie
  with floor (the safe side for a robot). Each maximal horizontal run of equal,
  non-default cells in a row becomes one box:
  `{label: <class name>, x, y, width, height}` in image pixels, with height
  equal to one cell.
- **Decoding**: start with every cell = default class. For each box with a
  known label, every cell whose **centre** lies inside the box
  (`x <= (c + 0.5) * W / gridCols < x + width`, and the same for y) takes the
  box's class. Later boxes win where boxes overlap. Using cell centres keeps
  decoding stable if the boxes are scaled (for example to the impulse input
  size) or nudged by hand.

A typical floor/obstacle image becomes about 100–400 boxes.

### Sample metadata

| Key | Values | Written by |
| --- | --- | --- |
| `seg_status` | `todo`, `labeled`, `review` | upload, import, editor |
| `seg_grid` | e.g. `160x120` | editor and import when saving |
| `seg_cfg` | fingerprint of the classes (names in any order), default class and grid the labels were saved with, e.g. `3f2a9c01` | editor, import and class updates when saving |
| `seg_saved_at` | UTC time, `2026-11-02 15:17:32.123Z` (a space, not ISO's `T`: Studio rejects ISO-looking metadata values) | editor and import when saving |
| `source` | `phone`, `usbcam`, `other`, `import` | upload, import |
| `session` | e.g. `phone-2026-10-30` | upload, import (use it for train/test splits) |
| `original_name`, `original_size` | the uploaded file name and size | upload, import |
| `resized_from` | id of the sample this one replaced (`original_size` is then the old size) | resize |
| `import_format` | `cvat`, `coco`, `png` | import |

The extension merges into existing metadata. It never removes keys it didn't
write.

### Class settings

Saved as a JSON string under the `seg_config` key of the **project metadata**
(any API key can write it, so this works standalone too) and, when shared state
is available, also under the `seg_config` shared-state key:

```
{v: 1, rev, classes: [{name, color, description?}], defaultClass, ignoreClass?,
 gridCols, gridRows, imageWidth, imageHeight, pending?}
```

`rev` goes up by one on every save. On load the extension takes the copy with
the highest `rev`; a save is refused ("someone else changed the classes") if
the stored `rev` moved since the page loaded. Saving keeps every other project
metadata key. Class names are letters, digits, `_` and `-` (up to 32), and must
match the box labels exactly.

### Extension shared state

Shared state is only available when the extension is opened from Studio.

| Key | Content (`text/plain` JSON) |
| --- | --- |
| `seg_config` | a copy of the [class settings](#class-settings) |
| `mask_<sampleId>` | `{v: 1, sampleId, width, height, classes: [names], rle: [value, count, value, count, …], savedAt}`, the exact mask, row-major RLE |

Stored masks record the class **names**, so reordering classes later remaps
them correctly. `pending` is only there while a class change is being applied
to existing labels: `{from: <previous config>, map: [new id for each previous
id]}`. Samples whose `seg_cfg` doesn't match the current config are read with
`from` and remapped.
Everything read from shared state is validated before use.

### Save order

1. bounding boxes (`setSampleBoundingBoxes`), the training labels;
2. the exact mask in shared state, with optimistic concurrency (conflicts are
   shown to the user);
3. metadata (`seg_status`, …).

If step 1 fails, nothing else is written. If step 2 fails for a reason other
than a conflict, the labels are still saved and a warning is shown.

---

## Decoding masks in the learning block (Python)

The [custom learning block](https://github.com/mpous/semantic-segmentation-custom-learning-block)
gets the images, the project's labels (sorted, only those with boxes) and,
per sample, the list of boxes. Its classes are the background (the default
class) followed by those labels, so its class ids are not the extension's. A
reference decoder:

```python
import math
import numpy as np

CLASSES = ["floor", "ignore", "obstacle"]   # background, then Studio's labels
DEFAULT = 0                                  # floor (no boxes)
GRID_COLS, GRID_ROWS = 160, 120

def decode_runboxes(boxes, image_w, image_h,
                    classes=CLASSES, default=DEFAULT,
                    cols=GRID_COLS, rows=GRID_ROWS):
    """boxes: [{'label', 'x', 'y', 'width', 'height'}] in the pixel space of an
    image_w x image_h image (any uniform scale of the original 640x480 works).
    Returns a (rows, cols) uint8 grid of class ids."""
    grid = np.full((rows, cols), default, dtype=np.uint8)
    cw, ch = image_w / cols, image_h / rows
    for b in boxes:
        if b["label"] not in classes:
            continue
        k = classes.index(b["label"])
        c0 = max(0, math.ceil(b["x"] / cw - 0.5))
        c1 = min(cols - 1, math.ceil((b["x"] + b["width"]) / cw - 0.5) - 1)
        r0 = max(0, math.ceil(b["y"] / ch - 0.5))
        r1 = min(rows - 1, math.ceil((b["y"] + b["height"]) / ch - 0.5) - 1)
        if c1 >= c0 and r1 >= r0:
            grid[r0:r1 + 1, c0:c1 + 1] = k
    return grid

# Training target for a model whose output is e.g. 40x30: downsample the grid
# (majority / nearest), and give "ignore" zero weight in the loss:
#   weights = (target != CLASSES.index("ignore")).astype(np.float32)
```

This is the same maths as `decodeBoxes` in `src/masks/encode.ts`, which is
covered by round-trip tests (`test/encode.test.ts`).

---

## Project layout

```
server.js                    local dev server (serves site/, sets frame-ancestors, no-store)
scripts/build.mjs            esbuild: src/main.ts → site/dist/app.js (IIFE + sourcemap)
scripts/update-studio-api.mjs  download the current Studio browser API bindings
site/
  index.html                 page shell: connect screen, tabs
  app.css                    extension styles (on top of Argon + ei-tokens.css)
  _headers                   headers for Cloudflare (frame-ancestors, nosniff, no-referrer)
  public/assets/…            Argon, Font Awesome, ei-tokens.css, Studio API bindings
  public/fonts/…             Open Sans
  dist/                      build output (git-ignored)
src/
  main.ts                    key handshake / connect screen → context → tabs
  api/hosts.ts               trusted-host checks
  api/ingestion.ts           image upload (ingestion API)
  api/sharedState.ts         shared-state store: index, read, queued writes, conflicts
  api/studio.ts              samples, boxes, metadata, config
  labels.ts                  save/load a sample's mask (used by editor and importer)
  migrate.ts                 apply a class change to already labeled samples
  resize.ts                  replace a wrong-size sample by a cropped, resized copy
  masks/config.ts            classes + grid config, validation
  masks/mask.ts              mask buffer + painting (disc, line, polygon, flood fill, crop/resize)
  masks/encode.ts            mask ⇄ grid ⇄ run-boxes
  masks/rle.ts               exact-mask RLE for shared state
  masks/import/*.ts          zip layout detection, CVAT, COCO, PNG → source masks, mapping
  import/run.ts              zip import: analyse, then upload + save
  images/normalize.ts        EXIF-upright, 4:3 centre crop, 640×480 JPEG
  editor/editor.ts           canvas editor (layers, tools, undo/redo)
  pages/overview.ts | classes.ts | upload.ts | label.ts   the four tabs
  ui/dom.ts, ui/frame.ts     DOM helpers (textContent only), iframe messaging
test/                        vitest unit tests
```

---

## Development

| Command | What it does |
| --- | --- |
| `npm run dev` | build + watch + serve on :8080 |
| `npm run build` | production bundle (minified) |
| `npm run serve` | serve `site/` without building |
| `npm test` | unit tests (vitest) |
| `npm run typecheck` | `tsc --noEmit` |
| `npm run check` | typecheck + tests + build |
| `npm run update-studio-api` | refresh `site/public/assets/studio-api/` from `studio.edgeimpulse.com` |

- Plain TypeScript, no framework. The Studio API bindings are loaded as a
  global script (`window.EdgeImpulseApi`). The TypeScript types come from the
  vendored `edge-impulse-api.d.ts`.
- The only runtime dependency is `jszip`, bundled.
- The UI follows the Edge Impulse Studio design guide: Argon cards, the
  indigo band, `nav-pills ei-tabs`, and a header card on every tab.
- Everything that comes from the project (file names, labels, metadata,
  shared state) is inserted with `textContent`, never `innerHTML`.

---

## Deploying to Cloudflare (later)

The site is static. Build first: `site/dist/` is not committed.

```bash
npm run build
npm install --global cf && cf auth login
cf deploy --dry-run     # first run creates cloudflare.config.ts + wrangler.config.ts
# check wrangler.config.ts has   assetsDirectory: "site"
cf deploy
```

Name the Worker `ei-ext-segmentation-labeler` (shared) or
`ei-ext-segmentation-labeler-<user>` (personal). It becomes the hostname, and
the registration is tied to that origin. Check that the header is live:

```bash
curl -sI https://<worker>.qualcomm-iot.workers.dev/ | grep -i content-security-policy
```

Then register that URL like the dev one, using the production `workers.dev`
URL, not a preview URL.

Before you deploy the SAM assist, check the per-file size limit of Workers
static assets (about 25 MiB). SAM model weights may need splitting or another
host.

---

## Security notes

- The API key comes from Studio over `postMessage` (`REQUEST_API_KEY` →
  `set_api_key`). It is accepted only from the parent frame **and** the
  validated Studio origin. In standalone mode it is typed in by you.
- The key lives in memory only: no `localStorage`, no cookies, no URL, no logs.
- `studioHost` and `ingestionHost` are checked (`https://*.edgeimpulse.com`,
  or loopback only when the page itself is on loopback) **before** the key is
  sent anywhere.
- `IFRAME_HEIGHT` messages go only to the Studio origin, never `'*'`.
- `frame-ancestors` limits who can frame the extension. `Referrer-Policy:
  no-referrer` keeps URLs out of third-party requests.
- No secrets in the repo or the build. Shared state is visible to every user of
  the extension in the project, so nothing secret is stored there.

---

## Known limitations and things to verify

Some of these need a real Studio project to confirm:

- [ ] **Box count per sample.** Studio's limit on boxes per sample, and how
      the labeling UI copes with ~100–2,000 boxes. The extension warns above
      2,000.
- [ ] **Shared-state key count.** One `mask_<id>` key per sample. Check the
      limit on keys per installation for large datasets (thousands of images).
      If needed, bundle masks per session.
- [ ] **Project metadata.** That `updateProject({metadata})` keeps a long
      JSON string value and, with the key Studio gives an embedded extension,
      is allowed (if not, the class settings are saved in shared state only).
- [ ] **Editing a just-ingested sample.** The importer retries saving labels
      3 times (1 s, 2 s) in case a new sample isn't editable immediately.
- [ ] **Resizing.** That `deleteSample` and `disableSample` work with the
      extension's key, and that a deleted sample's id isn't reused.
- [ ] **CVAT and EXIF.** Whether CVAT exports masks for the EXIF-rotated
      image. The importer detects a swapped width/height and explains it.
- [ ] **Box coordinates in the learning block.** Whether the boxes the block
      receives are in original-image pixels or scaled to the impulse input
      size. The decoder works either way if you pass the matching
      `image_w`/`image_h` and the aspect ratio stays 4:3 (use *Squash* or keep
      the input 4:3).
- [ ] **`ignore` semantics.** Confirm the proposal above (loss weight 0;
      "uncertain" at inference).
- [ ] **WebGPU in the Studio iframe**, for the SAM assist.
- Studio's own labeling queue shows the run-boxes as many thin boxes. Edit
  masks in this extension, not in Studio's box editor. Small manual box
  edits there still decode correctly.
- The editor is tuned for mouse or trackpad. Touch works but isn't polished.

---

## Roadmap

1. **SAM assist** (button already in the toolbar, disabled): click-to-segment
   with Segment Anything running in the browser (ONNX Runtime Web, WebGPU,
   WASM fallback). Encoder embedding per image, decoder per click, result
   painted as the selected class.
2. **Custom learning block**: decode the run-boxes into masks, train a small
   segmentation CNN (e.g. MobileNetV2-based encoder with a light decoder,
   ~160×120 input) with `ignore` weighted out, and export TFLite int8 for the
   UNO Q.
3. **Results viewer**: show model predictions next to labels in the
   extension.
4. **UNO Q app**: USB camera, the model, and a web UI showing the raw frame
   next to the floor / obstacle / uncertain overlay.

## License

BSD-3-Clause-Clear. The Argon, Font Awesome and Open Sans assets in
`site/public/` carry their own licenses.
