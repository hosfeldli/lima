# Image Studio

> Archived for history: Image Studio and Vector Studio were removed in Lima 6; their files stay on disk.

Open **More → Image Studio**, then choose a source on your Mac. Raster imports retain a working revision in the local runtime. Export opens a macOS save dialog. The source file remains in its existing location.

Existing workspace Studio tabs still resolve their original document and workspace-relative paths. The local raster workflow uses its own document namespace, so opening a local image never creates a workspace.

## Local editing foundation

The Swift runtime accepts single-image PNG, JPEG, and TIFF sources. It inspects dimensions, source format, color space, and pixel transparency. The editor supports exact crop and resize, rotation, transparent-margin trim, image masks, and color keying in CIELAB. Connected color keying starts at the perimeter, which keeps enclosed details with the same color. The original file stays at its existing path. An editable document holds immutable PNG revisions and a revision tree in the local Lima runtime.

Image Studio reads a reduced-size preview. Zoom controls interpret dimensions using the working image size. Comparison switches between the original and current revision. Exports use a separate filename. The runtime verifies the encoded format, dimensions, and transparency before publishing the file. JPEG composites transparency over white. Generated metadata such as EXIF location is excluded from exported files.

The tool surface is limited to the authenticated workspace. Relative paths can reference existing visible directories within that workspace. File access uses directory descriptors and rejects symlink traversal. Existing exports and originals cannot be overwritten. Inputs are limited to 32 MB, 12 megapixels, and 8,192 pixels per edge. Revision edits are serialized in the native runtime. Image Studio stays responsive while native processing runs. Opening an agent-created preview tab leaves the current browser tab selected.

## Tool contract

`image.open` accepts `path` and optional `show_in_workspace`. `image.inspect`, `image.sample_color`, and `image.history` return data for a document and revision. Mutations take `document_id`, `source_revision`, and an `idempotency_key`. The active revision must match the requested source revision. Identical retries return the existing result. A reused key with different parameters is rejected.

- `image.crop` accepts `x`, `y`, `width`, and `height` in `parameters`. Set `coordinate_space` to `normalized` for 0–1 coordinates. The origin is the image's top-left corner.
- `image.resize` accepts exact `width` and `height` and a `mode` of `contain`, `cover`, `stretch`, or `pad`.
- `image.color_key` accepts up to four `target_colors` in hex notation plus `tolerance`, `softness`, `connected_only`, and `invert`.
- `image.mask` accepts an image-sized mask at `parameters.path`, a `channel` of `luminance` or `alpha`, and optional `invert`.
- `image.undo`, `image.redo`, and `image.checkout` navigate revisions. Checkout takes `parameters.revision_id`.
- `image.export` and `image.convert` accept `output_name` with a matching extension and optional `parameters.format` and `parameters.quality`.

Browser calls include `workspace_id`. The workspace-bound MCP tools use underscore names such as `image_color_key` and take their scope from token authentication. Browser-only helpers receive no filesystem image tools.

## Vector and animation

`vector.trace` takes an exact raster document revision and produces SVG paths with stable IDs. Flat color, monochrome, and outline modes form closed contours around connected regions, including holes. Color count, resolution, and minimum region area control complexity. Tracing simplifies pixel detail and is most suitable for graphic artwork. The result reports a normalized RGBA difference and opaque coverage change against the source preview.

Vector Studio can open and export user-selected SVG files from the local Studio without creating a workspace. It opens solid-fill paths, simple SVG shapes, and transforms. The import parser rejects scripts, external resources, and unsupported features. Convert advanced SVG features such as gradients, embedded images, and unsupported path commands before importing. Agents can inspect and change individual paths, nodes, fills, strokes, transforms, groups, and stacking order. Export reparses the result and verifies that it renders with the same shape IDs. Vector and animation edits use immutable revisions with Undo and Redo.

Animation Studio supports up to 60 same-size frames, with individual durations, loop control, and a playback preview. Frames can come from workspace images, supported SVGs, or exact Studio revisions. `animation.tween` interpolates selected vector shapes between translation, rotation, and scale poses. Use `animation.export` for GIF or APNG and `animation.export_spritesheet` for PNG and frame-coordinate JSON. ImageIO reopens animated exports and verifies their format, dimensions, and frame count.

Model-backed reference edits, image inpainting, advanced SVG boolean geometry, mixed-media composition, and persistent character-reference profiles are outside these four delivered workflows.
