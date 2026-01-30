Place the following audio files for TEN game BGM and SFX:

  bgm/bgm.mp3       - Looping background music (BGM)
  sfx/move.mp3      - Sound when piece moves (← / →)
  sfx/clear_ten.mp3 - Sound when TEN clear happens (once per chain step)
  sfx/gameover.mp3  - Sound when game over

If files are missing, the game will still run; audio play uses .catch() and
console.debug on failure so load/play errors do not break the UI.
