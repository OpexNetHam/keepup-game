# Keep-up game (MVP)

A Wooshi-style living-room game: prop your iPhone up as a camera, mirror it to your TV with AirPlay, and keep a ball in the air with your feet.

Runs entirely in Safari. Foot tracking uses Google's MediaPipe Pose Landmarker (bundled in `lib/` and `models/`, Apache 2.0).

## Pages

- `index.html`: the game.
- `tracking.html`: the foot tracking test from step 1.

Add `?debug` to show the tracked body, fps and floor line. Add `?mouse` to play on a computer with the mouse as one foot (no camera needed).

Tuning values (gravity, kick strength, hitbox sizes) are at the top of `game.js`.
