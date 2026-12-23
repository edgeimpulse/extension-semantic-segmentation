# Semantic segmentation on Edge Impulse with extensions

![Hallway camera frame next to the model's output, with walls marked red as obstacles and the floor clear](docs/images/hero.png)

A robot that only knows "there's a chair somewhere ahead" still bumps into the chair. To drive around it,
the robot needs to know which parts of the image are floor it can drive on, pixel by pixel. That's
semantic segmentation, and this repository builds it end to end: label masks in Edge Impulse Studio, train
a 251 KB model, and run it on an [Arduino UNO Q](https://docs.edgeimpulse.com/hardware/boards/arduino-uno-q)
with a USB camera.

| Component | What it is | Folder |
| --- | --- | --- |
| **Segmentation Labeler** | A Studio extension: define your classes, paint pixel masks, upload photos and import CVAT, COCO or PNG masks | [`labeler-extension/`](labeler-extension/README.md) |
| **Semantic segmentation learning block** | A custom learning block: trains a small MobileNetV2 + LR-ASPP network from those masks and exports it in the FOMO layout, so Studio can deploy it | [`learning-block/`](learning-block/README.md) |
| **Segmentation Viewer** | An Arduino App Lab app for the UNO Q: the camera image next to the predicted mask, live in the browser, plus an upload app to try the model on a laptop | [`unoq-app/`](unoq-app/README.md) |

```
 photos / CVAT / COCO / PNG masks
            │
            ▼
 ┌──────────────────────┐  run-boxes on a   ┌──────────────────────┐  int8 .tflite  ┌──────────────────────┐
 │ Segmentation Labeler │─ 160×120 grid, ──▶│ Learning block       │───────────────▶│ Segmentation Viewer  │
 │ (Studio extension)   │  one label/class  │ (trains in Studio)   │                │ (UNO Q + USB camera) │
 └──────────────────────┘                   └──────────────────────┘                └──────────────────────┘
```

With 39 labeled hallway images, the int8 model reached a mean IoU of 97.1% on its validation set and
predicted only 1.2% of obstacle cells as floor. Those are 8 validation images from the same rooms as the
training images, so treat them as a sign that the pipeline works, not as a measure of how it does in a new room.

## What semantic segmentation is

Computer vision models answer different questions about an image:

- **Image classification** gives one label for the whole frame: "hallway".
- **Object detection** gives a box or a point per object: "door at x = 160, y = 80".
  [FOMO](https://docs.edgeimpulse.com/studio/projects/learning-blocks/blocks/object-detection/fomo) and
  [YOLO-Pro](https://docs.edgeimpulse.com/studio/projects/learning-blocks/blocks/object-detection/yolo-pro)
  are object detection models.
- **Semantic segmentation** gives a class for every pixel (or every small cell): "these pixels are floor,
  these are obstacle".

For obstacle avoidance, the third answer is the useful one. A robot doesn't need to know that something is
a chair, a wall or a cable. It needs to know where the free floor ends. Segmentation also handles things
detection struggles with: a wall has no clear "object" box, and a long cable is a thin line, not a blob.

The network here is a pre-trained MobileNetV2 encoder (width 0.35) followed by a light LR-ASPP decoder,
about 135,000 parameters in total. For a 320 × 320 input it outputs a 40 × 40 grid: each cell covers
8 × 8 pixels and holds a probability per class. It's scored with **intersection over union (IoU)**, per
class: the overlap between the predicted and labeled areas divided by their union.

The classes aren't fixed. Floor / obstacle / ignore is the default for a robot. The extension has
templates for street scenes and basketball, and takes any list of 2 to 32 classes.

## Why it works in Edge Impulse

Studio has no built-in segmentation learning block or mask labeling tool. Three pieces make it possible:

1. **Studio extensions.** An extension is a web app that runs inside Studio with access to your project.
   The Segmentation Labeler adds a paint-style mask editor next to your data, plus importers for masks made
   in CVAT, COCO or as PNG files.
2. **Custom learning blocks.** A
   [custom learning block](https://docs.edgeimpulse.com/studio/organizations/custom-blocks/custom-learning-blocks)
   is a Docker container with your own training code. Studio hands it the images and labels, runs it on
   its training infrastructure and stores the models it writes.
3. **FOMO is a segmentation model in disguise.** FOMO already predicts a class for every cell of a grid at
   1/8 of the input, then reduces the grid to object centroids. The learning block produces exactly that
   output shape, `1 × H/8 × W/8 × (1 + classes)`. Studio, the Edge Impulse SDK and deployment treat it as
   a FOMO model, while you can still read the full mask on the device.

### How a mask travels through Studio

A learning block only receives images and bounding boxes: no metadata, no network access. So the extension
stores the mask *as* bounding boxes:

1. It reduces the mask to a 160 × 120 grid (one cell per 4 × 4 pixels of a 640 × 480 image).
2. It splits each grid row into runs of the same class.
3. Every run that isn't the default class (`floor`) becomes one bounding box, one cell high, labeled with
   its class (`obstacle`, `ignore`, …).

Any cell not covered by a box is the default class. The learning block decodes the boxes back into the grid
with the same rule, so the mask arrives intact. This is why the project uses the **Bounding boxes**
labeling method, even though no one draws a box by hand. The classes are the project's labels, read at
training time, so adding or renaming a class in the extension needs no change to the block, only a retrain.

## Screenshots

The labeler screenshots show the extension running against a mocked Studio API, with real hallway frames
and masks taken from the trained model.

**Overview.** Labeling progress, the class list and every sample with its status.

![Overview tab: progress metrics, class list and the sample table](docs/images/labeler-overview.png)

**Label.** Paint with the brush, eraser, rectangle or fill tools. Number keys pick a class, and
*Rest → floor* fills every unlabeled pixel. *Save & next* writes the run-boxes and opens the next sample in
the queue.

![Label tab: a hallway frame with the floor painted green and the walls red](docs/images/labeler-label.png)

**Classes.** The classes, their colours and the label grid. The *Learning block settings* card shows the
values to copy into the block's advanced parameters, as a ready-made command line.

![Classes tab: class table, label grid and the learning block settings card](docs/images/labeler-classes.png)

**Upload & import.** Phone or robot photos are turned upright, centre-cropped and resized to 640 × 480,
like the robot camera. Masks made in CVAT, COCO tools or as PNGs are imported with the same crop.

![Upload and import tab](docs/images/labeler-upload.png)

**Model output.** `learning-block/scripts/visualize.py` draws the int8 model's mask next to the input, one
square per output cell.

![A hallway frame next to the model's predicted mask](docs/images/model-output.png)

## What you'll need

- An Edge Impulse **Enterprise** organization: custom learning blocks and organization extensions need it.
- An Arduino UNO Q and a USB camera.
- On your computer: [Node.js](https://nodejs.org/) 22 or newer, [Docker](https://www.docker.com/),
  Python 3.11 and the [Edge Impulse CLI](https://docs.edgeimpulse.com/tools/clis/edge-impulse-cli)
  (`npm install -g edge-impulse-cli`).
- 40 or more photos from the robot's camera height. 40 is enough to see it work. Plan on 100 to 200 photos
  from different rooms and lighting for a robot you trust.

```bash
git clone https://github.com/mpous/extension-semantic-segmentation.git
cd extension-semantic-segmentation
```

## Step 1: Create the project and collect images

1. In your Enterprise organization, create a new project.
2. Go to **Dashboard → Project info → Labeling method** and choose **Bounding boxes (object detection)**.
   The extension also offers to switch it for you.
3. Collect photos from the camera's real mounting height and angle. Phone photos work too, if they're taken
   from the same height. Include what the robot will actually meet: walls, doors, furniture legs, cables,
   rugs, thresholds.

## Step 2: Add the labeler extension and label masks

1. Start the extension:

   ```bash
   cd labeler-extension
   npm install
   npm run check      # typecheck, unit tests, production build
   npm run dev        # serves http://localhost:8080/
   ```

2. In your organization, open **Extensions** and add one with the URL `http://localhost:8080/`, location
   `project`, API key role `admin` and auth method `api_key_via_postmessage`. For a team, host the built
   `site/` folder on HTTPS and register that URL instead.
3. In the project, enable the extension and open it from the left navigation. Studio asks you to grant it
   access.
4. On the **Classes** tab, keep the robot classes or pick a template.
5. Upload your photos (or import existing masks), then paint each image. Mark everything the robot must
   avoid as `obstacle`. Use `ignore` for pixels that shouldn't count, such as motion blur, glare or the
   robot's own bumper. Floor is the default, so you only paint what *isn't* floor.

You can also open the extension standalone with a project API key. The
[extension README](labeler-extension/README.md#quick-start-run-it-locally-step-by-step) covers both modes.

## Step 3: Push the custom learning block

```bash
cd learning-block
edge-impulse-blocks init      # pick your organization, "Machine learning block"
edge-impulse-blocks push
```

The push builds the Docker image with the MobileNetV2 ImageNet weights inside, because Studio runs learning
blocks without network access. `init` writes `.ei-block-config` (not committed), so later pushes update
the same block.

## Step 4: Design the impulse

Go to **Impulse design → Create impulse**:

1. **Image data:** 320 × 320, resize mode **Squash**. Keep the input square: Studio's live classification
   and model testing only accept square inputs for FOMO-style models. Use Squash because the labels cover
   the whole frame, and a crop would cut them.
2. **Processing block:** **Image**.
3. **Learning block:** the semantic segmentation block you pushed.
4. Click **Save impulse**, open **Image**, set the colour depth to **RGB**, then **Save parameters** and
   **Generate features**. The Feature explorer should show one dot per labeled image.

## Step 5: Train

These settings worked well for 39 images:

| Setting | Value | Why |
| --- | --- | --- |
| Number of training cycles | 120 | Validation loss stopped improving around epoch 100 |
| Learning rate | 0.001 | Decays on a cosine schedule |
| Batch size | 8 | More updates per epoch on a small dataset |
| Backbone width | 0.35 | The fastest option on the UNO Q CPU |
| Class threshold per cell | 0.25 | A cell is trained as a class when a quarter of it has that class |
| Foreground loss weight | 2.0 | Missing an obstacle costs more than a false alarm |
| Data augmentation | On | Flips, zoom crops, lighting and noise |

Under the advanced settings, set **Background class name**, **Ignore label** and the **label grid** to the
values on the extension's *Learning block settings* card. With more images, raise the training cycles to
150 to 200. See [Parameters](learning-block/README.md#parameters) for the full list.

## Step 6: Read the results

Studio reports a FOMO F1 score and confusion matrix for this block. **Ignore them.** Studio compares a few
merged detections against the hundreds of thin run-boxes the mask is stored as, so the F1 score stays near
zero even when the mask is right. For the same reason, **Live classification** and **Model testing** draw
one merged box with a dot in its centre instead of the mask.

The real results are at the end of the training log, for the float and the int8 model: IoU per class, mean
IoU, foreground recall and the share of objects predicted as background. `metrics.json`, in the training
job's custom data, adds a confusion matrix and per-sample results, worst first. See
[Metrics](learning-block/README.md#metrics).

To see the masks, download `model_quantized_int8_io.tflite` from the project **Dashboard** and run the
visualizer on a folder of photos:

```bash
cd learning-block
python3.11 -m venv .venv && .venv/bin/pip install -r requirements.txt
.venv/bin/python scripts/visualize.py model_quantized_int8_io.tflite photos/ --out out/vis --metrics metrics.json
```

Eight validation images from the same rooms say little about a room the robot has never seen. Collect
images from new places, put about 20% of them in the test set, and look at the masks.

## Step 7: Deploy to the Arduino UNO Q

The Edge Impulse deployment (`.eim`, the App Lab object detection brick) runs the model as is, but merges
neighbouring cells into boxes, so you get "obstacle between x = 0 and x = 320", not the mask. To get the
full mask, the [Segmentation Viewer](unoq-app/README.md) runs the int8 `.tflite` with
[LiteRT](https://ai.google.dev/edge/litert) and reads the output tensor directly:

1. Copy `model_quantized_int8_io.tflite` and `metrics.json` (for the class names) into `unoq-app/models/`.
2. Copy the app to the board and start it:

   ```bash
   scp -r unoq-app arduino@<board>.local:/home/arduino/ArduinoApps/semantic-viewer-UNO-Q
   ssh arduino@<board>.local arduino-app-cli app start user:semantic-viewer-UNO-Q
   ```

3. Open `http://<board>.local:7000`. You see the camera image next to the mask, the inference time, the
   share of each class, and the free floor in the left, centre and right of the area in front of the robot.
   That last readout is what an obstacle-avoidance loop would use: drive forward while the centre is clear,
   turn toward the side with more free floor, and stop when all three are blocked.

No board yet? `unoq-app/upload/app.py` runs the same segmenter on image files in your browser. See
[Upload app](unoq-app/README.md#upload-app-no-camera-or-board-needed).

## Troubleshooting

- **Fewer samples in training than in your dataset.** The log's `N training samples` is lower than
  expected, or the Feature explorer shows only a few dots. When labels change through the API, as the
  extension does, Studio can reuse old features. Change the Image block's colour depth, **Save parameters**
  and **Generate features**, then change it back and generate again.
- **"Only square input is supported".** Live classification needs a square impulse input. Set **Image
  data** to 320 × 320 (or 256 × 256), regenerate features and retrain.
- **F1 near 0% in Studio.** Expected for this block. Read the validation lines in the training log instead.
- **`Library not loaded: @rpath/libpywrap_litert_common.dylib`** when running the upload app on macOS with
  Python 3.9. Install `ai-edge-litert==1.2.0`.

## Repository layout

```
extension-semantic-segmentation/
├── README.md               this file
├── docs/images/            hero image and screenshots
├── labeler-extension/      Studio extension (TypeScript, esbuild, vitest)
│   ├── src/                pages, mask editor, importers, Studio API wrapper
│   ├── site/               static site served to Studio
│   ├── test/               unit tests
│   └── server.js           dev server with the frame-ancestors header
├── learning-block/         custom learning block (Python, TensorFlow)
│   ├── train.py            entry point Studio runs
│   ├── seg/                decoder, targets, model, losses, metrics, export
│   ├── scripts/            visualize.py, check_samples.py, fetch_weights.py
│   ├── tests/              decoder tests against masks encoded by the extension
│   ├── parameters.json     the block's Studio parameters
│   └── Dockerfile
└── unoq-app/               Arduino App Lab app (Python, web_ui brick)
    ├── app.yaml
    ├── python/             camera → LiteRT → mask, readouts
    ├── assets/             web page
    ├── models/             put the .tflite (and metrics.json or labels.txt) here
    └── upload/             Flask app to try the model on image files
```

The extension and the block share one contract: the run-box format and the grid size. The block's tests
check its decoder against masks encoded by the extension (`learning-block/tests/fixtures/runboxes.json`).
If you change how masks are encoded, regenerate that file and run both test suites.

## Limitations

- The block can't read the extension's grid or default class: keep its advanced parameters in sync with the
  Classes tab.
- Squash resize only, and input sizes that are multiples of 16.
- See also the extension's [known limitations](labeler-extension/README.md#known-limitations-and-things-to-verify)
  and the block's [limitations](learning-block/README.md#limitations).

## License

- `learning-block/`: BSD 3-Clause, see [`learning-block/LICENSE`](learning-block/LICENSE).
- `labeler-extension/`: BSD-3-Clause-Clear (declared in `package.json`). The Argon, Font Awesome and Open
  Sans assets in `site/public/` carry their own licenses.
- `unoq-app/`: no license declared yet.
