# FEAT-024 · Kestrel image optimization

Proposed 2026-11-15 SGT. Selected and implemented 2026-12-05 SGT (in review).
The paid check per vision brain (last acceptance item) has not been run; it needs
the owner's approval.
Source: [agent capability evaluation](../architecture/agent-capability-eval.md),
criteria 13 and 15.

## Problem

Chat uploads accept images up to 15 MB (`MAX_UPLOAD_BYTES` in
`agent/src/uploads.ts`). Vision brains receive the original file unchanged.
Anthropic's API accepts about 5 MB per image, so large screenshots or phone
photos are likely to fail on the Claude brains. This comes from code reading;
it has not been reproduced. History is rebuilt on every step of a turn, so
`imageBase64` reads and re-encodes the same full-size image on each step.

## Outcome

Every vision brain receives a right-sized copy of each image, prepared once.
The user's original stays on disk, unchanged.

## First release

- At upload, make one model copy: long edge at most about 1,600 px, recompressed
  (JPEG for photos; PNG kept for screenshots when it is smaller), stored 0600
  next to the original. The upload record keeps the original's size, the
  copy's size and the dimensions.
- Vision brains send the model copy. A copy that still exceeds the smallest
  configured provider limit is refused at upload with a clear message, not
  mid-turn.
- Prepare the copy once per upload, not per step. Existing uploads get a copy
  the first time they are used.
- Context accounting (`IMAGE_CONTEXT_TOKENS`) stays a conservative estimate.

## Acceptance

- A 12 MB, 6000×4000 fixture produces a copy under the provider limit with its
  aspect ratio preserved, and the original is byte-identical afterwards.
- A turn with several steps reads and encodes each image copy once.
- Mock brains for each vision transport (Anthropic, OpenAI-compatible,
  Responses) receive the copy, not the original.
- A small screenshot is not enlarged, and its text stays legible.
- One paid check per vision brain with a large image, within a stated cost
  cap and only with the owner's approval.

## Not in scope

Cropping, OCR, or image editing; changing what the user sees in the chat.

## Implementation notes (2026-12-05)

- `agent/src/uploads.ts` uses `sharp` (prebuilt libvips, no install script) to
  make the copy. Long edge 1,568 px, Claude's standard-tier size; the limit is
  5 MB of base64 (`MODEL_IMAGE_MAX_BASE64`), Anthropic's per-image limit on
  Bedrock and Google Cloud and the smallest of the configured providers.
- The copy is `.model.jpg` or `.model.png` beside the original (a leading dot,
  which upload names can't have). An image that already fits, upright and
  within the limit, is sent as it is, so small screenshots are never
  recompressed. EXIF orientation is applied; animated images send frame one.
- An image that can't be decoded, or whose copy would still exceed the limit,
  is refused at upload (`BAD_IMAGE` 415, `TOO_LARGE` 413).
- Encoded copies are kept in a 64 MB in-process cache keyed by file, size and
  modification time, so each turn step reuses the same string.
- The Claude Code brain still reads the original from its working folder; it
  resizes images itself.
