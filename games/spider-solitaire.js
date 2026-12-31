/* ==========================================================================
   NanaPhone Standalone Spider Solitaire Engine & UI (MobilityWare-Inspired)
   --------------------------------------------------------------------------
   - Tap any movable card -> automatically flies to the best valid destination.
   - Hold (420ms) or drag (28px) -> lifts the card/run smoothly for drag & drop.
   - Future integration: import { createSpiderSolitaire } from './games/spider-solitaire.js'
     and call createSpiderSolitaire(mountEl, { onExit, onActivity, onWin }).
   ========================================================================== */

const STORAGE_KEY = 'nana_spider_solitaire_v1';
const HOLD_DRAG_MS = 420;
const MOVE_DRAG_PX = 28;
const DEAL_COOLDOWN_MS = 1500;
const MAX_UNDO_STEPS = 250;

const SUIT_META = {
  spades:   { symbol: '♠', color: 'black', label: 'Spades' },
  hearts:   { symbol: '♥', color: 'red',   label: 'Hearts' },
  clubs:    { symbol: '♣', color: 'black', label: 'Clubs' },
  diamonds: { symbol: '♦', color: 'red',   label: 'Diamonds' }
};

const RANK_LABELS = {
  1: 'A', 2: '2', 3: '3', 4: '4', 5: '5', 6: '6', 7: '7',
  8: '8', 9: '9', 10: '10', 11: 'J', 12: 'Q', 13: 'K'
};

// --- CRISP INLINE SVG ASSETS (IDENTICAL ACROSS ANDROID, iOS & DESKTOP) ---
function getSuitSvg(suit) {
  switch (suit) {
    case 'spades':
      return `<svg viewBox="0 0 100 100" aria-hidden="true"><path d="M50 8 C34 28 12 45 12 63 C12 76 22 83 33 83 C40 83 45 79 48 75 C47 83 43 89 36 93 L64 93 C57 89 53 83 52 75 C55 79 60 83 67 83 C78 83 88 76 88 63 C88 45 66 28 50 8 Z"/></svg>`;
    case 'hearts':
      return `<svg viewBox="0 0 100 100" aria-hidden="true"><path d="M50 89 C46 86 12 61 12 36 C12 20 24 10 37 10 C44 10 48 14 50 19 C52 14 56 10 63 10 C76 10 88 20 88 36 C88 61 54 86 50 89 Z"/></svg>`;
    case 'clubs':
      return `<svg viewBox="0 0 100 100" aria-hidden="true"><path d="M50 10 C38 10 29 19 29 31 C29 38 33 44 38 47 C35 45 31 44 27 44 C15 44 7 53 7 64 C7 75 16 83 27 83 C36 83 43 78 46 71 C45 81 42 88 35 93 L65 93 C58 88 55 81 54 71 C57 78 64 83 73 83 C84 83 93 75 93 64 C93 53 85 44 73 44 C69 44 65 45 62 47 C67 44 71 38 71 31 C71 19 62 10 50 10 Z"/></svg>`;
    case 'diamonds':
      return `<svg viewBox="0 0 100 100" aria-hidden="true"><path d="M50 7 L86 50 L50 93 L14 50 Z"/></svg>`;
    default:
      return '';
  }
}

const SPIDER_BACK_SVG = `
<svg viewBox="0 0 100 100" aria-hidden="true">
  <g fill="#160909" stroke="#160909" stroke-linecap="round" stroke-linejoin="round">
    <ellipse cx="50" cy="60" rx="13" ry="17"/>
    <circle cx="50" cy="39" r="9"/>
    <path d="M44 33 L39 25 M56 33 L61 25" stroke-width="3" fill="none"/>
    <path d="M42 42 C28 34 20 22 14 14" stroke-width="3.6" fill="none"/>
    <path d="M58 42 C72 34 80 22 86 14" stroke-width="3.6" fill="none"/>
    <path d="M40 48 C24 44 14 40 7 37" stroke-width="3.6" fill="none"/>
    <path d="M60 48 C76 44 86 40 93 37" stroke-width="3.6" fill="none"/>
    <path d="M40 55 C23 58 14 66 8 76" stroke-width="3.6" fill="none"/>
    <path d="M60 55 C77 58 86 66 92 76" stroke-width="3.6" fill="none"/>
    <path d="M42 64 C29 74 24 83 20 93" stroke-width="3.6" fill="none"/>
    <path d="M58 64 C71 74 76 83 80 93" stroke-width="3.6" fill="none"/>
    <path d="M50 51 L54 58 L50 66 L46 58 Z" fill="#dc2626" stroke="none"/>
  </g>
</svg>`;

function getCourtArtSvg(rank, suit) {
  const isRed = SUIT_META[suit]?.color === 'red';
  const primary = isRed ? '#b91c1c' : '#1e3a8a';
  const accent  = isRed ? '#f59e0b' : '#b91c1c';
  const gold    = '#eab308';
  if (rank === 13) {
    return `<svg viewBox="0 0 100 112" aria-hidden="true">
      <rect x="3" y="3" width="94" height="106" rx="6" fill="#fffbeb" stroke="#d97706" stroke-width="2"/>
      <path d="M18 106 C18 76 30 68 50 68 C70 68 82 76 82 106 Z" fill="${primary}"/>
      <path d="M36 69 L50 106 L64 69 Z" fill="${accent}"/>
      <path d="M45 70 L55 70 L53 106 L47 106 Z" fill="${gold}"/>
      <circle cx="50" cy="46" r="17" fill="#fde68a" stroke="#92400e" stroke-width="1.5"/>
      <path d="M34 49 C35 63 43 69 50 69 C57 69 65 63 66 49 C61 55 56 56 50 56 C44 56 39 55 34 49 Z" fill="#e2e8f0" stroke="#64748b" stroke-width="1.2"/>
      <circle cx="44" cy="44" r="2.2" fill="#1e293b"/><circle cx="56" cy="44" r="2.2" fill="#1e293b"/>
      <path d="M45 52 Q50 55 55 52" fill="none" stroke="#64748b" stroke-width="1.8" stroke-linecap="round"/>
      <path d="M31 35 L35 16 L44 27 L50 13 L56 27 L65 16 L69 35 Z" fill="${gold}" stroke="#92400e" stroke-width="1.8" stroke-linejoin="round"/>
      <circle cx="50" cy="24" r="2.6" fill="#dc2626"/>
      <rect x="78" y="34" width="5" height="44" rx="2" fill="#cbd5e1" stroke="#475569" stroke-width="1.2"/>
      <rect x="73" y="64" width="15" height="4.5" rx="2" fill="${gold}" stroke="#92400e" stroke-width="1"/>
    </svg>`;
  }
  if (rank === 12) {
    return `<svg viewBox="0 0 100 112" aria-hidden="true">
      <rect x="3" y="3" width="94" height="106" rx="6" fill="#fffbeb" stroke="#d97706" stroke-width="2"/>
      <path d="M29 36 C24 52 24 72 30 82 L70 82 C76 72 76 52 71 36 Z" fill="#92400e"/>
      <path d="M18 106 C20 77 32 68 50 68 C68 68 80 77 82 106 Z" fill="${primary}"/>
      <path d="M35 71 L50 96 L65 71 Z" fill="#fef08a"/>
      <path d="M40 73 L50 91 L60 73 Z" fill="${accent}"/>
      <circle cx="50" cy="46" r="16" fill="#fde68a" stroke="#92400e" stroke-width="1.5"/>
      <circle cx="44" cy="44" r="2.2" fill="#1e293b"/><circle cx="56" cy="44" r="2.2" fill="#1e293b"/>
      <path d="M45 53 Q50 57 55 53" fill="none" stroke="#b91c1c" stroke-width="2" stroke-linecap="round"/>
      <path d="M33 34 L38 19 L45 28 L50 15 L55 28 L62 19 L67 34 Z" fill="${gold}" stroke="#92400e" stroke-width="1.8" stroke-linejoin="round"/>
      <circle cx="50" cy="25" r="2.8" fill="#2563eb"/>
      <circle cx="77" cy="64" r="7" fill="#dc2626" stroke="${gold}" stroke-width="2"/>
      <circle cx="77" cy="64" r="2.8" fill="#fef08a"/>
    </svg>`;
  }
  return `<svg viewBox="0 0 100 112" aria-hidden="true">
    <rect x="3" y="3" width="94" height="106" rx="6" fill="#fffbeb" stroke="#d97706" stroke-width="2"/>
    <path d="M19 106 C20 77 31 69 50 69 C69 69 80 77 81 106 Z" fill="${primary}"/>
    <path d="M28 74 L72 106 L58 106 L25 83 Z" fill="${gold}"/>
    <path d="M39 70 L50 86 L61 70 Z" fill="${accent}"/>
    <circle cx="50" cy="48" r="16" fill="#fde68a" stroke="#92400e" stroke-width="1.5"/>
    <circle cx="44" cy="46" r="2.2" fill="#1e293b"/><circle cx="56" cy="46" r="2.2" fill="#1e293b"/>
    <path d="M45 55 Q50 58 55 55" fill="none" stroke="#92400e" stroke-width="1.8" stroke-linecap="round"/>
    <path d="M29 37 C32 22 44 17 64 21 L72 34 C60 32 42 33 29 37 Z" fill="${accent}" stroke="#7f1d1d" stroke-width="1.6"/>
    <path d="M62 21 C71 13 79 14 82 22 C75 23 69 25 65 28 Z" fill="${gold}" stroke="#92400e" stroke-width="1.4"/>
  </svg>`;
}

// --- PURE SPIDER SOLITAIRE GAME ENGINE (EXPORTED FOR TESTING & INTEGRATION) ---
export function buildDeck(suitsCount = 1) {
  const suitPool = suitsCount === 4
    ? ['spades', 'hearts', 'clubs', 'diamonds', 'spades', 'hearts', 'clubs', 'diamonds']
    : suitsCount === 2
      ? ['spades', 'hearts', 'spades', 'hearts', 'spades', 'hearts', 'spades', 'hearts']
      : ['spades', 'spades', 'spades', 'spades', 'spades', 'spades', 'spades', 'spades'];

  const deck = [];
  let nextId = 1;
  suitPool.forEach(suit => {
    for (let rank = 1; rank <= 13; rank++) {
      deck.push({ id: `c_${nextId++}`, suit, rank, faceUp: false });
    }
  });
  return deck;
}

export function shuffleCards(cards, rng = Math.random) {
  const arr = cards.slice();
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

export function createInitialGameState(suitsCount = 1, rng = Math.random) {
  const validSuits = [1, 2, 4].includes(Number(suitsCount)) ? Number(suitsCount) : 1;
  const deck = shuffleCards(buildDeck(validSuits), rng);
  const tableau = Array.from({ length: 10 }, () => []);
  let cursor = 0;

  // Classic Spider deal: 4 cols of 6 cards + 6 cols of 5 cards = 54 cards; top card face-up
  for (let col = 0; col < 10; col++) {
    const count = col < 4 ? 6 : 5;
    for (let i = 0; i < count; i++) {
      const card = { ...deck[cursor++], faceUp: i === count - 1 };
      tableau[col].push(card);
    }
  }
  const stock = deck.slice(cursor).map(c => ({ ...c, faceUp: false }));

  return {
    suitsCount: validSuits,
    tableau,
    stock,
    completed: [],
    score: 500,
    moves: 0,
    startedAt: Date.now(),
    countedInStats: false
  };
}

export function cloneGameState(gs) {
  return {
    suitsCount: gs.suitsCount,
    tableau: gs.tableau.map(col => col.map(c => ({ ...c }))),
    stock: gs.stock.map(c => ({ ...c })),
    completed: gs.completed.slice(),
    score: gs.score,
    moves: gs.moves,
    startedAt: gs.startedAt,
    countedInStats: !!gs.countedInStats
  };
}

export function isMovableStack(tableau, colIdx, cardIdx) {
  const col = tableau[colIdx];
  if (!col || cardIdx < 0 || cardIdx >= col.length) return false;
  if (!col[cardIdx].faceUp) return false;
  for (let i = cardIdx; i < col.length - 1; i++) {
    const upper = col[i];
    const lower = col[i + 1];
    if (!lower.faceUp) return false;
    if (upper.suit !== lower.suit || upper.rank !== lower.rank + 1) return false;
  }
  return true;
}

export function getTopOfMovableRun(tableau, colIdx, fromIdx) {
  const col = tableau[colIdx];
  if (!col || fromIdx < 0 || fromIdx >= col.length || !col[fromIdx].faceUp) return fromIdx;
  let top = fromIdx;
  while (top > 0) {
    const above = col[top - 1];
    const cur = col[top];
    if (above.faceUp && above.suit === cur.suit && above.rank === cur.rank + 1) {
      top--;
    } else {
      break;
    }
  }
  return top;
}

export function getTrailingSameSuitRunLength(col) {
  if (!col || !col.length) return 0;
  const last = col[col.length - 1];
  if (!last.faceUp) return 0;
  let len = 1;
  for (let i = col.length - 2; i >= 0; i--) {
    const prev = col[i];
    const next = col[i + 1];
    if (prev.faceUp && prev.suit === next.suit && prev.rank === next.rank + 1) len++;
    else break;
  }
  return len;
}

export function canDropStackOnColumn(tableau, srcCol, cardIdx, dstCol) {
  if (srcCol === dstCol) return false;
  if (!isMovableStack(tableau, srcCol, cardIdx)) return false;
  const dst = tableau[dstCol];
  if (!dst) return false;
  if (dst.length === 0) return true;
  const leadCard = tableau[srcCol][cardIdx];
  const dstTop = dst[dst.length - 1];
  return dstTop.faceUp && dstTop.rank === leadCard.rank + 1;
}

function wouldCompleteSuitOnDrop(tableau, srcCol, cardIdx, dstCol) {
  const src = tableau[srcCol];
  const dst = tableau[dstCol];
  const moving = src.slice(cardIdx);
  if (!moving.length) return false;
  const suit = moving[0].suit;
  if (moving[moving.length - 1].rank !== 1) return false;
  let runLen = moving.length;
  if (dst.length > 0) {
    const dstTop = dst[dst.length - 1];
    if (dstTop.faceUp && dstTop.suit === suit && dstTop.rank === moving[0].rank + 1) {
      runLen += getTrailingSameSuitRunLength(dst);
    }
  }
  return runLen >= 13;
}

export function scoreMoveCandidate(tableau, srcCol, cardIdx, dstCol) {
  if (!canDropStackOnColumn(tableau, srcCol, cardIdx, dstCol)) return -Infinity;
  const src = tableau[srcCol];
  const dst = tableau[dstCol];
  const lead = src[cardIdx];
  const movingLen = src.length - cardIdx;
  const parentAbove = cardIdx > 0 ? src[cardIdx - 1] : null;
  const exposesFaceDown = !!(parentAbove && !parentAbove.faceUp);
  const emptiesSrc = cardIdx === 0;
  const currentlyOnSameSuit = !!(parentAbove && parentAbove.faceUp && parentAbove.suit === lead.suit && parentAbove.rank === lead.rank + 1);
  const currentlyOnOffSuit = !!(parentAbove && parentAbove.faceUp && parentAbove.suit !== lead.suit && parentAbove.rank === lead.rank + 1);

  if (wouldCompleteSuitOnDrop(tableau, srcCol, cardIdx, dstCol)) {
    return 10000 + movingLen * 10;
  }

  if (dst.length === 0) {
    if (emptiesSrc) return -Infinity;
    let score = 220;
    if (exposesFaceDown) score += 360;
    if (lead.rank === 13) score += 200;
    if (currentlyOnOffSuit) score += 160;
    if (currentlyOnSameSuit) score -= 500;
    score -= Math.abs(dstCol - srcCol) * 2;
    return score;
  }

  const dstTop = dst[dst.length - 1];
  const dstSameSuitLen = getTrailingSameSuitRunLength(dst);

  if (dstTop.suit === lead.suit) {
    let score = 5000 + dstSameSuitLen * 130 + movingLen * 25;
    if (exposesFaceDown) score += 400;
    if (emptiesSrc) score += 320;
    if (currentlyOnOffSuit) score += 260;
    if (currentlyOnSameSuit) {
      const srcSameSuitAbove = (() => {
        let count = 0;
        for (let i = cardIdx - 1; i >= 0; i--) {
          if (src[i].faceUp && src[i].suit === lead.suit && src[i].rank === src[i + 1].rank + 1) count++;
          else break;
        }
        return count;
      })();
      if (dstSameSuitLen <= srcSameSuitAbove) score -= 4500;
    }
    score -= Math.abs(dstCol - srcCol);
    return score;
  }

  let score = 1100;
  if (exposesFaceDown) score += 450;
  if (emptiesSrc) score += 350;
  if (currentlyOnSameSuit) score -= 950;
  if (currentlyOnOffSuit && !exposesFaceDown && !emptiesSrc) score -= 180;
  score -= Math.abs(dstCol - srcCol);
  return score;
}

export function findBestMoveForTap(tableau, srcCol, cardIdx) {
  if (!isMovableStack(tableau, srcCol, cardIdx)) return null;

  const pickBestDest = (idx) => {
    let best = null;
    for (let dstCol = 0; dstCol < 10; dstCol++) {
      const score = scoreMoveCandidate(tableau, srcCol, idx, dstCol);
      if (score > 0 && (!best || score > best.score)) {
        best = { srcCol, cardIdx: idx, dstCol, score };
      }
    }
    return best;
  };

  const direct = pickBestDest(cardIdx);
  const topRunIdx = getTopOfMovableRun(tableau, srcCol, cardIdx);
  if (direct && (direct.score >= 900 || topRunIdx === cardIdx)) {
    return direct;
  }

  if (topRunIdx < cardIdx) {
    const wholeRunMove = pickBestDest(topRunIdx);
    if (wholeRunMove && (!direct || wholeRunMove.score > direct.score)) {
      return wholeRunMove;
    }
  }

  return direct;
}

export function findBestHintMove(tableau) {
  let best = null;
  for (let srcCol = 0; srcCol < 10; srcCol++) {
    const col = tableau[srcCol];
    for (let cardIdx = 0; cardIdx < col.length; cardIdx++) {
      if (!isMovableStack(tableau, srcCol, cardIdx)) continue;
      const parentAbove = cardIdx > 0 ? col[cardIdx - 1] : null;
      const isMidSameSuit = !!(parentAbove && parentAbove.faceUp && parentAbove.suit === col[cardIdx].suit && parentAbove.rank === col[cardIdx].rank + 1);
      for (let dstCol = 0; dstCol < 10; dstCol++) {
        const score = scoreMoveCandidate(tableau, srcCol, cardIdx, dstCol);
        if (score <= 0) continue;
        if (isMidSameSuit && score < 5000) continue;
        const dst = tableau[dstCol];
        if (dst.length > 0 && dst[dst.length - 1].suit !== col[cardIdx].suit && parentAbove?.faceUp && parentAbove.rank === col[cardIdx].rank + 1) {
          continue;
        }
        if (!best || score > best.score) {
          best = { srcCol, cardIdx, dstCol, score };
        }
      }
    }
  }
  return best;
}

// Plays a copy of the game by the hints alone; true if that finishes it
export function canHintsFinishGame(gs, relaxedDeal = true) {
  const sim = cloneGameState(gs);
  for (let step = 0; step < 600; step++) {
    if (sim.completed.length >= 8) return true;
    const hint = findBestHintMove(sim.tableau);
    if (hint) applyMove(sim, hint.srcCol, hint.cardIdx, hint.dstCol);
    else if (!applyDealRow(sim, relaxedDeal).ok) return false;
  }
  return false;
}

// About 1 random 1-suit deal in 4 dead-ends even when every hint is followed, so redeal until one can be finished
export function createFinishableGameState(suitsCount = 1, relaxedDeal = true, rng = Math.random) {
  let gs = createInitialGameState(suitsCount, rng);
  for (let tries = 1; gs.suitsCount === 1 && tries < 25 && !canHintsFinishGame(gs, relaxedDeal); tries++) {
    gs = createInitialGameState(suitsCount, rng);
  }
  return gs;
}

export function canAutoFinishGame(gs) {
  if (!gs || !Array.isArray(gs.tableau) || gs.stock.length > 0 || gs.completed.length >= 8) return false;
  for (let colIdx = 0; colIdx < 10; colIdx++) {
    const col = gs.tableau[colIdx];
    if (!col.length) continue;
    for (let i = 0; i < col.length; i++) {
      if (!col[i].faceUp) return false;
    }
    if (!isMovableStack(gs.tableau, colIdx, 0)) return false;
  }
  const best = findBestHintMove(gs.tableau);
  return !!(best && best.score >= 5000);
}

// Baseline-Adaptive Auto-Hint timing:
// - Compares Nana's current rolling error rate (last 10-15 moves) against her persistent EMA baseline
// - Fewer errors than baseline -> stretches wait up to 85s; more errors -> shortens toward 20s
// - Keeps immediate per-move failed-attempt acceleration (clamped to [18s, 85s])
export function getAdaptivePerformanceRatio(adaptiveState = null) {
  if (!adaptiveState || typeof adaptiveState !== 'object') return 1;
  const baseline = (Number(adaptiveState.totalMoves) || 0) >= 25
    ? Math.max(0.15, Math.min(2.5, Number(adaptiveState.baselineErrorRate) || 0.5))
    : 0.5;
  const win = Array.isArray(adaptiveState.recentWindow) ? adaptiveState.recentWindow : [];
  const pending = Math.max(0, Number(adaptiveState.pendingMoveErrors) || 0);
  const sampleCount = win.length + (pending > 0 ? 1 : 0);
  if (win.length < 4 && pending === 0) return 1;
  const errSum = win.reduce((s, v) => s + (Number(v) || 0), 0) + Math.min(4, pending);
  const currentRate = errSum / Math.max(1, sampleCount);
  return currentRate / baseline;
}

export function computeAdaptiveHintDelaySec(adaptiveStateOrDurations = null, failedAttempts = 0) {
  const NEUTRAL_SEC = 45;
  let baseDelay = NEUTRAL_SEC;

  if (Array.isArray(adaptiveStateOrDurations)) {
    // Legacy array signature fallback
    const sample = adaptiveStateOrDurations.slice(-3).filter(v => Number.isFinite(v) && v >= 0);
    if (sample.length > 0) {
      const avgSec = sample.reduce((sum, v) => sum + v, 0) / sample.length;
      baseDelay = Math.round(Math.max(35, Math.min(55, 60 - avgSec * 0.6)));
    }
  } else if (adaptiveStateOrDurations && typeof adaptiveStateOrDurations === 'object') {
    const ratio = getAdaptivePerformanceRatio(adaptiveStateOrDurations);
    if (ratio < 1) {
      // Playing more smoothly than baseline -> stretch up to 85s
      baseDelay = Math.round(NEUTRAL_SEC + (1 - ratio) * 40);
    } else if (ratio > 1) {
      // More errors than baseline -> shorten toward 20s
      baseDelay = Math.round(NEUTRAL_SEC - (ratio - 1) * 24);
    }
    baseDelay = Math.max(20, Math.min(85, baseDelay));
  }

  const penalty = Math.min(3, Math.max(0, Number(failedAttempts) || 0)) * 7;
  return Math.max(18, Math.min(85, baseDelay - penalty));
}

export function extractCompletedRuns(gameState) {
  const extracted = [];
  for (let colIdx = 0; colIdx < 10; colIdx++) {
    const col = gameState.tableau[colIdx];
    while (col.length >= 13) {
      const start = col.length - 13;
      const suit = col[start].suit;
      let complete = col[start].faceUp && col[start].rank === 13;
      if (complete) {
        for (let k = 0; k < 13; k++) {
          const c = col[start + k];
          if (!c.faceUp || c.suit !== suit || c.rank !== 13 - k) {
            complete = false;
            break;
          }
        }
      }
      if (!complete) break;
      const removed = col.splice(start, 13);
      gameState.completed.push(suit);
      gameState.score += 100;
      let flippedCard = null;
      if (col.length > 0 && !col[col.length - 1].faceUp) {
        col[col.length - 1].faceUp = true;
        flippedCard = col[col.length - 1];
      }
      extracted.push({ colIdx, suit, cards: removed, flippedCard });
    }
  }
  return extracted;
}

export function applyMove(gameState, srcCol, cardIdx, dstCol, { deferCompletion = false } = {}) {
  if (!canDropStackOnColumn(gameState.tableau, srcCol, cardIdx, dstCol)) return null;
  const moving = gameState.tableau[srcCol].splice(cardIdx);
  gameState.tableau[dstCol].push(...moving);
  let flippedCard = null;
  const src = gameState.tableau[srcCol];
  if (src.length > 0 && !src[src.length - 1].faceUp) {
    src[src.length - 1].faceUp = true;
    flippedCard = src[src.length - 1];
  }
  gameState.moves += 1;
  gameState.score = Math.max(0, gameState.score - 1);
  const completedRuns = deferCompletion ? [] : extractCompletedRuns(gameState);
  return { moving, flippedCard, completedRuns };
}

export function applyDealRow(gameState, allowEmptyColumns = true, { deferCompletion = false } = {}) {
  if (gameState.stock.length < 10) return { ok: false, reason: 'no_stock' };
  if (!allowEmptyColumns && gameState.tableau.some(col => col.length === 0)) {
    return { ok: false, reason: 'empty_column' };
  }
  const dealt = [];
  for (let colIdx = 0; colIdx < 10; colIdx++) {
    const card = gameState.stock.pop();
    card.faceUp = true;
    gameState.tableau[colIdx].push(card);
    dealt.push({ colIdx, card });
  }
  const completedRuns = deferCompletion ? [] : extractCompletedRuns(gameState);
  return { ok: true, dealt, completedRuns };
}

// --- GENTLE WEB AUDIO CARD SOUNDS (ZERO EXTERNAL FILES) ---
function createCardAudio(initialEnabled = true) {
  let enabled = !!initialEnabled;
  let ctx = null;

  const ensureCtx = () => {
    if (!enabled || typeof window === 'undefined') return null;
    const AudioCtor = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtor) return null;
    if (!ctx) ctx = new AudioCtor();
    if (ctx.state === 'suspended') ctx.resume().catch(() => {});
    return ctx;
  };

  const playCardSlide = () => {
    const c = ensureCtx();
    if (!c) return;
    try {
      const now = c.currentTime;
      const len = Math.floor(c.sampleRate * 0.065);
      const buf = c.createBuffer(1, len, c.sampleRate);
      const data = buf.getChannelData(0);
      for (let i = 0; i < len; i++) {
        data[i] = (Math.random() * 2 - 1) * Math.sin((i / len) * Math.PI);
      }
      const src = c.createBufferSource();
      src.buffer = buf;
      const filter = c.createBiquadFilter();
      filter.type = 'bandpass';
      filter.frequency.setValueAtTime(1600, now);
      filter.Q.value = 1.2;
      const gain = c.createGain();
      gain.gain.setValueAtTime(0.14, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.065);
      src.connect(filter);
      filter.connect(gain);
      gain.connect(c.destination);
      src.start(now);
    } catch (_) {}
  };

  const playSoftThud = () => {
    const c = ensureCtx();
    if (!c) return;
    try {
      const now = c.currentTime;
      const osc = c.createOscillator();
      const gain = c.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(190, now);
      osc.frequency.exponentialRampToValueAtTime(110, now + 0.09);
      gain.gain.setValueAtTime(0.11, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.095);
      osc.connect(gain);
      gain.connect(c.destination);
      osc.start(now);
      osc.stop(now + 0.1);
    } catch (_) {}
  };

  const playSuitComplete = () => {
    const c = ensureCtx();
    if (!c) return;
    try {
      const notes = [523.25, 659.25, 783.99, 1046.5];
      notes.forEach((freq, i) => {
        const now = c.currentTime + i * 0.075;
        const osc = c.createOscillator();
        const gain = c.createGain();
        osc.type = 'triangle';
        osc.frequency.setValueAtTime(freq, now);
        gain.gain.setValueAtTime(0.16, now);
        gain.gain.exponentialRampToValueAtTime(0.001, now + 0.32);
        osc.connect(gain);
        gain.connect(c.destination);
        osc.start(now);
        osc.stop(now + 0.34);
      });
    } catch (_) {}
  };

  const playVictory = () => {
    const c = ensureCtx();
    if (!c) return;
    try {
      const notes = [523.25, 659.25, 783.99, 1046.5, 987.77, 1046.5, 1318.5];
      notes.forEach((freq, i) => {
        const now = c.currentTime + i * 0.11;
        const osc = c.createOscillator();
        const gain = c.createGain();
        osc.type = 'triangle';
        osc.frequency.setValueAtTime(freq, now);
        gain.gain.setValueAtTime(0.18, now);
        gain.gain.exponentialRampToValueAtTime(0.001, now + 0.45);
        osc.connect(gain);
        gain.connect(c.destination);
        osc.start(now);
        osc.stop(now + 0.48);
      });
    } catch (_) {}
  };

  return {
    isEnabled: () => enabled,
    setEnabled: (v) => { enabled = !!v; },
    playCardSlide,
    playSoftThud,
    playSuitComplete,
    playVictory,
    close: () => {
      if (ctx) {
        try { ctx.close().catch(() => {}); } catch (_) {}
        ctx = null;
      }
    }
  };
}

// --- MAIN COMPONENT FACTORY (READY FOR STANDALONE OR FUTURE NANAPHONE MOUNT) ---
export function createSpiderSolitaire(mountEl, options = {}) {
  if (!mountEl) throw new Error('createSpiderSolitaire requires a mount element.');

  const opts = {
    defaultSuits: [1, 2, 4].includes(Number(options.defaultSuits)) ? Number(options.defaultSuits) : 1,
    relaxedDeal: options.relaxedDeal !== false,
    autoHintEnabled: options.autoHintEnabled !== false,
    unlockMode: ['auto', '1_only', 'all'].includes(options.unlockMode) ? options.unlockMode : '1_only',
    hintBehavior: options.hintBehavior === 'auto_move' ? 'auto_move' : 'stay',
    hintAutoMoveCount: Math.max(2, Math.min(6, Number(options.hintAutoMoveCount ?? 3) || 3)),
    highlightValidDrops: options.highlightValidDrops !== false,
    lockedCardDarkness: ['light', 'medium', 'dark', 'very_dark'].includes(options.lockedCardDarkness) ? options.lockedCardDarkness : 'dark',
    simpleModal: !!options.simpleModal,
    soundEnabled: options.soundEnabled !== false,
    persist: options.persist !== false,
    onExit: typeof options.onExit === 'function' ? options.onExit : null,
    onActivity: typeof options.onActivity === 'function' ? options.onActivity : null,
    onGameStarted: typeof options.onGameStarted === 'function' ? options.onGameStarted : null,
    onStatsEvent: typeof options.onStatsEvent === 'function' ? options.onStatsEvent : null,
    onWin: typeof options.onWin === 'function' ? options.onWin : null
  };

  let relaxedDeal = opts.relaxedDeal;
  let autoHintEnabled = opts.autoHintEnabled;
  let unlockMode = opts.unlockMode;
  let hintBehavior = opts.hintBehavior;
  let hintAutoMoveCount = opts.hintAutoMoveCount;
  let highlightValidDrops = opts.highlightValidDrops;
  let lockedCardDarkness = opts.lockedCardDarkness;
  let sameHintKey = '';
  let sameHintCount = 0;
  let hintToastPersistent = false;
  let winsBySuits = { 1: 0, 2: 0, 4: 0 };
  let pendingNewSuits = unlockMode === '1_only' ? 1 : opts.defaultSuits;
  let gameState = null;
  let undoStack = [];
  let lastWinnableState = null;
  let isAnimating = false;
  let activeHint = null;
  let activeDealHint = false;
  let hintClearTimer = null;
  let hintNudgeTimer = null;
  let toastTimer = null;
  let confettiRaf = null;
  let destroyed = false;
  let lastDealAtMs = 0;

  // Baseline-Adaptive active-play Auto-Hint tracking (persisted lightly across sessions)
  const ADAPTIVE_STORAGE_KEY = `${STORAGE_KEY}_adaptive_v1`;
  let adaptiveStats = loadAdaptiveStats();
  let adaptiveDirtyCount = 0;
  let activePlaySinceMoveSec = 0;
  let failedAttemptsSinceMove = 0;
  let coveredTapsSinceMove = 0;
  let autoHintShownForCurrentMove = false;
  let lastPlayerTouchMs = Date.now();
  let autoHintInterval = null;

  function loadAdaptiveStats() {
    const fallback = {
      baselineErrorRate: 0.5,
      totalMoves: 0,
      totalErrors: 0,
      blockMoves: 0,
      blockErrors: 0,
      recentWindow: [],
      pendingMoveErrors: 0,
      daily: {}
    };
    if (!opts.persist) return fallback;
    try {
      const raw = localStorage.getItem(ADAPTIVE_STORAGE_KEY);
      if (!raw) return fallback;
      const p = JSON.parse(raw);
      return {
        baselineErrorRate: Math.max(0.1, Math.min(2.5, Number(p.baselineErrorRate) || 0.5)),
        totalMoves: Math.max(0, Number(p.totalMoves) || 0),
        totalErrors: Math.max(0, Number(p.totalErrors) || 0),
        blockMoves: Math.max(0, Number(p.blockMoves) || 0),
        blockErrors: Math.max(0, Number(p.blockErrors) || 0),
        recentWindow: Array.isArray(p.recentWindow) ? p.recentWindow.slice(-12).map(v => Math.max(0, Number(v) || 0)) : [],
        pendingMoveErrors: 0,
        daily: (p.daily && typeof p.daily === 'object') ? p.daily : {}
      };
    } catch (_) {
      return fallback;
    }
  }

  function saveAdaptiveStats(force = false) {
    if (!opts.persist) return;
    if (!force && adaptiveDirtyCount < 5) return;
    adaptiveDirtyCount = 0;
    try {
      // Keep only the last 30 days of daily/time-of-day trends so storage stays tiny
      const keys = Object.keys(adaptiveStats.daily || {}).sort();
      if (keys.length > 30) {
        for (let i = 0; i < keys.length - 30; i++) {
          delete adaptiveStats.daily[keys[i]];
        }
      }
      localStorage.setItem(ADAPTIVE_STORAGE_KEY, JSON.stringify({
        baselineErrorRate: Number(adaptiveStats.baselineErrorRate.toFixed(4)),
        totalMoves: adaptiveStats.totalMoves,
        totalErrors: adaptiveStats.totalErrors,
        blockMoves: adaptiveStats.blockMoves,
        blockErrors: adaptiveStats.blockErrors,
        recentWindow: adaptiveStats.recentWindow.slice(-12),
        daily: adaptiveStats.daily
      }));
    } catch (_) {}
  }

  const arrowMarkerId = `ss-arrow-${Math.random().toString(36).slice(2, 8)}`;
  const audio = createCardAudio(opts.soundEnabled);

  // Build root DOM (Sound button placed top-left away from Column 10 reaches)
  mountEl.innerHTML = '';
  const root = document.createElement('div');
  root.className = 'nana-spider-root';
  root.innerHTML = `
    <header class="ss-topbar">
      <div class="ss-top-left">
        <button type="button" class="ss-exit-btn${opts.onExit ? ' visible' : ''}" data-ss="exit">⬅️ Back Home</button>
        <div class="ss-title">🕷️ Spider Solitaire</div>
        <button type="button" class="ss-icon-btn" data-ss="sound-btn" title="Toggle Card Sounds" aria-label="Toggle Card Sounds">🔊 Sound ON</button>
      </div>
      <div class="ss-top-right">
        <div class="ss-stat-group">
          <div class="ss-stat ss-stat-val" data-ss="suits-val">0 of 8 done</div>
        </div>
      </div>
    </header>

    <main class="ss-board" data-ss="board" aria-label="Spider Solitaire Board"></main>

    <footer class="ss-dock">
      <div class="ss-stock-wrap">
        <button type="button" class="ss-stock-btn" data-ss="stock-btn" aria-label="Deal 10 new cards">
          <div class="ss-stock-cards" data-ss="stock-cards"></div>
          <div class="ss-stock-label">
            <span class="ss-stock-title" data-ss="stock-title">Deal Cards</span>
            <span class="ss-stock-sub" data-ss="stock-sub">5 deals left</span>
          </div>
        </button>
      </div>

      <div class="ss-actions">
        <button type="button" class="ss-btn ss-btn-new" data-ss="new-btn">🃏 New Game</button>
        <button type="button" class="ss-btn ss-btn-undo" data-ss="undo-btn">↩️ Undo</button>
        <button type="button" class="ss-btn ss-btn-hint" data-ss="hint-btn">💡 Hint</button>
      </div>

      <div class="ss-foundations">
        <div class="ss-found-tray" data-ss="found-tray"></div>
      </div>
    </footer>

    <div class="ss-toast" data-ss="toast" role="status" aria-live="polite"></div>
    <svg class="ss-hint-arrow-layer" data-ss="hint-arrow" aria-hidden="true"></svg>
    <div class="ss-flight-layer" data-ss="flight-layer"></div>
    <div class="ss-drag-layer" data-ss="drag-layer"></div>
    <canvas class="ss-confetti-canvas" data-ss="confetti"></canvas>

    <div class="ss-modal-backdrop" data-ss="new-modal">
      <div class="ss-modal-card">
        <h2 class="ss-modal-title">🃏 Start a New Game?</h2>
        <p class="ss-modal-sub">Do you want to leave this game and deal a fresh one?</p>
        <div class="ss-choice-grid" data-ss="suit-choices">
          <button type="button" class="ss-choice-btn selected" data-suits="1">♠ 1 Suit<span class="ss-choice-sub">Easy (Best for Nana)</span></button>
          <button type="button" class="ss-choice-btn" data-suits="2">♠♥ 2 Suits<span class="ss-choice-sub">Medium</span></button>
          <button type="button" class="ss-choice-btn" data-suits="4">♠♥♣♦ 4 Suits<span class="ss-choice-sub">Classic</span></button>
        </div>
        <div class="ss-toggle-row">
          <div>
            <div class="ss-toggle-text">Easy Dealing (Allow Empty Spaces)</div>
            <div class="ss-toggle-sub">Lets Nana deal new cards even if a pile is empty</div>
          </div>
          <button type="button" class="ss-toggle-pill" data-ss="relaxed-toggle">ON</button>
        </div>
        <div class="ss-toggle-row">
          <div>
            <div class="ss-toggle-text">💡 Gentle Auto-Hint</div>
            <div class="ss-toggle-sub">Automatically highlights a helpful move if Nana seems stuck</div>
          </div>
          <button type="button" class="ss-toggle-pill" data-ss="autohint-toggle">ON</button>
        </div>
        <div class="ss-modal-actions">
          <button type="button" class="ss-btn ss-btn-keep" data-ss="new-cancel">Keep Playing</button>
          <button type="button" class="ss-btn ss-btn-confirm-new" data-ss="new-confirm">New Game</button>
        </div>
      </div>
    </div>

    <div class="ss-modal-backdrop" data-ss="new-confirm-modal">
      <div class="ss-modal-card">
        <h2 class="ss-modal-title">⚠️ Start a Brand-New Game?</h2>
        <p class="ss-modal-sub">This will clear your current cards and deal a brand-new game. Are you sure?</p>
        <div class="ss-modal-actions">
          <button type="button" class="ss-btn ss-btn-keep" data-ss="new-final-no">No</button>
          <button type="button" class="ss-btn ss-btn-confirm-new" data-ss="new-final-yes">Yes</button>
        </div>
      </div>
    </div>

    <div class="ss-modal-backdrop" data-ss="stuck-modal">
      <div class="ss-modal-card">
        <h2 class="ss-modal-title">This one's tricky</h2>
        <p class="ss-modal-sub">Would you like to go back to a better spot, or start a fresh game?</p>
        <div class="ss-stuck-actions">
          <button type="button" class="ss-btn ss-btn-new" data-ss="stuck-back">↩️ Go Back to a Better Spot</button>
          <button type="button" class="ss-btn ss-btn-undo" data-ss="stuck-fresh">🃏 Fresh Game</button>
          <button type="button" class="ss-btn ss-btn-confirm-new ss-stuck-close" data-ss="stuck-close">Keep Looking</button>
        </div>
      </div>
    </div>

    <div class="ss-modal-backdrop" data-ss="win-modal">
      <div class="ss-modal-card">
        <h2 class="ss-modal-title">🎉 Well Done!</h2>
        <p class="ss-modal-sub" data-ss="win-summary">You completed all 8 suits!</p>
        <div class="ss-modal-actions">
          <button type="button" class="ss-btn ss-btn-new" data-ss="win-play-again">🃏 Play Another Game</button>
        </div>
      </div>
    </div>
  `;
  mountEl.appendChild(root);

  function applyLockedCardDarknessClass() {
    root.classList.remove('locked-light', 'locked-medium', 'locked-dark', 'locked-very_dark');
    root.classList.add(`locked-${lockedCardDarkness}`);
  }
  applyLockedCardDarknessClass();

  const q = (name) => root.querySelector(`[data-ss="${name}"]`);
  const boardEl        = q('board');
  const stockBtn       = q('stock-btn');
  const stockCards     = q('stock-cards');
  const stockTitle     = q('stock-title');
  const stockSub       = q('stock-sub');
  const foundTray      = q('found-tray');
  const undoBtn        = q('undo-btn');
  const hintBtn        = q('hint-btn');
  const autoBtn        = q('auto-btn');
  const newBtn         = q('new-btn');
  const exitBtn        = q('exit');
  const soundBtn       = q('sound-btn');
  const suitsVal       = q('suits-val');
  const toastEl        = q('toast');
  const hintArrowSvg   = q('hint-arrow');
  const flightLayer    = q('flight-layer');
  const dragLayer      = q('drag-layer');
  const confettiCanvas = q('confetti');
  const newModal        = q('new-modal');
  const newConfirmModal = q('new-confirm-modal');
  const winModal        = q('win-modal');
  const stuckModal      = q('stuck-modal');
  const stuckBackBtn    = q('stuck-back');
  let stuckOpenedAtMs = 0;
  let newModalOpenedAtMs = 0;
  let newConfirmOpenedAtMs = 0;
  let dealSessionId = 0;
  let winnableCheckTimer = null;
  const winSummary     = q('win-summary');
  const relaxedToggleBtn  = q('relaxed-toggle');
  const autoHintToggleBtn = q('autohint-toggle');

  // Create 10 permanent column containers
  const colEls = [];
  for (let i = 0; i < 10; i++) {
    const colEl = document.createElement('div');
    colEl.className = 'ss-col';
    colEl.dataset.col = String(i);
    const slot = document.createElement('div');
    slot.className = 'ss-slot-outline';
    colEl.appendChild(slot);
    boardEl.appendChild(colEl);
    colEls.push(colEl);
  }

  function notifyActivity() {
    lastPlayerTouchMs = Date.now();
    opts.onActivity?.();
  }

  function isActivelyPlayingBoardNow() {
    if (destroyed || !gameState || gameState.completed.length >= 8) return false;
    if (isAnimating || gesture?.isDragging) return false;
    if (newModal.classList.contains('open') || newConfirmModal?.classList.contains('open') || stuckModal.classList.contains('open') || winModal.classList.contains('open')) return false;
    if (document.visibilityState !== 'visible') return false;
    if (document.body.classList.contains('screen-dimmed')) return false;
    if (root.offsetParent === null) return false;
    if (Date.now() - lastPlayerTouchMs > 120000) return false;
    return true;
  }

  function getDayAndBucketKeys() {
    const d = new Date();
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    const h = d.getHours();
    const bucket = h < 12 ? 'morning' : h < 17 ? 'afternoon' : h < 21 ? 'evening' : 'night';
    return { dayKey: `${y}-${m}-${day}`, bucket };
  }

  function isInFlowState() {
    return (
      adaptiveStats.totalMoves >= 30 &&
      adaptiveStats.recentWindow.length >= 8 &&
      getAdaptivePerformanceRatio(adaptiveStats) <= 0.65
    );
  }

  function recordAdaptiveError() {
    if (!gameState) return;
    // Exclude dead-board states (where dealing is the only option) so baseline isn't skewed
    if (!findBestHintMove(gameState.tableau)) return;
    failedAttemptsSinceMove++;
    adaptiveStats.pendingMoveErrors = Math.min(4, (adaptiveStats.pendingMoveErrors || 0) + 1);
  }

  function recordSuccessfulMoveForAutoHint() {
    const errs = Math.min(4, adaptiveStats.pendingMoveErrors || 0);
    adaptiveStats.pendingMoveErrors = 0;
    adaptiveStats.recentWindow.push(errs);
    if (adaptiveStats.recentWindow.length > 12) adaptiveStats.recentWindow.shift();

    adaptiveStats.totalMoves += 1;
    adaptiveStats.totalErrors += errs;
    adaptiveStats.blockMoves += 1;
    adaptiveStats.blockErrors += errs;

    const { dayKey, bucket } = getDayAndBucketKeys();
    const dayRec = adaptiveStats.daily[dayKey] || {
      moves: 0,
      errors: 0,
      buckets: { morning: [0, 0], afternoon: [0, 0], evening: [0, 0], night: [0, 0] }
    };
    dayRec.moves += 1;
    dayRec.errors += errs;
    if (!dayRec.buckets[bucket]) dayRec.buckets[bucket] = [0, 0];
    dayRec.buckets[bucket][0] += 1;
    dayRec.buckets[bucket][1] += errs;
    adaptiveStats.daily[dayKey] = dayRec;

    if (adaptiveStats.blockMoves >= 20) {
      const blockRate = adaptiveStats.blockErrors / adaptiveStats.blockMoves;
      if (adaptiveStats.totalMoves >= 25) {
        adaptiveStats.baselineErrorRate = Math.max(
          0.1,
          Math.min(2.5, adaptiveStats.baselineErrorRate * 0.8 + blockRate * 0.2)
        );
      }
      adaptiveStats.blockMoves = 0;
      adaptiveStats.blockErrors = 0;
    }

    adaptiveDirtyCount += 1;
    saveAdaptiveStats(false);

    activePlaySinceMoveSec = 0;
    failedAttemptsSinceMove = 0;
    autoHintShownForCurrentMove = false;
    sameHintKey = '';
    sameHintCount = 0;
  }

  function resetAutoHintClockOnly(clearPendingErrors = false) {
    if (clearPendingErrors) adaptiveStats.pendingMoveErrors = 0;
    activePlaySinceMoveSec = 0;
    failedAttemptsSinceMove = 0;
    autoHintShownForCurrentMove = false;
    sameHintKey = '';
    sameHintCount = 0;
  }

  function primeDealReminderIfDead() {
    if (!gameState || gameState.completed.length >= 8) return;
    if (!findBestHintMove(gameState.tableau) && gameState.stock.length >= 10) {
      const thresholdSec = computeAdaptiveHintDelaySec(adaptiveStats, failedAttemptsSinceMove);
      activePlaySinceMoveSec = Math.max(0, thresholdSec - 12);
    }
  }

  // --- SVG HINT ARROW OVERLAY ---
  function clearHintArrow() {
    if (hintArrowSvg) hintArrowSvg.innerHTML = '';
  }

  function drawHintArrowForMove(hint) {
    if (!hintArrowSvg || !hint) return;
    const srcCards = gameState.tableau[hint.srcCol];
    const leadCard = srcCards?.[hint.cardIdx];
    const srcEl = leadCard
      ? colEls[hint.srcCol].querySelector(`[data-card-id="${leadCard.id}"]`)
      : null;
    if (!srcEl) return;

    const dstCards = gameState.tableau[hint.dstCol];
    const dstEl = dstCards.length > 0
      ? colEls[hint.dstCol].querySelector(`[data-card-id="${dstCards[dstCards.length - 1].id}"]`)
      : colEls[hint.dstCol].querySelector('.ss-slot-outline');
    if (!dstEl) return;

    const sr = srcEl.getBoundingClientRect();
    const dr = dstEl.getBoundingClientRect();
    if (!sr.width || !dr.width) return;

    // Start from the right edge of the source card's header strip so it never covers the rank number
    const x1 = sr.left + sr.width * 0.82;
    const y1 = sr.top + Math.min(20, sr.height * 0.18);
    const x2 = dr.left + dr.width * 0.5;
    // Stop just above a destination card so its number stays readable; point inside an empty space
    const y2 = dstCards.length > 0 ? dr.top - 4 : dr.top + Math.min(44, dr.height * 0.42);

    const dx = Math.abs(x2 - x1);
    const archLift = Math.min(110, Math.max(46, dx * 0.22));
    const cx = (x1 + x2) / 2;
    const cy = Math.max(24, Math.min(y1, y2) - archLift);

    const d = `M ${x1.toFixed(1)} ${y1.toFixed(1)} Q ${cx.toFixed(1)} ${cy.toFixed(1)} ${x2.toFixed(1)} ${y2.toFixed(1)}`;
    hintArrowSvg.innerHTML = `
      <defs>
        <marker id="${arrowMarkerId}" viewBox="0 0 14 14" refX="10" refY="7" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
          <path d="M 1 1.5 L 12.5 7 L 1 12.5 L 3.8 7 Z" fill="#fde047" stroke="#052e16" stroke-width="1.4" stroke-linejoin="round"/>
        </marker>
      </defs>
      <path class="ss-hint-arrow-shadow" d="${d}" fill="none"/>
      <path class="ss-hint-arrow-line" d="${d}" fill="none" marker-end="url(#${arrowMarkerId})"/>
    `;
  }

  // Slight horizontal curve ensures non-zero SVG bounding-box width so Chromium/Android WebView drop-shadow never clips it
  function drawHintArrowForDeal() {
    if (!hintArrowSvg || !stockBtn) return;
    const sr = stockBtn.getBoundingClientRect();
    if (!sr.width) return;
    const x1 = sr.left + sr.width * 0.5 + 34;
    const y1 = Math.max(24, sr.top - 78);
    const cx = sr.left + sr.width * 0.5 + 10;
    const cy = sr.top - 42;
    const x2 = sr.left + sr.width * 0.5;
    const y2 = sr.top - 12;
    const d = `M ${x1.toFixed(1)} ${y1.toFixed(1)} Q ${cx.toFixed(1)} ${cy.toFixed(1)} ${x2.toFixed(1)} ${y2.toFixed(1)}`;
    hintArrowSvg.innerHTML = `
      <defs>
        <marker id="${arrowMarkerId}" viewBox="0 0 14 14" refX="10" refY="7" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
          <path d="M 1 1.5 L 12.5 7 L 1 12.5 L 3.8 7 Z" fill="#fde047" stroke="#052e16" stroke-width="1.4" stroke-linejoin="round"/>
        </marker>
      </defs>
      <path class="ss-hint-arrow-shadow" d="${d}" fill="none"/>
      <path class="ss-hint-arrow-line" d="${d}" fill="none" marker-end="url(#${arrowMarkerId})"/>
    `;
  }

  function refreshActiveHintArrow() {
    if (gesture?.isDragging) {
      if (activeDealHint) {
        drawHintArrowForDeal();
      } else {
        clearHintArrow();
      }
      return;
    }
    if (activeHint) {
      drawHintArrowForMove(activeHint);
    } else if (activeDealHint) {
      drawHintArrowForDeal();
    } else {
      clearHintArrow();
    }
  }

  function showMoveHintToast(hint) {
    if (!hint || !gameState) return;
    const srcColCards = gameState.tableau[hint.srcCol] || [];
    const lead = srcColCards[hint.cardIdx];
    if (!lead) return;
    const leadLabel = `${RANK_LABELS[lead.rank]}${SUIT_META[lead.suit].symbol}`;
    const tail = srcColCards[srcColCards.length - 1];
    const moveLabel = (srcColCards.length - hint.cardIdx > 1 && tail)
      ? `${leadLabel}–${RANK_LABELS[tail.rank]}${SUIT_META[tail.suit].symbol}`
      : leadLabel;
    const dstCards = gameState.tableau[hint.dstCol];
    const dstLabel = dstCards.length > 0
      ? `${RANK_LABELS[dstCards[dstCards.length - 1].rank]}${SUIT_META[dstCards[dstCards.length - 1].suit].symbol}`
      : 'empty space';
    showToast(
      `💡 Move ${moveLabel} onto ${dstLabel}`,
      0,
      () => commitMove(hint.srcCol, hint.cardIdx, hint.dstCol, true),
      'Move it'
    );
  }

  function showDealHint() {
    activeHint = null;
    activeDealHint = true;
    root.querySelectorAll('.is-hint-src, .is-hint-dest').forEach(el => {
      el.classList.remove('is-hint-src', 'is-hint-dest');
    });
    stockBtn.classList.add('is-hint-deal');
    drawHintArrowForDeal();
    showToast('Ready for some new cards?', 0, () => handleDealClick(), '🃏 Deal 10 Cards');
    toastEl.classList.add('is-deal-prompt');
  }

  let toastAction = null;
  toastEl.addEventListener('click', () => {
    if (typeof toastAction === 'function') {
      const fn = toastAction;
      toastAction = null;
      toastEl.classList.remove('is-actionable', 'is-nudging', 'is-deal-prompt');
      fn();
    }
  });

  function showToast(msg, durationMs = 2400, onTap = null, ctaLabel = null) {
    clearTimeout(toastTimer);
    clearTimeout(hintNudgeTimer);
    hintNudgeTimer = null;
    hintToastPersistent = durationMs <= 0;
    toastAction = typeof onTap === 'function' ? onTap : null;
    toastEl.classList.remove('is-nudging', 'is-deal-prompt');
    toastEl.classList.toggle('is-actionable', !!toastAction);

    toastEl.innerHTML = '';
    const msgSpan = document.createElement('span');
    msgSpan.className = 'ss-toast-msg';
    msgSpan.textContent = msg;
    toastEl.appendChild(msgSpan);

    if (toastAction && ctaLabel) {
      const ctaSpan = document.createElement('span');
      ctaSpan.className = 'ss-toast-cta';
      ctaSpan.textContent = ctaLabel;
      toastEl.appendChild(ctaSpan);
    }

    toastEl.classList.add('show');
    if (durationMs > 0) {
      toastTimer = setTimeout(() => {
        toastEl.classList.remove('show', 'is-actionable', 'is-nudging', 'is-deal-prompt');
        toastAction = null;
        // Restore active hint banner if a temporary drop-feedback toast interrupted it
        if (activeHint) {
          showMoveHintToast(activeHint);
        } else if (activeDealHint) {
          showDealHint();
        }
      }, durationMs);
    } else if (toastAction) {
      // Gently pulse the optional CTA button after 15s (or 24s when she's in strong flow)
      const nudgeDelayMs = isInFlowState() ? 24000 : 15000;
      hintNudgeTimer = setTimeout(() => {
        if (toastAction && toastEl.classList.contains('show')) {
          toastEl.classList.add('is-nudging');
        }
      }, nudgeDelayMs);
    }
  }

  function clearHint() {
    clearTimeout(hintClearTimer);
    hintClearTimer = null;
    clearTimeout(hintNudgeTimer);
    hintNudgeTimer = null;
    activeHint = null;
    activeDealHint = false;
    toastAction = null;
    toastEl.classList.remove('is-actionable', 'is-nudging', 'is-deal-prompt');
    clearHintArrow();
    if (hintToastPersistent) {
      hintToastPersistent = false;
      clearTimeout(toastTimer);
      toastEl.classList.remove('show');
    }
    root.querySelectorAll('.is-hint-src, .is-hint-dest, .is-hint-deal').forEach(el => {
      el.classList.remove('is-hint-src', 'is-hint-dest', 'is-hint-deal');
    });
  }

  function getUnlockedSuits() {
    if (unlockMode === 'all') return [1, 2, 4];
    if (unlockMode === '1_only') return [1];
    const unlocked = [1];
    if ((Number(winsBySuits[1]) || 0) >= 2) unlocked.push(2);
    if ((Number(winsBySuits[2]) || 0) >= 2) unlocked.push(4);
    return unlocked;
  }

  function saveToStorage() {
    if (!gameState) return;
    if (canHintsFinishGame(gameState, relaxedDeal)) lastWinnableState = cloneGameState(gameState);
    if (!opts.persist) return;
    const basePayload = {
      gameState,
      lastWinnableState,
      relaxedDeal,
      autoHintEnabled,
      winsBySuits,
      soundEnabled: audio.isEnabled(),
      audioResetV298: true
    };
    for (const limit of [15, 5, 0]) {
      try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify({
          ...basePayload,
          undoStack: limit > 0 ? undoStack.slice(-limit) : []
        }));
        return;
      } catch (_) {}
    }
  }

  function loadFromStorage() {
    if (!opts.persist) return false;
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return false;
      const parsed = JSON.parse(raw);
      if (!parsed?.gameState || !Array.isArray(parsed.gameState.tableau) || parsed.gameState.tableau.length !== 10) {
        return false;
      }
      // If multi-suit mode is paused (1_only), never resume an old 2-suit or 4-suit game
      if (unlockMode === '1_only' && Number(parsed.gameState.suitsCount) !== 1) {
        return false;
      }
      gameState = parsed.gameState;
      const good = parsed.lastWinnableState;
      lastWinnableState = Array.isArray(good?.tableau) && good.startedAt === gameState.startedAt ? good : null;
      // Defensive recovery: extract any completed K->A run if saved mid-animation
      extractCompletedRuns(gameState);
      if (!opts.simpleModal) {
        if (typeof parsed.relaxedDeal === 'boolean') relaxedDeal = parsed.relaxedDeal;
        if (typeof parsed.autoHintEnabled === 'boolean') autoHintEnabled = parsed.autoHintEnabled;
      }
      if (parsed.winsBySuits && typeof parsed.winsBySuits === 'object') {
        winsBySuits = {
          1: Number(parsed.winsBySuits[1]) || 0,
          2: Number(parsed.winsBySuits[2]) || 0,
          4: Number(parsed.winsBySuits[4]) || 0
        };
      }
      // One-time migration: restore Sound ON once after moving the Sound button to top-left
      if (!parsed.audioResetV298) {
        audio.setEnabled(true);
      } else if (typeof parsed.soundEnabled === 'boolean') {
        audio.setEnabled(parsed.soundEnabled);
      }
      pendingNewSuits = unlockMode === '1_only' ? 1 : (gameState.suitsCount || opts.defaultSuits);
      undoStack = Array.isArray(parsed.undoStack)
        ? parsed.undoStack.filter(s => s && Array.isArray(s.tableau) && s.tableau.length === 10 && (!gameState.startedAt || !s.startedAt || s.startedAt === gameState.startedAt)).slice(-15)
        : [];
      return true;
    } catch (_) {
      return false;
    }
  }

  function pushUndoSnapshot() {
    undoStack.push(cloneGameState(gameState));
    if (undoStack.length > MAX_UNDO_STEPS) undoStack.shift();
  }

  // --- CARD DOM ELEMENT BUILDER ---
  function buildCardElement(card, colIdx, cardIdx, movable) {
    const el = document.createElement('div');
    const suitInfo = SUIT_META[card.suit] || SUIT_META.spades;
    el.dataset.cardId = card.id;
    el.dataset.col = String(colIdx);
    el.dataset.idx = String(cardIdx);

    if (!card.faceUp) {
      el.className = 'ss-card face-down';
      el.innerHTML = `<div class="ss-back-inner"><div class="ss-back-spider">${SPIDER_BACK_SVG}</div></div>`;
      return el;
    }

    const rankText = RANK_LABELS[card.rank] || String(card.rank);
    const suitSvg = getSuitSvg(card.suit);
    const bodyHtml = card.rank >= 11
      ? `<div class="ss-court-art">${getCourtArtSvg(card.rank, card.suit)}</div>`
      : `<div class="ss-center-pip">${suitSvg}</div>`;

    el.className = `ss-card face-up suit-${suitInfo.color}${movable ? ' movable' : ' locked'}`;
    el.innerHTML = `
      <div class="ss-card-head">
        <span class="ss-rank">${rankText}</span>
        <span class="ss-suit-mini">${suitSvg}</span>
      </div>
      <div class="ss-card-body">${bodyHtml}</div>
    `;
    return el;
  }

  // --- TWO-TIER DYNAMIC PER-COLUMN SPACING (PROTECT PLAYABLE CARDS; ONLY FOLD LOCKED RUNS ON OVERFLOW) ---
  function computeColumnOffsets(cards, cardWidth, availHeight) {
    if (!cards.length) {
      return { tops: [], steps: [], foldedHidden: new Set(), foldBadges: new Map(), upStep: 44 };
    }
    const cardHeight = cardWidth * 1.08;
    const maxStackH = Math.max(cardHeight + 12, availHeight - 10);
    const lastIdx = cards.length - 1;
    const movableStart = getTopOfMovableRun([cards], 0, lastIdx);

    const baseDownStep = Math.max(6, Math.min(10, Math.round(cardHeight * 0.08)));
    const baseUpStep   = Math.max(28, Math.min(46, Math.round(cardHeight * 0.36)));

    let downStep    = baseDownStep;
    let lockedStep  = baseUpStep;
    let movableStep = baseUpStep;
    const foldedHidden = new Set();
    const foldBadges   = new Map();

    const stepForIndex = (i, dStep, lStep, mStep) => {
      if (!cards[i].faceUp) return dStep;
      if (i < movableStart) {
        if (foldedHidden.has(i)) return 0;
        if (foldBadges.has(i)) return Math.max(lStep, 22);
        return lStep;
      }
      return mStep;
    };

    const calcTotalH = (dStep, lStep, mStep) => {
      let h = cardHeight;
      for (let i = 0; i < lastIdx; i++) {
        h += stepForIndex(i, dStep, lStep, mStep);
      }
      return h;
    };

    let numDown = 0;
    let numLocked = 0;
    let numMovable = 0;
    for (let i = 0; i < lastIdx; i++) {
      if (!cards[i].faceUp) numDown++;
      else if (i < movableStart) numLocked++;
      else numMovable++;
    }

    // 1. Compress face-down backs first (keeping >= 6px so hidden stacks remain distinct)
    if (calcTotalH(downStep, lockedStep, movableStep) > maxStackH && numDown > 0) {
      const over = calcTotalH(downStep, lockedStep, movableStep) - maxStackH;
      downStep = Math.max(6, downStep - Math.ceil(over / numDown));
    }

    // 2. Compress locked face-up cards next so playable/movable cards stay large
    if (calcTotalH(downStep, lockedStep, movableStep) > maxStackH && numLocked > 0) {
      const over = calcTotalH(downStep, lockedStep, movableStep) - maxStackH;
      lockedStep = Math.max(13, lockedStep - Math.ceil(over / numLocked));
    }

    // 3. Overflow fallback: fold ONLY the interior of long LOCKED same-suit descending runs (4+ cards)
    //    Playable/movable cards are NEVER folded, so hints and mid-run splits always stay 100% visible.
    if (calcTotalH(downStep, lockedStep, movableStep) > maxStackH && movableStart >= 4) {
      let runStart = 0;
      while (runStart < movableStart) {
        if (!cards[runStart].faceUp) {
          runStart++;
          continue;
        }
        let runEnd = runStart;
        while (
          runEnd + 1 < movableStart &&
          cards[runEnd + 1].faceUp &&
          cards[runEnd].suit === cards[runEnd + 1].suit &&
          cards[runEnd].rank === cards[runEnd + 1].rank + 1
        ) {
          runEnd++;
        }
        const runLen = runEnd - runStart + 1;
        if (runLen >= 4) {
          for (let k = runStart + 1; k < runEnd; k++) {
            foldedHidden.add(k);
          }
          foldBadges.set(runStart, runLen - 2);
        }
        runStart = runEnd + 1;
      }

      // If folding locked runs freed up extra room, relax lockedStep back up for better legibility
      if (foldedHidden.size > 0) {
        let regularLocked = 0;
        let fixedLockedH = 0;
        for (let i = 0; i < Math.min(lastIdx, movableStart); i++) {
          if (!cards[i].faceUp || foldedHidden.has(i)) continue;
          if (foldBadges.has(i)) fixedLockedH += Math.max(22, 0);
          else regularLocked++;
        }
        if (regularLocked > 0) {
          const availForRegularLocked = maxStackH - cardHeight - numDown * downStep - numMovable * movableStep - fixedLockedH;
          lockedStep = Math.max(13, Math.min(baseUpStep, Math.floor(availForRegularLocked / regularLocked)));
        }
      }
    }

    // 4. Smoothly compress movable cards if the column still exceeds available height
    if (calcTotalH(downStep, lockedStep, movableStep) > maxStackH && numMovable > 0) {
      const over = calcTotalH(downStep, lockedStep, movableStep) - maxStackH;
      movableStep = Math.max(18, movableStep - Math.ceil(over / numMovable));
    }

    // 5. Final proportional clamp for extreme 18+ fragmented columns (never collide with dock)
    const totalH = calcTotalH(downStep, lockedStep, movableStep);
    if (totalH > maxStackH && cards.length > 1) {
      const scale = Math.max(12, maxStackH - cardHeight) / Math.max(1, totalH - cardHeight);
      downStep    = Math.max(4, downStep * scale);
      lockedStep  = Math.max(10, lockedStep * scale);
      movableStep = Math.max(14, movableStep * scale);
    }

    const tops = [0];
    const steps = [];
    let y = 0;
    for (let i = 0; i < lastIdx; i++) {
      const s = stepForIndex(i, downStep, lockedStep, movableStep);
      steps.push(Math.floor(s));
      y += s;
      tops.push(Math.round(y));
    }
    // Bottom card always has its full unobstructed card face, so never shrink its rank
    steps.push(48);

    return {
      tops,
      steps,
      foldedHidden,
      foldBadges,
      upStep: Math.floor(Math.min(lockedStep, movableStep))
    };
  }

  function layoutAllColumnPositions() {
    const boardHeight = boardEl.clientHeight || 500;
    const padTop = parseFloat(getComputedStyle(boardEl).paddingTop) || 8;
    const padBottom = parseFloat(getComputedStyle(boardEl).paddingBottom) || 14;
    const availH = Math.max(140, boardHeight - padTop - padBottom);

    for (let colIdx = 0; colIdx < 10; colIdx++) {
      const colEl = colEls[colIdx];
      const cards = gameState.tableau[colIdx];
      const cardWidth = colEl.clientWidth || 90;
      const { tops, steps, foldedHidden, foldBadges, upStep } = computeColumnOffsets(cards, cardWidth, availH);
      colEl.style.setProperty('--ss-col-up-step', `${Math.max(12, upStep)}px`);
      const cardDomList = colEl.querySelectorAll('.ss-card');
      cardDomList.forEach((el, i) => {
        const isFolded = foldedHidden.has(i);
        const badgeCount = foldBadges.get(i) || 0;
        el.classList.toggle('is-locked-folded', isFolded);
        el.classList.toggle('is-locked-fold-head', badgeCount > 0);
        el.style.top = `${tops[i] ?? 0}px`;
        el.style.zIndex = String(i + 2);
        el.style.setProperty('--ss-card-step', `${Math.max(12, steps[i] ?? 44)}px`);

        const headEl = el.querySelector('.ss-card-head');
        if (headEl) {
          let pill = headEl.querySelector('.ss-locked-fold-pill');
          if (badgeCount > 0) {
            if (!pill) {
              pill = document.createElement('span');
              pill.className = 'ss-locked-fold-pill';
              const suitMini = headEl.querySelector('.ss-suit-mini');
              headEl.insertBefore(pill, suitMini || null);
            }
            pill.textContent = `⋮ ${badgeCount}`;
            pill.title = `${badgeCount} locked cards in sequence`;
          } else if (pill) {
            pill.remove();
          }
        }
      });
    }
    refreshActiveHintArrow();
  }

  function renderHeaderAndDock() {
    suitsVal.textContent = `${gameState.completed.length} of 8 done`;
    undoBtn.disabled = undoStack.length === 0;
    if (autoBtn) {
      autoBtn.style.display = canAutoFinishGame(gameState) ? 'inline-flex' : 'none';
    }
    soundBtn.textContent = audio.isEnabled() ? '🔊 Sound ON' : '🔇 Muted';

    // Stock pile (fanned red spider decks: 5 -> 0)
    const dealsLeft = Math.floor(gameState.stock.length / 10);
    stockBtn.disabled = dealsLeft === 0;
    stockCards.innerHTML = '';
    if (dealsLeft === 0) {
      stockCards.innerHTML = `<div class="ss-stock-empty-slot">Empty</div>`;
      stockTitle.textContent = 'No Deals Left';
      stockSub.textContent = 'All 104 cards dealt';
    } else {
      for (let i = 0; i < dealsLeft; i++) {
        const cardBack = document.createElement('div');
        cardBack.className = 'ss-stock-pile-card';
        cardBack.style.left = `${i * 10}px`;
        cardBack.style.zIndex = String(i + 1);
        cardBack.innerHTML = `<div class="ss-back-inner"><div class="ss-back-spider">${SPIDER_BACK_SVG}</div></div>`;
        stockCards.appendChild(cardBack);
      }
      stockTitle.textContent = 'Deal Cards';
      stockSub.textContent = dealsLeft === 1 ? '1 deal left' : `${dealsLeft} deals left`;
    }

    // Reserve right foundation space via visibility so center buttons never shift under Col 10
    foundTray.innerHTML = '';
    const foundWrap = foundTray.parentElement;
    if (gameState.completed.length === 0) {
      if (foundWrap) foundWrap.style.visibility = 'hidden';
    } else {
      if (foundWrap) foundWrap.style.visibility = 'visible';
      gameState.completed.forEach((suit, idx) => {
        const info = SUIT_META[suit] || SUIT_META.spades;
        const fc = document.createElement('div');
        fc.className = `ss-found-card suit-${info.color}`;
        fc.style.right = `${(gameState.completed.length - 1 - idx) * 14}px`;
        fc.style.zIndex = String(idx + 1);
        fc.innerHTML = `
          <div class="ss-found-top"><span>K</span><span>${info.symbol}</span></div>
          <div class="ss-found-pip">${getSuitSvg(suit)}</div>
        `;
        foundTray.appendChild(fc);
      });
    }
  }

  function renderBoard(hiddenCardIds = null) {
    for (let colIdx = 0; colIdx < 10; colIdx++) {
      const colEl = colEls[colIdx];
      const slot = colEl.firstElementChild;
      colEl.innerHTML = '';
      colEl.appendChild(slot);
      colEl.classList.remove('is-drop-target', 'is-hint-dest');

      const cards = gameState.tableau[colIdx];
      if (cards.length > 0 && !cards[cards.length - 1].faceUp) {
        cards[cards.length - 1].faceUp = true;
      }
      cards.forEach((card, cardIdx) => {
        const movable = card.faceUp && isMovableStack(gameState.tableau, colIdx, cardIdx);
        const cardEl = buildCardElement(card, colIdx, cardIdx, movable);
        if (hiddenCardIds && hiddenCardIds.has(card.id)) {
          cardEl.style.opacity = '0';
        }
        colEl.appendChild(cardEl);
      });
    }
    layoutAllColumnPositions();
    renderHeaderAndDock();
  }

  // --- SMOOTH FLIGHT ANIMATIONS ---
  function animateStackFlight(cards, startRects, dstCol, onDone) {
    if (!cards.length || !startRects.length) {
      onDone?.();
      return;
    }
    const dstColEl = colEls[dstCol];
    const dstCardEls = cards.map(c => dstColEl.querySelector(`[data-card-id="${c.id}"]`)).filter(Boolean);
    if (!dstCardEls.length) {
      onDone?.();
      return;
    }

    const firstStart = startRects[0];
    const firstEnd = dstCardEls[0].getBoundingClientRect();
    const stackWrap = document.createElement('div');
    stackWrap.className = 'ss-flying-stack';
    stackWrap.style.width = `${firstStart.width}px`;
    stackWrap.style.transform = `translate3d(${firstStart.left}px, ${firstStart.top}px, 0)`;

    const flyStep = cards.length > 1 ? Math.min(26, Math.floor(150 / (cards.length - 1))) : 0;
    cards.forEach((card, i) => {
      const clone = buildCardElement(card, dstCol, i, true);
      clone.style.position = 'absolute';
      clone.style.left = '0';
      clone.style.top = `${i * flyStep}px`;
      clone.style.width = `${firstStart.width}px`;
      clone.style.zIndex = String(i + 1);
      stackWrap.appendChild(clone);
    });

    flightLayer.appendChild(stackWrap);
    void stackWrap.offsetWidth;

    stackWrap.style.transition = 'transform 220ms cubic-bezier(0.22, 1, 0.36, 1)';
    stackWrap.style.transform = `translate3d(${firstEnd.left}px, ${firstEnd.top}px, 0)`;

    let finished = false;
    const finish = () => {
      if (finished) return;
      finished = true;
      stackWrap.remove();
      dstCardEls.forEach(el => { el.style.opacity = ''; });
      onDone?.();
    };
    stackWrap.addEventListener('transitionend', finish, { once: true });
    setTimeout(finish, 260);
  }

  function animateCompletedSuitFlight(completedRuns) {
    if (!completedRuns || !completedRuns.length) return;
    audio.playSuitComplete();
    const trayRect = foundTray.getBoundingClientRect();

    completedRuns.forEach((run, i) => {
      const colRect = colEls[run.colIdx].getBoundingClientRect();
      const card = { id: `fly_done_${Date.now()}_${i}`, suit: run.suit, rank: 13, faceUp: true };
      const el = buildCardElement(card, run.colIdx, 0, true);
      el.classList.add('ss-flying-stack');
      el.style.position = 'fixed';
      el.style.left = '0';
      el.style.top = '0';
      el.style.width = `${colRect.width}px`;
      el.style.transform = `translate3d(${colRect.left}px, ${colRect.top + 60}px, 0) scale(1.06)`;
      el.style.zIndex = String(70 + i);
      flightLayer.appendChild(el);
      void el.offsetWidth;

      const destX = trayRect.right - colRect.width * 0.65;
      const destY = trayRect.top + 4;
      el.style.transition = 'transform 460ms cubic-bezier(0.22, 1, 0.36, 1), opacity 460ms ease';
      el.style.transform = `translate3d(${destX}px, ${destY}px, 0) scale(0.55)`;
      el.style.opacity = '0.25';
      setTimeout(() => el.remove(), 500);
    });

    const suitName = SUIT_META[completedRuns[completedRuns.length - 1].suit]?.label || 'Suit';
    showToast(`✨ ${suitName} Completed! (${gameState.completed.length} of 8)`, 3000);
  }

  function checkVictoryAndCelebrate() {
    if (gameState.completed.length < 8) return;
    audio.playVictory();
    const sKey = [1, 2, 4].includes(gameState.suitsCount) ? gameState.suitsCount : 1;
    const prevUnlocked = getUnlockedSuits();
    winsBySuits[sKey] = (Number(winsBySuits[sKey]) || 0) + 1;
    saveToStorage();
    const nextUnlocked = getUnlockedSuits();
    let unlockNote = '';
    if (nextUnlocked.includes(2) && !prevUnlocked.includes(2)) {
      unlockNote = ' 🏆 You unlocked 2 Suits (Medium)!';
    } else if (nextUnlocked.includes(4) && !prevUnlocked.includes(4)) {
      unlockNote = ' 🏆 You unlocked 4 Suits (Classic)!';
    }
    winSummary.textContent = `You completed all 8 suits in ${gameState.moves} moves (Score: ${gameState.score})!${unlockNote}`;
    winModal.classList.add('open');
    startConfetti();
    opts.onWin?.({
      suitsCount: gameState.suitsCount,
      moves: gameState.moves,
      score: gameState.score,
      elapsedSec: Math.max(1, Math.round((Date.now() - (gameState.startedAt || Date.now())) / 1000))
    });
  }

  function startConfetti() {
    stopConfetti();
    const ctx = confettiCanvas.getContext('2d');
    if (!ctx) return;
    confettiCanvas.width = root.clientWidth;
    confettiCanvas.height = root.clientHeight;
    const colors = ['#fde047', '#4ade80', '#38bdf8', '#f87171', '#ffffff', '#fb923c'];
    const pieces = Array.from({ length: 85 }, () => ({
      x: Math.random() * confettiCanvas.width,
      y: -20 - Math.random() * 260,
      w: 8 + Math.random() * 8,
      h: 5 + Math.random() * 6,
      vx: (Math.random() - 0.5) * 3.2,
      vy: 2.2 + Math.random() * 3.6,
      rot: Math.random() * Math.PI * 2,
      vrot: (Math.random() - 0.5) * 0.14,
      color: colors[Math.floor(Math.random() * colors.length)]
    }));

    const startMs = Date.now();
    const tick = () => {
      if (destroyed || Date.now() - startMs > 6500) {
        ctx.clearRect(0, 0, confettiCanvas.width, confettiCanvas.height);
        confettiRaf = null;
        return;
      }
      ctx.clearRect(0, 0, confettiCanvas.width, confettiCanvas.height);
      pieces.forEach(p => {
        p.x += p.vx;
        p.y += p.vy;
        p.rot += p.vrot;
        if (p.y > confettiCanvas.height + 20) {
          p.y = -15;
          p.x = Math.random() * confettiCanvas.width;
        }
        ctx.save();
        ctx.translate(p.x, p.y);
        ctx.rotate(p.rot);
        ctx.fillStyle = p.color;
        ctx.fillRect(-p.w / 2, -p.h / 2, p.w, p.h);
        ctx.restore();
      });
      confettiRaf = requestAnimationFrame(tick);
    };
    confettiRaf = requestAnimationFrame(tick);
  }

  function stopConfetti() {
    if (confettiRaf) {
      cancelAnimationFrame(confettiRaf);
      confettiRaf = null;
    }
    const ctx = confettiCanvas.getContext('2d');
    if (ctx) ctx.clearRect(0, 0, confettiCanvas.width, confettiCanvas.height);
  }

  // --- EXECUTE MOVE (WITH OPTIONAL FLIGHT ANIMATION) ---
  function commitMove(srcCol, cardIdx, dstCol, animateFlight = false) {
    if (isAnimating) return false;
    if (!canDropStackOnColumn(gameState.tableau, srcCol, cardIdx, dstCol)) return false;

    recordSuccessfulMoveForAutoHint();
    coveredTapsSinceMove = 0;
    clearHint();
    notifyActivity();

    const movingCards = gameState.tableau[srcCol].slice(cardIdx);
    const startRects = animateFlight
      ? movingCards.map(c => colEls[srcCol].querySelector(`[data-card-id="${c.id}"]`)?.getBoundingClientRect()).filter(Boolean)
      : [];

    const willAnimate = animateFlight && startRects.length === movingCards.length;
    pushUndoSnapshot();
    const res = applyMove(gameState, srcCol, cardIdx, dstCol, { deferCompletion: willAnimate });
    if (!res) {
      undoStack.pop();
      return false;
    }

    audio.playCardSlide();
    if (!gameState.countedInStats) {
      gameState.countedInStats = true;
      undoStack.forEach(s => { s.countedInStats = true; });
      opts.onGameStarted?.({ suitsCount: gameState.suitsCount });
    }
    saveToStorage();
    const snapMeta = () => ({
      suitsCount: gameState.suitsCount,
      completed: gameState.completed.length,
      moves: gameState.moves,
      dealsLeft: Math.floor(gameState.stock.length / 10)
    });
    opts.onStatsEvent?.('move', snapMeta());

    if (willAnimate) {
      isAnimating = true;
      const hiddenIds = new Set(movingCards.map(c => c.id));
      renderBoard(hiddenIds);
      animateStackFlight(movingCards, startRects, dstCol, () => {
        isAnimating = false;
        const completedRuns = extractCompletedRuns(gameState);
        if (completedRuns.length) {
          saveToStorage();
          renderBoard();
          opts.onStatsEvent?.('suit_completed', { ...snapMeta(), count: completedRuns.length });
          animateCompletedSuitFlight(completedRuns);
          checkVictoryAndCelebrate();
        }
        primeDealReminderIfDead();
      });
    } else {
      renderBoard();
      if (res.completedRuns.length) {
        opts.onStatsEvent?.('suit_completed', { ...snapMeta(), count: res.completedRuns.length });
        animateCompletedSuitFlight(res.completedRuns);
        checkVictoryAndCelebrate();
      }
      primeDealReminderIfDead();
    }
    return true;
  }

  function shakeCardEl(colIdx, cardIdx) {
    const card = gameState.tableau[colIdx]?.[cardIdx];
    if (!card) return;
    const el = colEls[colIdx]?.querySelector(`[data-card-id="${card.id}"]`);
    if (!el) return;
    el.classList.remove('is-shake');
    void el.offsetWidth;
    el.classList.add('is-shake');
    setTimeout(() => el.classList.remove('is-shake'), 380);
  }

  function tryAutoMoveByTap(colIdx, cardIdx) {
    // If a hint is active, tapping anywhere on the hinted source stack OR its glowing destination runs that move
    if (activeHint) {
      const tappedHintSrc = colIdx === activeHint.srcCol && cardIdx >= activeHint.cardIdx;
      const dstColCards = gameState.tableau[activeHint.dstCol];
      const tappedHintDst = colIdx === activeHint.dstCol && cardIdx === dstColCards.length - 1;
      if (tappedHintSrc || tappedHintDst) {
        return commitMove(activeHint.srcCol, activeHint.cardIdx, activeHint.dstCol, true);
      }
    }

    const move = findBestMoveForTap(gameState.tableau, colIdx, cardIdx);
    if (!move) {
      recordAdaptiveError();
      audio.playSoftThud();
      shakeCardEl(colIdx, cardIdx);
      if (!findBestHintMove(gameState.tableau) && gameState.stock.length >= 10) {
        showDealHint();
      } else {
        const lead = gameState.tableau[colIdx]?.[cardIdx];
        if (lead) {
          showToast(`No space for ${RANK_LABELS[lead.rank]} right now`, 1800);
        }
      }
      return false;
    }
    return commitMove(move.srcCol, move.cardIdx, move.dstCol, true);
  }

  // --- UNIFIED TOUCH / MOUSE GESTURE ENGINE (HOLD TO DRAG + TAP FOR BEST AUTO-MOVE) ---
  let gesture = null;

  function findBestDropColumn(dragRect, srcCol, cardIdx) {
    const dragCenterX = dragRect.left + dragRect.width / 2;

    const searchForIdx = (idx, allowEmpty, maxDistRatio) => {
      let bestCol = -1;
      let bestScore = -Infinity;
      for (let dstCol = 0; dstCol < 10; dstCol++) {
        if (!allowEmpty && gameState.tableau[dstCol].length === 0) continue;
        if (!canDropStackOnColumn(gameState.tableau, srcCol, idx, dstCol)) continue;
        const colRect = colEls[dstCol].getBoundingClientRect();
        const overlapX = Math.max(0, Math.min(dragRect.right, colRect.right) - Math.max(dragRect.left, colRect.left));
        const distX = Math.abs(dragCenterX - (colRect.left + colRect.width / 2));

        if (overlapX > 0 || distX <= dragRect.width * maxDistRatio) {
          const proximityScore = overlapX * 3 - distX;
          if (proximityScore > bestScore) {
            bestScore = proximityScore;
            bestCol = dstCol;
          }
        }
      }
      return bestCol;
    };

    // 1. Exact grabbed stack always takes priority
    const directCol = searchForIdx(cardIdx, true, 0.65);
    if (directCol >= 0) {
      return { dstCol: directCol, resolvedCardIdx: cardIdx };
    }

    // 2. Safe near-miss assist: if finger landed slightly low inside a same-suit run
    //    (e.g., grabbed 9-4 instead of 10-4) and dragged directly onto a matching rank (J),
    //    accept the whole same-suit run onto that matching card.
    const topIdx = getTopOfMovableRun(gameState.tableau, srcCol, cardIdx);
    if (topIdx < cardIdx) {
      const snappedCol = searchForIdx(topIdx, false, 0.55);
      if (snappedCol >= 0) {
        return { dstCol: snappedCol, resolvedCardIdx: topIdx };
      }
    }

    return { dstCol: -1, resolvedCardIdx: cardIdx };
  }

  function updateDropTargetHighlight(dstCol) {
    colEls.forEach((el, idx) => {
      const isTarget = idx === dstCol;
      el.classList.toggle('is-drop-target', isTarget);
      const lastCard = el.querySelector('.ss-card:last-of-type');
      if (lastCard) lastCard.classList.toggle('is-drop-highlight', isTarget);
    });
  }

  function clearValidDropHighlights() {
    colEls.forEach(el => {
      el.classList.remove('is-valid-drop');
      el.querySelectorAll('.ss-card.is-valid-drop').forEach(c => c.classList.remove('is-valid-drop'));
    });
  }

  function showValidDropHighlights(srcCol, cardIdx) {
    clearValidDropHighlights();
    if (!highlightValidDrops) return;
    for (let dstCol = 0; dstCol < 10; dstCol++) {
      if (!canDropStackOnColumn(gameState.tableau, srcCol, cardIdx, dstCol)) continue;
      const col = gameState.tableau[dstCol];
      if (col.length === 0) {
        colEls[dstCol].classList.add('is-valid-drop');
      } else {
        const topCard = col[col.length - 1];
        colEls[dstCol].querySelector(`[data-card-id="${topCard.id}"]`)?.classList.add('is-valid-drop');
      }
    }
  }

  function beginDragMode() {
    if (!gesture || gesture.isDragging) return;
    gesture.isDragging = true;
    gesture.lastMoveMs = Date.now();
    clearTimeout(gesture.holdTimer);
    gesture.holdTimer = null;
    if (!activeDealHint) clearHintArrow();

    const { srcCol, cardIdx, pointerType } = gesture;
    showValidDropHighlights(srcCol, cardIdx);

    const hasAnyValidDrop = gameState.tableau.some((_, dstCol) =>
      canDropStackOnColumn(gameState.tableau, srcCol, cardIdx, dstCol)
    );
    if (!hasAnyValidDrop) {
      // Gentle dead-card or dead-board nudge so she isn't stuck holding an unplayable card
      gesture.noMoveTimer = setTimeout(() => {
        if (!gesture?.isDragging) return;
        const anyUsefulMove = !!findBestHintMove(gameState.tableau);
        if (!anyUsefulMove && gameState.stock.length >= 10) {
          showDealHint();
        } else {
          const lead = gameState.tableau[srcCol]?.[cardIdx];
          if (lead) showToast(`No space for ${RANK_LABELS[lead.rank]} right now`, 2200);
        }
      }, 1800);
    } else {
      // Gentle eye-guide if she holds a playable card motionless without spotting the green target
      gesture.holdHintTimer = setTimeout(() => {
        if (
          gesture?.isDragging &&
          gesture.hoverDstCol < 0 &&
          Date.now() - gesture.lastMoveMs >= 3000
        ) {
          showToast('Drop on a glowing green space', 2400);
        }
      }, isInFlowState() ? 7500 : 4500);
    }

    const cards = gameState.tableau[srcCol].slice(cardIdx);
    const sourceEls = cards.map(c => colEls[srcCol].querySelector(`[data-card-id="${c.id}"]`)).filter(Boolean);
    if (!sourceEls.length) return;

    const firstRect = sourceEls[0].getBoundingClientRect();
    // Modest touch lift keeps the card directly above visible while lifting clearly under a finger
    const touchLiftY = pointerType === 'touch' ? 12 : 4;
    gesture.grabOffsetX = gesture.curX - firstRect.left;
    gesture.grabOffsetY = gesture.curY - firstRect.top + touchLiftY;
    gesture.firstRect = firstRect;
    gesture.sourceEls = sourceEls;

    const stackWrap = document.createElement('div');
    stackWrap.className = 'ss-drag-stack';
    stackWrap.style.width = `${firstRect.width}px`;

    // Compact multi-card drag stacks so long runs stay cleanly on-screen above the dock
    const dragStep = cards.length > 1 ? Math.min(26, Math.floor(150 / (cards.length - 1))) : 0;
    cards.forEach((card, i) => {
      const clone = buildCardElement(card, srcCol, cardIdx + i, true);
      clone.style.position = 'absolute';
      clone.style.left = '0';
      clone.style.top = `${i * dragStep}px`;
      clone.style.width = `${firstRect.width}px`;
      clone.style.zIndex = String(i + 1);
      clone.style.setProperty('--ss-card-step', i < cards.length - 1 ? `${Math.max(16, dragStep)}px` : '48px');
      stackWrap.appendChild(clone);
      sourceEls[i].classList.add('is-dragging-hidden');
    });

    dragLayer.innerHTML = '';
    dragLayer.appendChild(stackWrap);
    gesture.dragStackEl = stackWrap;

    if (pointerType === 'touch' && navigator.vibrate) {
      try { navigator.vibrate(10); } catch (_) {}
    }
    positionDraggedStack();
  }

  function positionDraggedStack() {
    if (!gesture || !gesture.isDragging || !gesture.dragStackEl) return;
    const x = gesture.curX - gesture.grabOffsetX;
    const y = gesture.curY - gesture.grabOffsetY;
    gesture.dragX = x;
    gesture.dragY = y;
    gesture.dragStackEl.style.transform = `translate3d(${x}px, ${y}px, 0) scale(1.04)`;

    const probeRect = {
      left: x,
      right: x + gesture.firstRect.width,
      top: y,
      bottom: y + gesture.firstRect.height,
      width: gesture.firstRect.width,
      height: gesture.firstRect.height
    };
    const { dstCol, resolvedCardIdx } = findBestDropColumn(probeRect, gesture.srcCol, gesture.cardIdx);
    gesture.hoverDstCol = dstCol;
    gesture.hoverCardIdx = resolvedCardIdx;
    updateDropTargetHighlight(dstCol);
  }

  function cleanupGesture(clearVisuals = false) {
    if (!gesture) return;
    clearTimeout(gesture.holdTimer);
    clearTimeout(gesture.noMoveTimer);
    clearTimeout(gesture.holdHintTimer);
    window.removeEventListener('pointermove', onPointerMove);
    window.removeEventListener('pointerup', onPointerUp);
    window.removeEventListener('pointercancel', onPointerCancel);
    if (clearVisuals) {
      dragLayer.innerHTML = '';
      gesture.sourceEls?.forEach(el => el.classList.remove('is-dragging-hidden'));
    }
    clearValidDropHighlights();
    updateDropTargetHighlight(-1);
    gesture = null;
  }

  function onPointerMove(e) {
    if (!gesture || e.pointerId !== gesture.pointerId) return;
    if (Math.hypot(e.clientX - gesture.curX, e.clientY - gesture.curY) >= 2) {
      gesture.lastMoveMs = Date.now();
    }
    gesture.curX = e.clientX;
    gesture.curY = e.clientY;
    if (!gesture.isDragging) {
      const dx = e.clientX - gesture.startX;
      const dy = e.clientY - gesture.startY;
      if (Math.hypot(dx, dy) >= MOVE_DRAG_PX) {
        beginDragMode();
      }
    } else {
      positionDraggedStack();
    }
  }

  function onPointerUp(e) {
    if (!gesture || e.pointerId !== gesture.pointerId) return;
    const g = gesture;
    cleanupGesture(false);

    const totalMove = Math.hypot(g.curX - g.startX, g.curY - g.startY);

    // Quick tap OR slow-tap rescue (finger held slightly long without dragging anywhere)
    if (!g.isDragging || (g.hoverDstCol < 0 && totalMove < MOVE_DRAG_PX)) {
      dragLayer.innerHTML = '';
      g.sourceEls?.forEach(el => el.classList.remove('is-dragging-hidden'));
      tryAutoMoveByTap(g.srcCol, g.cardIdx);
      refreshActiveHintArrow();
      return;
    }

    // Valid drag release
    if (g.hoverDstCol >= 0) {
      dragLayer.innerHTML = '';
      g.sourceEls?.forEach(el => el.classList.remove('is-dragging-hidden'));
      const moveIdx = Number.isInteger(g.hoverCardIdx) ? g.hoverCardIdx : g.cardIdx;
      commitMove(g.srcCol, moveIdx, g.hoverDstCol, false);
      return;
    }

    // Invalid drag release -> smooth glide back home + plain-English feedback
    if (g.dragStackEl && g.firstRect) {
      recordAdaptiveError();
      opts.onStatsEvent?.('stuck_tap', {
        suitsCount: gameState.suitsCount,
        completed: gameState.completed.length,
        moves: gameState.moves,
        dealsLeft: Math.floor(gameState.stock.length / 10)
      });
      isAnimating = true;
      audio.playSoftThud();

      if (!activeDealHint) {
        const lead = gameState.tableau[g.srcCol]?.[g.cardIdx];
        if (lead) {
          const hasValid = gameState.tableau.some((_, c) => canDropStackOnColumn(gameState.tableau, g.srcCol, g.cardIdx, c));
          if (!hasValid) {
            if (!findBestHintMove(gameState.tableau) && gameState.stock.length >= 10) {
              showDealHint();
            } else {
              showToast(`No space for ${RANK_LABELS[lead.rank]} right now`, 2000);
            }
          } else if (lead.rank === 13) {
            showToast('Kings can only go in an empty space', 2200);
          } else {
            showToast(`${RANK_LABELS[lead.rank]} goes on a ${RANK_LABELS[lead.rank + 1]}`, 2000);
          }
        }
      }

      const wrap = g.dragStackEl;
      wrap.style.transition = 'transform 180ms cubic-bezier(0.22, 1, 0.36, 1)';
      wrap.style.transform = `translate3d(${g.firstRect.left}px, ${g.firstRect.top}px, 0) scale(1)`;
      let finished = false;
      const done = () => {
        if (finished) return;
        finished = true;
        wrap.remove();
        g.sourceEls?.forEach(el => el.classList.remove('is-dragging-hidden'));
        isAnimating = false;
        refreshActiveHintArrow();
      };
      wrap.addEventListener('transitionend', done, { once: true });
      setTimeout(done, 210);
    } else {
      dragLayer.innerHTML = '';
      g.sourceEls?.forEach(el => el.classList.remove('is-dragging-hidden'));
      refreshActiveHintArrow();
    }
  }

  function onPointerCancel(e) {
    if (!gesture || e.pointerId !== gesture.pointerId) return;
    cleanupGesture(true);
    refreshActiveHintArrow();
  }

  boardEl.addEventListener('pointerdown', (e) => {
    if (isAnimating || (e.pointerType === 'mouse' && e.button !== 0)) return;
    if (gesture && e.pointerId !== gesture.pointerId) {
      // Block simultaneous resting-palm touches during active drags,
      // while auto-recovering if Android WebView ever drops a pointerup event
      const staleMs = Date.now() - (gesture.lastMoveMs || gesture.startedAtMs || 0);
      if (staleMs < 4000) return;
      cleanupGesture(true);
    }
    // Reject broad resting-palm contacts on Android tablets
    if (e.pointerType === 'touch' && Math.max(e.width || 0, e.height || 0) > 70) return;

    const cardEl = e.target.closest('.ss-card.face-up');
    if (!cardEl) {
      // Allow tapping an empty glowing hinted destination column directly
      const colEl = e.target.closest('.ss-col');
      if (colEl && activeHint) {
        const dstCol = Number(colEl.dataset.col);
        if (dstCol === activeHint.dstCol && gameState.tableau[dstCol].length === 0) {
          e.preventDefault();
          commitMove(activeHint.srcCol, activeHint.cardIdx, activeHint.dstCol, true);
        }
      }
      return;
    }

    const srcCol = Number(cardEl.dataset.col);
    const cardIdx = Number(cardEl.dataset.idx);
    if (!Number.isInteger(srcCol) || !Number.isInteger(cardIdx)) return;

    notifyActivity();

    // If she taps the glowing destination card of an active hint, let it complete the hinted move
    const isHintDestTap = !!(
      activeHint &&
      srcCol === activeHint.dstCol &&
      cardIdx === gameState.tableau[activeHint.dstCol].length - 1
    );

    if (!isMovableStack(gameState.tableau, srcCol, cardIdx) && !isHintDestTap) {
      recordAdaptiveError();
      opts.onStatsEvent?.('stuck_tap', {
        suitsCount: gameState.suitsCount,
        completed: gameState.completed.length,
        moves: gameState.moves,
        dealsLeft: Math.floor(gameState.stock.length / 10)
      });
      audio.playSoftThud();
      shakeCardEl(srcCol, cardIdx);
      coveredTapsSinceMove += 1;
      if (coveredTapsSinceMove >= 2 && !activeHint && !activeDealHint) {
        opts.onStatsEvent?.('auto_hint', {
          suitsCount: gameState.suitsCount,
          completed: gameState.completed.length,
          moves: gameState.moves,
          dealsLeft: Math.floor(gameState.stock.length / 10)
        });
        handleHint(true);
      } else showToast('That card is covered. Try a white one', 2600);
      return;
    }

    e.preventDefault();
    cleanupGesture(true);
    const now = Date.now();
    gesture = {
      pointerId: e.pointerId,
      pointerType: e.pointerType || 'touch',
      srcCol,
      cardIdx,
      startX: e.clientX,
      startY: e.clientY,
      curX: e.clientX,
      curY: e.clientY,
      startedAtMs: now,
      lastMoveMs: now,
      isDragging: false,
      hoverDstCol: -1,
      hoverCardIdx: cardIdx,
      noMoveTimer: null,
      holdHintTimer: null,
      holdTimer: isMovableStack(gameState.tableau, srcCol, cardIdx)
        ? setTimeout(beginDragMode, HOLD_DRAG_MS)
        : null
    };
    window.addEventListener('pointermove', onPointerMove, { passive: true });
    window.addEventListener('pointerup', onPointerUp);
    window.addEventListener('pointercancel', onPointerCancel);
  });

  // --- DEAL 10 CARDS FROM STOCK (WITH DOUBLE-TAP COOLDOWN) ---
  function handleDealClick() {
    if (isAnimating || gameState.stock.length < 10) return;
    const now = Date.now();
    if (now - lastDealAtMs < DEAL_COOLDOWN_MS) return;
    lastDealAtMs = now;

    resetAutoHintClockOnly(false);
    clearHint();
    notifyActivity();

    if (!relaxedDeal && gameState.tableau.some(col => col.length === 0)) {
      audio.playSoftThud();
      colEls.forEach((el, idx) => {
        if (gameState.tableau[idx].length === 0) el.classList.add('is-hint-dest');
      });
      showToast('Place a card in each empty space before dealing', 3000);
      hintClearTimer = setTimeout(clearHint, 3000);
      return;
    }

    const stockRect = stockBtn.getBoundingClientRect();
    pushUndoSnapshot();
    const res = applyDealRow(gameState, relaxedDeal, { deferCompletion: true });
    if (!res.ok) {
      undoStack.pop();
      return;
    }

    isAnimating = true;
    if (!gameState.countedInStats) {
      gameState.countedInStats = true;
      undoStack.forEach(s => { s.countedInStats = true; });
      opts.onGameStarted?.({ suitsCount: gameState.suitsCount });
    }
    saveToStorage();
    const dealtIds = new Set(res.dealt.map(d => d.card.id));
    renderBoard(dealtIds);

    const myDealSession = ++dealSessionId;
    let remaining = res.dealt.length;
    res.dealt.forEach((entry, i) => {
      setTimeout(() => {
        if (destroyed || myDealSession !== dealSessionId) return;
        audio.playCardSlide();
        const dstEl = colEls[entry.colIdx].querySelector(`[data-card-id="${entry.card.id}"]`);
        if (!dstEl) {
          remaining--;
          if (remaining <= 0) finishDeal();
          return;
        }
        const endRect = dstEl.getBoundingClientRect();
        const fly = buildCardElement(entry.card, entry.colIdx, 0, true);
        fly.classList.add('ss-flying-stack');
        fly.style.position = 'fixed';
        fly.style.left = '0';
        fly.style.top = '0';
        fly.style.width = `${endRect.width}px`;
        fly.style.transform = `translate3d(${stockRect.left + 12}px, ${stockRect.top}px, 0) scale(0.65)`;
        fly.style.zIndex = String(65 + i);
        flightLayer.appendChild(fly);
        void fly.offsetWidth;

        fly.style.transition = 'transform 220ms cubic-bezier(0.22, 1, 0.36, 1)';
        fly.style.transform = `translate3d(${endRect.left}px, ${endRect.top}px, 0) scale(1)`;

        let done = false;
        const onEnd = () => {
          if (done) return;
          done = true;
          fly.remove();
          if (destroyed || myDealSession !== dealSessionId) return;
          dstEl.style.opacity = '';
          remaining--;
          if (remaining <= 0) finishDeal();
        };
        fly.addEventListener('transitionend', onEnd, { once: true });
        setTimeout(onEnd, 260);
      }, i * 36);
    });

    function finishDeal() {
      if (destroyed || myDealSession !== dealSessionId) return;
      isAnimating = false;
      lastDealAtMs = Date.now();
      const completedRuns = extractCompletedRuns(gameState);
      if (completedRuns.length) {
        saveToStorage();
        renderBoard();
        animateCompletedSuitFlight(completedRuns);
        checkVictoryAndCelebrate();
      }
      primeDealReminderIfDead();
    }
  }

  // --- UNDO (SINGLE-STEP GUARDED) ---
  let lastUndoAtMs = 0;
  function handleUndo() {
    if (isAnimating || !undoStack.length) return;
    const now = Date.now();
    if (now - lastUndoAtMs < 450) return;
    lastUndoAtMs = now;
    resetAutoHintClockOnly(false);
    clearHint();
    notifyActivity();
    const prev = undoStack.pop();
    if (!prev || !Array.isArray(prev.tableau) || prev.tableau.length !== 10) return;
    gameState = cloneGameState(prev);
    audio.playCardSlide();
    renderBoard();
    saveToStorage();
    showToast('↩️ Undid last move', 1600);
  }

  // --- HINT (CLEAR VISUAL ARROW + OPTIONAL BUTTON, NEVER STEALS CONTROL BY DEFAULT) ---
  // Unprompted hints only offer the "tricky" screen; it opens straight away when she asks for help
  function openStuckModal() {
    notifyActivity();
    clearHint();
    stuckOpenedAtMs = Date.now();
    stuckBackBtn.style.display = (lastWinnableState || undoStack.length) ? '' : 'none';
    stuckModal.classList.add('open');
    opts.onStatsEvent?.('stuck_screen', {
      suitsCount: gameState.suitsCount,
      completed: gameState.completed.length,
      moves: gameState.moves,
      dealsLeft: 0
    });
  }

  // Rewind to the last position the hints can finish from (saved with the game, so it survives a page reload)
  function goBackToFinishablePosition() {
    if (isAnimating || (!lastWinnableState && !undoStack.length)) return;
    const good = lastWinnableState;
    if (good) {
      const idx = undoStack.findIndex(u => u.moves === good.moves && u.stock.length === good.stock.length);
      undoStack.length = Math.max(0, idx);
      gameState = cloneGameState(good);
    } else {
      const idx = Math.max(0, undoStack.length - 5);
      gameState = cloneGameState(undoStack[idx]);
      undoStack.length = idx;
    }
    coveredTapsSinceMove = 0;
    resetAutoHintClockOnly(false);
    clearHint();
    notifyActivity();
    audio.playCardSlide();
    renderBoard();
    saveToStorage();
    showToast("Back we go! Tap Hint if you'd like help", 5000);
  }

  function handleHint(unprompted = false) {
    if (isAnimating) return;
    clearHint();
    notifyActivity();

    const best = findBestHintMove(gameState.tableau);
    if (!best) {
      if (gameState.stock.length >= 10) {
        const hintKey = 'deal';
        sameHintCount = (sameHintKey === hintKey) ? (sameHintCount + 1) : 1;
        sameHintKey = hintKey;
        if (hintBehavior === 'auto_move' && sameHintCount >= hintAutoMoveCount) {
          sameHintKey = '';
          sameHintCount = 0;
          showToast('✨ Dealing 10 new cards for you...', 2600);
          handleDealClick();
          return;
        }
        showDealHint();
      } else {
        if (unprompted) showToast("This one's tricky", 0, openStuckModal, 'Help me');
        else openStuckModal();
      }
      return;
    }

    const hintKey = `${best.srcCol}:${best.cardIdx}->${best.dstCol}`;
    sameHintCount = (sameHintKey === hintKey) ? (sameHintCount + 1) : 1;
    sameHintKey = hintKey;

    const srcCards = gameState.tableau[best.srcCol].slice(best.cardIdx);
    const lead = srcCards[0];
    const leadLabel = `${RANK_LABELS[lead.rank]}${SUIT_META[lead.suit].symbol}`;

    if (hintBehavior === 'auto_move' && sameHintCount >= hintAutoMoveCount) {
      sameHintKey = '';
      sameHintCount = 0;
      if (commitMove(best.srcCol, best.cardIdx, best.dstCol, true)) {
        showToast(`✨ Moved ${leadLabel} for you!`, 2600);
        return;
      }
    }

    activeHint = best;
    srcCards.forEach(c => {
      colEls[best.srcCol].querySelector(`[data-card-id="${c.id}"]`)?.classList.add('is-hint-src');
    });

    const dstCards = gameState.tableau[best.dstCol];
    if (dstCards.length === 0) {
      colEls[best.dstCol].classList.add('is-hint-dest');
    } else {
      const topDst = dstCards[dstCards.length - 1];
      colEls[best.dstCol].querySelector(`[data-card-id="${topDst.id}"]`)?.classList.add('is-hint-dest');
    }

    drawHintArrowForMove(best);
    showMoveHintToast(best);
  }

  // --- NEW GAME & OPTIONS MODAL ---
  function syncNewModalUI() {
    const unlocked = getUnlockedSuits();
    if (!unlocked.includes(pendingNewSuits)) {
      pendingNewSuits = unlocked[0] || 1;
    }
    const choicesGrid = q('suit-choices');
    if (choicesGrid) {
      choicesGrid.style.display = unlocked.length <= 1 ? 'none' : '';
      choicesGrid.style.gridTemplateColumns = `repeat(${Math.max(1, unlocked.length)}, minmax(0, 1fr))`;
    }
    root.querySelectorAll('[data-suits]').forEach(btn => {
      const s = Number(btn.dataset.suits);
      const isUnlocked = unlocked.includes(s);
      btn.style.display = isUnlocked ? '' : 'none';
      btn.classList.toggle('selected', s === pendingNewSuits);
    });
    root.querySelectorAll('.ss-toggle-row').forEach(row => {
      row.style.display = opts.simpleModal ? 'none' : '';
    });
    relaxedToggleBtn.textContent = relaxedDeal ? 'ON' : 'Classic';
    relaxedToggleBtn.classList.toggle('off', !relaxedDeal);
    if (autoHintToggleBtn) {
      autoHintToggleBtn.textContent = autoHintEnabled ? 'ON' : 'OFF';
      autoHintToggleBtn.classList.toggle('off', !autoHintEnabled);
    }
  }

  function startNewGame(suitsCount = pendingNewSuits) {
    const effectiveSuits = unlockMode === '1_only' ? 1 : suitsCount;
    resetAutoHintClockOnly(true);
    saveAdaptiveStats(true);
    clearHint();
    stopConfetti();
    newModal.classList.remove('open');
    newConfirmModal?.classList.remove('open');
    winModal.classList.remove('open');
    gameState = createFinishableGameState(effectiveSuits, relaxedDeal);
    coveredTapsSinceMove = 0;
    pendingNewSuits = gameState.suitsCount;
    undoStack = [];
    lastWinnableState = null;
    renderBoard();
    saveToStorage();
    audio.playCardSlide();
    notifyActivity();
  }

  function openNewGameModal() {
    notifyActivity();
    pendingNewSuits = unlockMode === '1_only' ? 1 : gameState.suitsCount;
    syncNewModalUI();
    newModal.classList.add('open');
  }

  function runAutoFinish() {
    if (isAnimating || !canAutoFinishGame(gameState)) return;
    let steps = 0;
    const step = () => {
      if (destroyed || gameState.completed.length >= 8 || steps >= 64) return;
      if (isAnimating) {
        setTimeout(step, 90);
        return;
      }
      const best = findBestHintMove(gameState.tableau);
      if (!best || best.score < 5000) return;
      steps++;
      if (commitMove(best.srcCol, best.cardIdx, best.dstCol, true)) {
        setTimeout(step, 210);
      }
    };
    step();
  }

  // Wire UI buttons
  stockBtn.addEventListener('click', handleDealClick);
  undoBtn.addEventListener('click', handleUndo);
  hintBtn.addEventListener('click', () => {
    autoHintShownForCurrentMove = true;
    recordAdaptiveError();
    opts.onStatsEvent?.('hint', {
      suitsCount: gameState.suitsCount,
      completed: gameState.completed.length,
      moves: gameState.moves,
      dealsLeft: Math.floor(gameState.stock.length / 10)
    });
    handleHint();
  });
  autoBtn?.addEventListener('click', runAutoFinish);
  newBtn.addEventListener('click', openNewGameModal);
  q('new-cancel').addEventListener('click', () => newModal.classList.remove('open'));
  q('new-confirm').addEventListener('click', () => {
    newModal.classList.remove('open');
    if (newConfirmModal) {
      newConfirmModal.classList.add('open');
    } else {
      startNewGame(pendingNewSuits);
    }
  });
  q('new-final-no')?.addEventListener('click', () => newConfirmModal?.classList.remove('open'));
  q('new-final-yes')?.addEventListener('click', () => startNewGame(pendingNewSuits));
  [['stuck-back', goBackToFinishablePosition], ['stuck-fresh', () => startNewGame(gameState.suitsCount)], ['stuck-close', () => {}]].forEach(([name, action]) => {
    q(name).addEventListener('click', () => {
      if (Date.now() - stuckOpenedAtMs < 500) return;
      stuckModal.classList.remove('open');
      action();
    });
  });
  q('win-play-again').addEventListener('click', () => startNewGame(gameState.suitsCount));
  soundBtn.addEventListener('click', () => {
    audio.setEnabled(!audio.isEnabled());
    renderHeaderAndDock();
    saveToStorage();
  });
  relaxedToggleBtn.addEventListener('click', () => {
    relaxedDeal = !relaxedDeal;
    syncNewModalUI();
    saveToStorage();
  });
  autoHintToggleBtn?.addEventListener('click', () => {
    autoHintEnabled = !autoHintEnabled;
    resetAutoHintClockOnly(false);
    syncNewModalUI();
    saveToStorage();
  });
  root.querySelectorAll('[data-suits]').forEach(btn => {
    btn.addEventListener('click', () => {
      pendingNewSuits = Number(btn.dataset.suits) || 1;
      syncNewModalUI();
    });
  });
  if (opts.onExit) {
    exitBtn.addEventListener('click', () => opts.onExit());
  }

  // Adaptive active-play Auto-Hint monitor (ticks only while board is visible & awake)
  autoHintInterval = setInterval(() => {
    if (!autoHintEnabled || !isActivelyPlayingBoardNow()) return;
    activePlaySinceMoveSec += 1;
    if (hintBehavior === 'stay' && (activeHint || activeDealHint || autoHintShownForCurrentMove)) return;
    const thresholdSec = computeAdaptiveHintDelaySec(adaptiveStats, failedAttemptsSinceMove);
    if (activePlaySinceMoveSec >= thresholdSec) {
      if (hintBehavior === 'auto_move') {
        activePlaySinceMoveSec = 0;
      } else {
        autoHintShownForCurrentMove = true;
      }
      opts.onStatsEvent?.('auto_hint', {
        suitsCount: gameState.suitsCount,
        completed: gameState.completed.length,
        moves: gameState.moves,
        dealsLeft: Math.floor(gameState.stock.length / 10)
      });
      handleHint(true);
    }
  }, 1000);

  // Keep layout fitted on resize and cancel orphaned drags if Android status bar / OS steals focus
  let resizeObserver = null;
  const onResize = () => { if (gameState) layoutAllColumnPositions(); };
  if (typeof ResizeObserver !== 'undefined') {
    resizeObserver = new ResizeObserver(onResize);
    resizeObserver.observe(boardEl);
  }
  window.addEventListener('resize', onResize);

  const onFocusLost = () => {
    if (gesture) {
      cleanupGesture(true);
      refreshActiveHintArrow();
    }
  };
  window.addEventListener('blur', onFocusLost);
  document.addEventListener('visibilitychange', onFocusLost);

  // Boot game (resume saved game or deal fresh 1-suit game)
  if (!loadFromStorage()) {
    gameState = createFinishableGameState(unlockMode === '1_only' ? 1 : opts.defaultSuits, relaxedDeal);
  }
  renderBoard();
  saveToStorage();

  return {
    newGame: (suits = gameState.suitsCount) => startNewGame(suits),
    undo: handleUndo,
    hint: () => handleHint(),
    deal: handleDealClick,
    relayout: () => layoutAllColumnPositions(),
    applyExternalOptions: (ext = {}) => {
      if (typeof ext.relaxedDeal === 'boolean') relaxedDeal = ext.relaxedDeal;
      if (typeof ext.autoHintEnabled === 'boolean') {
        autoHintEnabled = ext.autoHintEnabled;
        resetAutoHintClockOnly(false);
      }
      if (['auto', '1_only', 'all'].includes(ext.unlockMode)) {
        unlockMode = ext.unlockMode;
        if (unlockMode === '1_only' && gameState && gameState.suitsCount !== 1) {
          startNewGame(1);
        } else {
          renderHeaderAndDock();
        }
      }
      if (ext.hintBehavior === 'stay' || ext.hintBehavior === 'auto_move') {
        hintBehavior = ext.hintBehavior;
      }
      if (Number.isFinite(Number(ext.hintAutoMoveCount))) {
        hintAutoMoveCount = Math.max(2, Math.min(6, Number(ext.hintAutoMoveCount)));
      }
      if (typeof ext.highlightValidDrops === 'boolean') {
        highlightValidDrops = ext.highlightValidDrops;
      }
      if (['light', 'medium', 'dark', 'very_dark'].includes(ext.lockedCardDarkness)) {
        lockedCardDarkness = ext.lockedCardDarkness;
        applyLockedCardDarknessClass();
      }
      syncNewModalUI();
    },
    cancelInteraction: () => {
      cleanupGesture(true);
      clearHint();
      newModal.classList.remove('open');
      newConfirmModal?.classList.remove('open');
      stuckModal.classList.remove('open');
    },
    getState: () => cloneGameState(gameState),
    getAdaptiveStats: () => JSON.parse(JSON.stringify(adaptiveStats)),
    destroy: () => {
      destroyed = true;
      dealSessionId++;
      clearTimeout(winnableCheckTimer);
      winnableCheckTimer = null;
      audio.close?.();
      saveAdaptiveStats(true);
      clearInterval(autoHintInterval);
      autoHintInterval = null;
      cleanupGesture(true);
      clearHint();
      stopConfetti();
      clearTimeout(toastTimer);
      clearTimeout(hintNudgeTimer);
      resizeObserver?.disconnect();
      window.removeEventListener('resize', onResize);
      window.removeEventListener('blur', onFocusLost);
      document.removeEventListener('visibilitychange', onFocusLost);
      mountEl.innerHTML = '';
    }
  };
}

// Auto-mount cleanly when opened directly via games/spider-solitaire.html
if (typeof document !== 'undefined') {
  const autoMount = document.getElementById('spider-solitaire-app');
  if (autoMount && !window.__NANA_SPIDER_NO_AUTOBOOT) {
    window.__nanaSpiderGame = createSpiderSolitaire(autoMount, {
      defaultSuits: 1,
      relaxedDeal: true,
      soundEnabled: true
    });
  }
}
