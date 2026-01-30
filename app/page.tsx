"use client";

import { useState, useEffect, useCallback, useRef } from "react";

type GameStatus = "idle" | "running" | "gameover";
type Level = "学生" | "数学者" | "暗算電卓者" | "スパコン人間";
type DebugMode = "OFF" | "A" | "B" | "C";
type Lang = "en" | "jp";

const LEVELS: Level[] = ["学生", "数学者", "暗算電卓者", "スパコン人間"];
const LEVEL_LABELS: Record<Level, string> = {
  "学生": "Student",
  "数学者": "Mathematician",
  "暗算電卓者": "Mental Calculator",
  "スパコン人間": "Supercomputer",
};

const UI_TEXT: Record<Lang, { desc1: string; desc2: string; desc3: string; controls: string; levelLabels: Record<Level, string> }> = {
  en: {
    desc1: "Numbers fall one by one.",
    desc2: "Line them up to make TEN.",
    desc3: "When TEN is made, the bubbles disappear.",
    controls: "Controls ← → Move · ↓ Drop faster · Space Drop instantly",
    levelLabels: LEVEL_LABELS,
  },
  jp: {
    desc1: "数字がひとつずつ落ちてきます。",
    desc2: "横か縦に並べて、合計を10にしてください。",
    desc3: "10が完成すると、その列は消えます。",
    controls: "操作：← → 移動 / ↓ 高速落下 / Space 即落下",
    levelLabels: { "学生": "学生", "数学者": "数学者", "暗算電卓者": "暗算電卓者", "スパコン人間": "スパコン人間" },
  },
};

// Board sizing: 10×12, fits in 100vh; desktop target 40–44px cells; responsive min cell 30px
const BOARD_COLS = 10;
const BOARD_ROWS = 12;
const CELL_PX = 42;
const BOARD_W = CELL_PX * BOARD_COLS;
const BOARD_H = CELL_PX * BOARD_ROWS;
// Reserve space so whole screen fits in 100vh without vertical scroll
const BOARD_MAX_HEIGHT = "calc(100vh - 300px)";

const HIGH_SCORE_KEY = "ten_high_score";
const AUDIO_BGM_KEY = "ten_bgm_enabled";
const AUDIO_SFX_KEY = "ten_sfx_enabled";
const BGM_BASE_VOLUME = 0.22;
const SFX_MOVE_VOLUME = 0.6;
const SFX_CLEAR_VOLUME = 0.8;
const SFX_GAMEOVER_VOLUME = 0.8;

// Level base fall intervals (ms); 学生/数学者 accelerate after 90s
const LEVEL_BASE_MS: Record<Level, number> = {
  "学生": 800,
  "数学者": 500,
  "暗算電卓者": 320,
  "スパコン人間": 200,
};
const LEVEL_ACCEL_MS: Record<Level, number> = {
  "学生": 650,
  "数学者": 420,
  "暗算電卓者": 320,
  "スパコン人間": 200,
};
const ACCEL_AFTER_MS = 90_000;

function getFallIntervalMs(
  level: Level,
  elapsedMs: number,
  isSoftDropping: boolean
): number {
  let base =
    elapsedMs >= ACCEL_AFTER_MS ? LEVEL_ACCEL_MS[level]! : LEVEL_BASE_MS[level]!;
  if (isSoftDropping) base = Math.max(50, Math.floor(base / 4));
  return base;
}

// ----- Pure helpers (deterministic, testable) -----

function rand1to9(): number {
  return Math.floor(Math.random() * 9) + 1;
}

function cloneGrid(grid: (number | null)[][]): (number | null)[][] {
  return grid.map((row) => [...row]);
}

function inBounds(row: number, col: number): boolean {
  return row >= 0 && row < BOARD_ROWS && col >= 0 && col < BOARD_COLS;
}

/** Returns Set of "r,c" keys for cells to clear (sum === 10, contiguous segments). */
function findTenMatches(grid: (number | null)[][]): Set<string> {
  const R = BOARD_ROWS;
  const C = BOARD_COLS;
  const clearSet = new Set<string>();

  // Horizontal: top → bottom, left → right
  for (let r = 0; r < R; r++) {
    let c = 0;
    while (c < C) {
      if (grid[r][c] === null) {
        c++;
        continue;
      }
      const start = c;
      while (c < C && grid[r][c] !== null) c++;
      const end = c;
      for (let i = start; i < end; i++) {
        let sum = 0;
        for (let j = i; j < end; j++) {
          sum += grid[r][j]!;
          if (sum === 10) {
            for (let k = i; k <= j; k++) clearSet.add(`${r},${k}`);
          }
        }
      }
    }
  }

  // Vertical: left → right, top → bottom
  for (let col = 0; col < C; col++) {
    let r = 0;
    while (r < R) {
      if (grid[r][col] === null) {
        r++;
        continue;
      }
      const start = r;
      while (r < R && grid[r][col] !== null) r++;
      const end = r;
      for (let i = start; i < end; i++) {
        let sum = 0;
        for (let j = i; j < end; j++) {
          sum += grid[j][col]!;
          if (sum === 10) {
            for (let k = i; k <= j; k++) clearSet.add(`${k},${col}`);
          }
        }
      }
    }
  }

  return clearSet;
}

function applyClear(
  grid: (number | null)[][],
  clearSet: Set<string>
): (number | null)[][] {
  const next = cloneGrid(grid);
  Array.from(clearSet).forEach((key) => {
    const [r, c] = key.split(",").map(Number);
    next[r][c] = null;
  });
  return next;
}

function applyGravity(grid: (number | null)[][]): (number | null)[][] {
  const R = BOARD_ROWS;
  const C = BOARD_COLS;
  const next = cloneGrid(grid);
  for (let col = 0; col < C; col++) {
    const values: number[] = [];
    for (let r = 0; r < R; r++) {
      const v = grid[r][col];
      if (v !== null) values.push(v);
    }
    const numNulls = R - values.length;
    for (let r = 0; r < R; r++) {
      next[r][col] = r < numNulls ? null : values[r - numNulls] ?? null;
    }
  }
  return next;
}

/** After lock: clear → gravity loop until no matches; returns final grid, gained score, chain count. */
function resolveAfterLock(
  grid: (number | null)[][],
  _baseScore: number
): { grid: (number | null)[][]; gainedScore: number; chainCount: number } {
  let g = cloneGrid(grid);
  let gained = 0;
  let chainMultiplier = 1;
  while (true) {
    const clearSet = findTenMatches(g);
    if (clearSet.size === 0) break;
    const clearedCount = clearSet.size;
    gained += 10 * clearedCount * chainMultiplier;
    g = applyGravity(applyClear(g, clearSet));
    chainMultiplier += 1;
  }
  return {
    grid: g,
    gainedScore: gained,
    chainCount: chainMultiplier - 1,
  };
}

function createEmptyGrid(): (number | null)[][] {
  return Array.from({ length: BOARD_ROWS }, () =>
    Array.from({ length: BOARD_COLS }, () => null)
  );
}

// ----- Debug grids (deterministic, sparse, for testing clear/gravity/chain) -----

/** Debug A: single horizontal TEN (e.g. 3+3+4). One clear step. */
function makeDebugGridA(): (number | null)[][] {
  const g = createEmptyGrid();
  g[2][1] = 3;
  g[2][2] = 3;
  g[2][3] = 4;
  return g;
}

/** Debug B: single vertical TEN (e.g. 1+2+3+4). One clear step. */
function makeDebugGridB(): (number | null)[][] {
  const g = createEmptyGrid();
  g[0][2] = 1;
  g[1][2] = 2;
  g[2][2] = 3;
  g[3][2] = 4;
  return g;
}

/** Debug C: chain. Row 4 horizontal 3+3+4; col 0 has 1,2,3,4 above. After first clear + gravity, col 0 vertical 1+2+3+4 = 10 (chain step 2). */
function makeDebugGridC(): (number | null)[][] {
  const g = createEmptyGrid();
  g[0][0] = 1;
  g[1][0] = 2;
  g[2][0] = 3;
  g[3][0] = 4;
  g[4][0] = 3;
  g[4][1] = 3;
  g[4][2] = 4;
  return g;
}

export default function Home() {
  const [gameStatus, setGameStatus] = useState<GameStatus>("idle");
  const [selectedLevel, setSelectedLevel] = useState<Level>("学生");
  const [score, setScore] = useState(0);
  const [highScore, setHighScore] = useState(0);
  const [boardFocused, setBoardFocused] = useState(false);
  const [grid, setGrid] = useState<(number | null)[][]>(() => createEmptyGrid());
  const [active, setActive] = useState<{ value: number; row: number; col: number } | null>(null);
  const [next, setNext] = useState<number | null>(null);
  const [chainCount, setChainCount] = useState(0);
  const [debugMode, setDebugMode] = useState<DebugMode>("OFF");
  const [elapsedMs, setElapsedMs] = useState(0);
  const [isSoftDropping, setIsSoftDropping] = useState(false);
  const [bgmOn, setBgmOn] = useState(true);
  const [sfxOn, setSfxOn] = useState(true);
  const [lang, setLang] = useState<Lang>("en");

  const isRunning = gameStatus === "running";
  const spawnCol = Math.floor(BOARD_COLS / 2);
  const spawnRow = 0;

  // Refs so fall interval always has latest state (no stale closure)
  const gridRef = useRef(grid);
  const activeRef = useRef(active);
  const scoreRef = useRef(score);
  const nextRef = useRef(next);
  const highScoreRef = useRef(highScore);
  const elapsedRef = useRef(elapsedMs);
  const boardRef = useRef<HTMLDivElement | null>(null);
  const bgmOnRef = useRef(bgmOn);
  const sfxOnRef = useRef(sfxOn);
  const bgmRef = useRef<HTMLAudioElement | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const moveBufferRef = useRef<AudioBuffer | null>(null);
  const moveGainRef = useRef<GainNode | null>(null);
  const audioReadyRef = useRef(false);
  const sfxBuffersRef = useRef<{ clear_ten?: AudioBuffer; gameover?: AudioBuffer }>({});
  const prevGameStatusRef = useRef<GameStatus>(gameStatus);
  gridRef.current = grid;
  activeRef.current = active;
  scoreRef.current = score;
  nextRef.current = next;
  highScoreRef.current = highScore;
  elapsedRef.current = elapsedMs;
  bgmOnRef.current = bgmOn;
  sfxOnRef.current = sfxOn;

  // Set first random "next" after mount (SSR-safe; avoids hydration mismatch)
  useEffect(() => {
    setNext(rand1to9());
  }, []);

  // Load high score from localStorage on mount
  useEffect(() => {
    try {
      const stored = localStorage.getItem(HIGH_SCORE_KEY);
      if (stored != null) {
        const n = parseInt(stored, 10);
        if (!Number.isNaN(n)) setHighScore(n);
      }
    } catch {
      // ignore
    }
  }, []);

  // Load audio preferences from localStorage on mount (default ON; hydration-safe)
  useEffect(() => {
    try {
      const bgm = localStorage.getItem(AUDIO_BGM_KEY);
      if (bgm === "false") setBgmOn(false);
      const sfx = localStorage.getItem(AUDIO_SFX_KEY);
      if (sfx === "false") setSfxOn(false);
    } catch {
      // ignore
    }
  }, []);

  // Persist high score when it changes
  useEffect(() => {
    try {
      localStorage.setItem(HIGH_SCORE_KEY, String(highScore));
    } catch {
      // ignore
    }
  }, [highScore]);

  // Persist audio preferences when they change
  useEffect(() => {
    try {
      localStorage.setItem(AUDIO_BGM_KEY, String(bgmOn));
      localStorage.setItem(AUDIO_SFX_KEY, String(sfxOn));
    } catch {
      // ignore
    }
  }, [bgmOn, sfxOn]);

  // Create BGM element once after mount (SSR-safe). SFX use Web Audio (init on gesture).
  useEffect(() => {
    const bgm = new Audio("/audio/bgm/bgm.mp3");
    bgm.loop = true;
    bgm.muted = false;
    bgm.preload = "auto";
    bgm.volume = BGM_BASE_VOLUME;
    bgm.load();
    bgmRef.current = bgm;
    return () => {
      bgm.pause();
    };
  }, []);

  const getOrCreateAudioContext = useCallback((): AudioContext | null => {
    if (typeof window === "undefined") return null;
    if (audioCtxRef.current) return audioCtxRef.current;
    const Ctx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!Ctx) return null;
    audioCtxRef.current = new Ctx();
    return audioCtxRef.current;
  }, []);

  const initMoveSfxWebAudio = useCallback(async () => {
    const ctx = getOrCreateAudioContext();
    if (!ctx) return;
    try {
      if (ctx.state === "suspended") await ctx.resume();
    } catch {
      return;
    }
    if (!moveGainRef.current) {
      const gain = ctx.createGain();
      gain.gain.value = 0.6;
      gain.connect(ctx.destination);
      moveGainRef.current = gain;
    }
    if (!moveBufferRef.current) {
      try {
        const res = await fetch("/audio/sfx/move.wav");
        if (!res.ok) return;
        const arr = await res.arrayBuffer();
        const buffer = await ctx.decodeAudioData(arr);
        moveBufferRef.current = buffer;
      } catch {
        return;
      }
    }
    const gain = moveGainRef.current;
    const buf = moveBufferRef.current;
    if (gain && buf) {
      const warm = ctx.createBufferSource();
      warm.buffer = buf;
      warm.connect(gain);
      const prevGain = gain.gain.value;
      gain.gain.value = 0;
      warm.start(0);
      warm.stop(ctx.currentTime + 0.01);
      gain.gain.value = prevGain;
    }
    audioReadyRef.current = true;
  }, [getOrCreateAudioContext]);

  const playMoveWebAudio = useCallback(() => {
    if (!sfxOnRef.current || !audioReadyRef.current) return;
    const ctx = audioCtxRef.current;
    if (!ctx || !moveBufferRef.current || !moveGainRef.current) return;
    if (ctx.state === "suspended") {
      ctx.resume().catch(() => {});
    }
    try {
      const src = ctx.createBufferSource();
      src.buffer = moveBufferRef.current;
      src.connect(moveGainRef.current);
      src.start(0);
    } catch {
      // ignore
    }
  }, []);

  const initSfxEngine = useCallback(async () => {
    const ctx = getOrCreateAudioContext();
    if (!ctx) return;
    try {
      if (ctx.state === "suspended") await ctx.resume();
    } catch {
      return;
    }
    const files: ("clear_ten" | "gameover")[] = ["clear_ten", "gameover"];
    for (const name of files) {
      if (sfxBuffersRef.current[name]) continue;
      try {
        const res = await fetch(`/audio/sfx/${name}.mp3`);
        if (!res.ok) continue;
        const arr = await res.arrayBuffer();
        const buf = await ctx.decodeAudioData(arr);
        sfxBuffersRef.current[name] = buf;
      } catch {
        // ignore per-file
      }
    }
  }, [getOrCreateAudioContext]);

  const tryPlay = useCallback(async (a: HTMLAudioElement | null | undefined) => {
    if (!a) return;
    try {
      await a.play();
    } catch {
      // ignore (e.g. autoplay policy)
    }
  }, []);
  type SfxName = "clear_ten" | "gameover";
  const playSfx = useCallback((name: SfxName) => {
    if (!sfxOnRef.current) return;
    const ctx = audioCtxRef.current;
    if (!ctx) return;
    const buffer = sfxBuffersRef.current[name];
    if (!buffer) return;
    try {
      const src = ctx.createBufferSource();
      src.buffer = buffer;
      src.connect(ctx.destination);
      src.start(0);
    } catch {
      // ignore
    }
  }, []);
  const startBgm = useCallback(() => {
    if (!bgmOnRef.current) return;
    const a = bgmRef.current;
    if (!a) return;
    a.volume = BGM_BASE_VOLUME;
    a.loop = true;
    a.muted = false;
    void tryPlay(a);
  }, [tryPlay]);
  const stopBgm = useCallback(() => {
    const a = bgmRef.current;
    if (!a) return;
    a.pause();
    a.currentTime = 0;
  }, []);

  const handleStart = useCallback(async () => {
    if (gameStatus !== "idle" && gameStatus !== "gameover") return;
    if (sfxOnRef.current) {
      await initMoveSfxWebAudio().catch(() => {});
      await initSfxEngine();
    }
    const empty = createEmptyGrid();
    setGrid(empty);
    setScore(0);
    setChainCount(0);
    setElapsedMs(0);
    setDebugMode("OFF");
    const newNext = rand1to9();
    setNext(newNext);
    if (empty[spawnRow][spawnCol] !== null) {
      setGameStatus("gameover");
      setActive(null);
      return;
    }
    setActive({ value: newNext, row: spawnRow, col: spawnCol });
    setNext(rand1to9());
    setGameStatus("running");
    requestAnimationFrame(() => {
      startBgm();
      boardRef.current?.focus();
    });
  }, [gameStatus, startBgm, initSfxEngine, initMoveSfxWebAudio]);

  /** Lock piece at (row, col) with value; resolve; spawn next. Used by fall tick and hard drop. */
  const performLock = useCallback(
    (row: number, col: number, value: number) => {
      const g = gridRef.current;
      if (!inBounds(row, col) || g[row][col] !== null) {
        setGameStatus("gameover");
        setActive(null);
        return;
      }
      const nextGrid = cloneGrid(g);
      nextGrid[row][col] = value;
      const { grid: afterGrid, gainedScore, chainCount: chains } = resolveAfterLock(
        nextGrid,
        scoreRef.current
      );
      for (let i = 0; i < chains; i++) playSfx("clear_ten");
      const newScore = scoreRef.current + gainedScore;
      setGrid(afterGrid);
      setScore(newScore);
      setChainCount(chains);
      if (newScore > highScoreRef.current) setHighScore(newScore);
      setActive(null);
      const nextVal = nextRef.current ?? rand1to9();
      setNext(rand1to9());
      if (afterGrid[spawnRow][spawnCol] !== null) {
        setGameStatus("gameover");
        return;
      }
      setActive({ value: nextVal, row: spawnRow, col: spawnCol });
    },
    [playSfx]
  );

  const handleReset = useCallback(() => {
    stopBgm();
    setGameStatus("idle");
    setGrid(createEmptyGrid());
    setActive(null);
    setScore(0);
    setChainCount(0);
    setElapsedMs(0);
    setDebugMode("OFF");
    setNext(rand1to9());
  }, [stopBgm]);

  // gameover: stop BGM and play gameover SFX once on transition
  useEffect(() => {
    if (gameStatus === "gameover" && prevGameStatusRef.current !== "gameover") {
      stopBgm();
      playSfx("gameover");
    }
    prevGameStatusRef.current = gameStatus;
  }, [gameStatus, stopBgm, playSfx]);

  // Tab visibility: when hidden stop BGM; visible => do not auto-resume. When returning set idle.
  const wasHiddenRef = useRef(false);
  useEffect(() => {
    const onVisibility = () => {
      if (document.visibilityState === "hidden") {
        wasHiddenRef.current = true;
        stopBgm();
      }
      if (document.visibilityState === "visible" && wasHiddenRef.current) {
        wasHiddenRef.current = false;
        setGameStatus("idle");
      }
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => document.removeEventListener("visibilitychange", onVisibility);
  }, [stopBgm]);

  // Fall tick: only when running; elapsed advances only when tab visible
  const lastFallTimeRef = useRef(0);
  useEffect(() => {
    if (gameStatus !== "running") return;
    lastFallTimeRef.current = Date.now();
    const TICK_MS = 50;
    const id = setInterval(() => {
      if (document.visibilityState === "hidden") {
        lastFallTimeRef.current = Date.now();
        return;
      }
      const now = Date.now();
      const level = selectedLevel;
      const elapsed = elapsedRef.current;
      const softDrop = isSoftDropping;
      const intervalMs = getFallIntervalMs(level, elapsed, softDrop);
      if (now - lastFallTimeRef.current < intervalMs) return;
      const delta = now - lastFallTimeRef.current;
      lastFallTimeRef.current = now;
      elapsedRef.current += delta;
      setElapsedMs((e) => e + delta);

      const a = activeRef.current;
      const g = gridRef.current;
      if (a === null) return;
      const nextRow = a.row + 1;
      if (nextRow >= BOARD_ROWS || g[nextRow][a.col] !== null) {
        performLock(a.row, a.col, a.value);
        return;
      }
      setActive({ ...a, row: nextRow });
    }, TICK_MS);
    return () => clearInterval(id);
  }, [gameStatus, boardFocused, selectedLevel, isSoftDropping, performLock]);

  /** DEBUG: run resolve on current grid without placing a piece (Shift+Enter). */
  const handleResolveNow = useCallback(() => {
    const { grid: afterGrid, gainedScore, chainCount: chains } = resolveAfterLock(grid, score);
    for (let i = 0; i < chains; i++) playSfx("clear_ten");
    const newScore = score + gainedScore;
    setGrid(afterGrid);
    setScore(newScore);
    setChainCount(chains);
    if (newScore > highScore) setHighScore(newScore);
  }, [grid, score, highScore, playSfx]);

  // Keyboard: only when board has focus and game is running
  // Space = hard drop then lock; Arrow L/R = move; ArrowDown = soft drop; 1/2/3/0 = debug; Shift+Enter = resolve now
  useEffect(() => {
    if (!boardFocused || gameStatus !== "running") return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.code === "Space") {
        e.preventDefault();
        const a = activeRef.current;
        if (a === null) return;
        let dropRow = a.row;
        const g = gridRef.current;
        while (
          dropRow + 1 < BOARD_ROWS &&
          g[dropRow + 1][a.col] === null
        ) {
          dropRow += 1;
        }
        playMoveWebAudio();
        performLock(dropRow, a.col, a.value);
        return;
      }
      if (e.code === "ArrowLeft") {
        e.preventDefault();
        const a = activeRef.current;
        if (a === null) return;
        const newCol = a.col - 1;
        if (newCol < 0) return;
        if (gridRef.current[a.row][newCol] !== null) return;
        playMoveWebAudio();
        setActive({ ...a, col: newCol });
        return;
      }
      if (e.code === "ArrowRight") {
        e.preventDefault();
        const a = activeRef.current;
        if (a === null) return;
        const newCol = a.col + 1;
        if (newCol >= BOARD_COLS) return;
        if (gridRef.current[a.row][newCol] !== null) return;
        playMoveWebAudio();
        setActive({ ...a, col: newCol });
        return;
      }
      if (e.code === "ArrowDown") {
        e.preventDefault();
        setIsSoftDropping(true);
        return;
      }
      if (e.shiftKey && e.key === "Enter") {
        e.preventDefault();
        handleResolveNow();
        return;
      }
      if (e.key === "1") {
        e.preventDefault();
        setGrid(makeDebugGridA());
        setScore(0);
        setChainCount(0);
        setActive(null);
        setNext(2);
        setDebugMode("A");
        return;
      }
      if (e.key === "2") {
        e.preventDefault();
        setGrid(makeDebugGridB());
        setScore(0);
        setChainCount(0);
        setActive(null);
        setNext(2);
        setDebugMode("B");
        return;
      }
      if (e.key === "3") {
        e.preventDefault();
        setGrid(makeDebugGridC());
        setScore(0);
        setChainCount(0);
        setActive(null);
        setNext(2);
        setDebugMode("C");
        return;
      }
      if (e.key === "0") {
        e.preventDefault();
        setGrid(createEmptyGrid());
        setScore(0);
        setChainCount(0);
        setActive(null);
        setNext(2);
        setDebugMode("OFF");
      }
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.code === "ArrowDown") {
        e.preventDefault();
        setIsSoftDropping(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
    };
  }, [boardFocused, gameStatus, performLock, handleResolveNow, playSfx, playMoveWebAudio]);

  return (
    <main className="min-h-screen max-h-screen overflow-auto bg-[#f5f5f5] flex flex-col items-center py-6 px-4">
      {/* ----- Title ----- */}
      <h1 className="text-2xl font-medium text-gray-900 tracking-tight mb-2">
        TEN
      </h1>

      {/* ----- Description (always visible, small) ----- */}
      <p className="text-xs text-gray-500 text-center max-w-sm mb-1 tabular-nums">
        {UI_TEXT[lang].desc1}
        <br />
        {UI_TEXT[lang].desc2}
        <br />
        {UI_TEXT[lang].desc3}
        <br />
        <span className="mt-1 block">{UI_TEXT[lang].controls}</span>
      </p>
      {!boardFocused && (
        <p className="text-[10px] text-gray-400 mb-5">Click board to focus</p>
      )}
      {boardFocused && <div className="mb-5 min-h-[14px]" aria-hidden />}

      {/* ----- HUD (Score / High Score / Chain / Level) + Audio toggles ----- */}
      <section
        className="flex flex-wrap items-center justify-center gap-6 mb-2 text-sm text-gray-700"
        aria-label="Game HUD"
      >
        <div className="flex items-baseline gap-1.5">
          <span className="text-gray-500">Score</span>
          <span className="font-medium tabular-nums min-w-[3ch]">{score}</span>
        </div>
        <div className="flex items-baseline gap-1.5">
          <span className="text-gray-500">High Score</span>
          <span className="font-medium tabular-nums min-w-[3ch]">{highScore}</span>
        </div>
        {/* Chain: hidden placeholder, shown only when chain > 0 */}
        <div className="flex items-baseline gap-1.5 sr-only" aria-hidden>
          <span className="text-gray-500">Chain</span>
          <span className="font-medium tabular-nums min-w-[3ch]">{chainCount}</span>
        </div>
        <div className="flex items-baseline gap-1.5">
          <span className="text-gray-500">Level</span>
          <select
            name="level"
            value={selectedLevel}
            onChange={(e: React.ChangeEvent<HTMLSelectElement>) =>
              setSelectedLevel(e.target.value as Level)}
            disabled={isRunning}
            className="border border-gray-300 rounded px-2 py-1 text-gray-700 bg-white disabled:bg-gray-100 disabled:text-gray-500 disabled:cursor-not-allowed transition-colors duration-150 hover:border-gray-400 active:bg-gray-50 disabled:hover:border-gray-300"
            aria-label="Level selector"
          >
            {LEVELS.map((l) => (
              <option key={l} value={l}>
                {UI_TEXT[lang].levelLabels[l]}
              </option>
            ))}
          </select>
          {isRunning && (
            <span className="text-xs text-gray-500">(Next game)</span>
          )}
        </div>
        <div className="flex items-center gap-3 text-[11px] text-gray-500 border-l border-gray-200 pl-3">
          <button
            type="button"
            onClick={() => {
              if (bgmOn) {
                setBgmOn(false);
                stopBgm();
              } else {
                setBgmOn(true);
                bgmOnRef.current = true;
                if (gameStatus === "running") startBgm();
              }
            }}
            className="px-2 py-1 rounded border border-gray-300 bg-white text-gray-600 hover:bg-gray-50 focus:outline-none focus:ring-1 focus:ring-gray-400 transition-colors"
            aria-label="BGM on/off"
          >
            {bgmOn ? "BGM ON" : "BGM OFF"}
          </button>
          <button
            type="button"
            onClick={() => {
              const next = !sfxOn;
              setSfxOn(next);
              sfxOnRef.current = next;
              if (next && gameStatus === "running") {
                void initMoveSfxWebAudio().catch(() => {});
                void initSfxEngine();
              }
            }}
            className="px-2 py-1 rounded border border-gray-300 bg-white text-gray-600 hover:bg-gray-50 focus:outline-none focus:ring-1 focus:ring-gray-400 transition-colors"
            aria-label="SFX on/off"
          >
            {sfxOn ? "SFX ON" : "SFX OFF"}
          </button>
          <span className="text-gray-400 border-l border-gray-200 pl-3" aria-hidden>|</span>
          <div className="flex items-center gap-0.5" role="group" aria-label="Language">
            <button
              type="button"
              onClick={() => setLang("en")}
              className={`px-2 py-1 rounded border text-[11px] focus:outline-none focus:ring-1 focus:ring-gray-400 transition-colors ${lang === "en" ? "border-gray-500 bg-gray-100 text-gray-800 font-medium" : "border-gray-300 bg-white text-gray-500 hover:bg-gray-50"}`}
              aria-label="English"
              aria-pressed={lang === "en"}
            >
              EN
            </button>
            <button
              type="button"
              onClick={() => setLang("jp")}
              className={`px-2 py-1 rounded border text-[11px] focus:outline-none focus:ring-1 focus:ring-gray-400 transition-colors ${lang === "jp" ? "border-gray-500 bg-gray-100 text-gray-800 font-medium" : "border-gray-300 bg-white text-gray-500 hover:bg-gray-50"}`}
              aria-label="Japanese"
              aria-pressed={lang === "jp"}
            >
              JP
            </button>
          </div>
        </div>
      </section>

      {/* ----- Status bar (gameStatus + debug label) ----- */}
      <p className="text-[11px] text-gray-400 mb-3 tabular-nums" aria-live="polite">
        {gameStatus === "idle" && "Ready"}
        {gameStatus === "running" && "Running"}
        {gameStatus === "gameover" && "Game Over"}
        <span className="text-[10px] text-gray-400 ml-1.5">
          · Debug: {debugMode}
        </span>
      </p>

      {/* ----- Board (centered) + Next (right, top-aligned with board) via 3-column grid ----- */}
      <div className="grid w-full grid-cols-1 justify-items-center items-start gap-3 sm:grid-cols-[1fr_auto_1fr] sm:justify-items-stretch">
        <div aria-hidden className="hidden sm:block" />
        {/* ----- Game board (10 cols × 12 rows, placeholder only) ----- */}
        {/* Glass frame; focus state; fits in 100vh */}
        <div
          className={`group relative rounded-lg w-fit transition-shadow duration-200 ${
            boardFocused
              ? "border-2 border-gray-400 shadow-md"
              : "border border-gray-300"
          }`}
          style={{
            boxShadow: boardFocused
              ? "inset 0 0 48px rgba(0,0,0,0.06), 0 2px 8px rgba(0,0,0,0.06)"
              : "inset 0 0 40px rgba(0,0,0,0.04)",
            backgroundColor: "rgba(255,255,255,0.4)",
          }}
        >
          <div
            ref={boardRef}
            tabIndex={0}
            onFocus={() => setBoardFocused(true)}
            onBlur={() => setBoardFocused(false)}
            className="inline-grid p-px border border-gray-200 rounded-md bg-gray-200/80 outline-none focus:ring-2 focus:ring-gray-400 focus:ring-offset-2 focus:ring-offset-[#f5f5f5] transition-[box-shadow,border-color] duration-150"
            style={{
              width: `min(${BOARD_W}px, 92vw, calc(${BOARD_MAX_HEIGHT} / ${BOARD_ROWS / BOARD_COLS}))`,
              aspectRatio: `${BOARD_COLS} / ${BOARD_ROWS}`,
              maxHeight: BOARD_MAX_HEIGHT,
              gridTemplateColumns: `repeat(${BOARD_COLS}, minmax(30px, 1fr))`,
              gridTemplateRows: `repeat(${BOARD_ROWS}, minmax(30px, 1fr))`,
              gap: 0,
            }}
            aria-label="Game board"
          >
            {Array.from({ length: BOARD_ROWS * BOARD_COLS }, (_, i) => {
              const row = Math.floor(i / BOARD_COLS);
              const col = i % BOARD_COLS;
              const isActiveCell = active?.row === row && active?.col === col;
              const displayValue = isActiveCell ? active!.value : grid[row][col];
              return (
                <div
                  key={i}
                  className="min-w-0 min-h-0 border-r border-b border-gray-200 group-focus-within:border-gray-300 flex items-center justify-center text-[15px] tabular-nums text-gray-800 transition-colors duration-150"
                  style={{
                    width: "100%",
                    aspectRatio: "1 / 1",
                    background: "radial-gradient(circle at 35% 35%, rgba(255,255,255,0.5), transparent 55%), #fafafa",
                  }}
                  aria-hidden
                >
                  {displayValue != null ? displayValue : null}
                </div>
              );
            })}
          </div>

          {/* Overlays: arcade-style; running = none */}
          {gameStatus === "idle" && (
            <div
              className="absolute inset-0 flex items-center justify-center pointer-events-none rounded-lg"
              aria-hidden
              style={{ background: "linear-gradient(to bottom, transparent 0%, rgba(0,0,0,0.02) 100%)" }}
            >
              <span
                className="text-[11px] text-gray-500 tracking-[0.2em] uppercase"
                style={{ textShadow: "0 1px 2px rgba(255,255,255,0.8)" }}
              >
                Press Start
              </span>
            </div>
          )}
          {gameStatus === "gameover" && (
            <div
              className="absolute inset-0 flex flex-col items-center justify-center gap-2 pointer-events-none rounded-lg"
              aria-hidden
              style={{ background: "linear-gradient(to bottom, transparent 0%, rgba(0,0,0,0.03) 100%)" }}
            >
              <span className="text-base font-semibold text-gray-700 tracking-wide">
                Game Over
              </span>
              <span className="text-[10px] text-gray-500 tracking-[0.15em] uppercase">
                Press Start
              </span>
            </div>
          )}
        </div>

        {/* ----- Next box (one number placeholder; compact) ----- */}
        <div
          className="flex flex-col items-center gap-1 justify-self-center sm:justify-self-start sm:self-start"
          aria-label="Next number"
        >
          <span className="text-[10px] text-gray-400 uppercase tracking-wide">
            Next
          </span>
          <div
            className="w-[72px] h-[72px] rounded-lg border border-gray-200 bg-[#f8f8f8] flex items-center justify-center"
            aria-hidden
          >
            <span className="text-lg font-medium tabular-nums text-gray-500">
              {next ?? "—"}
            </span>
          </div>
        </div>
      </div>

      {/* ----- Actions ----- */}
      <div className="flex gap-3 mt-5">
        <button
          type="button"
          onClick={handleStart}
          disabled={isRunning}
          className="px-4 py-2 text-sm font-medium text-white bg-gray-800 rounded transition-colors duration-150 hover:bg-gray-700 active:bg-gray-900 focus:outline-none focus:ring-2 focus:ring-gray-500 focus:ring-offset-2 disabled:opacity-60 disabled:cursor-not-allowed disabled:hover:bg-gray-800 disabled:active:bg-gray-800"
        >
          {isRunning ? "Running" : "Start"}
        </button>
        <button
          type="button"
          onClick={handleReset}
          className="px-4 py-2 text-sm font-medium text-gray-700 bg-white border border-gray-300 rounded transition-colors duration-150 hover:bg-gray-50 hover:border-gray-400 active:bg-gray-100 focus:outline-none focus:ring-2 focus:ring-gray-500 focus:ring-offset-2"
        >
          Reset
        </button>
      </div>
    </main>
  );
}
