// Browser glue for the chess-distill wasm module: a small board UI where the
// human plays White against the distilled network, which runs in wasm.
const START_FEN = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";
const GLYPHS = {
  P: "\u2659", N: "\u2658", B: "\u2657", R: "\u2656", Q: "\u2655", K: "\u2654",
  p: "\u265f", n: "\u265e", b: "\u265d", r: "\u265c", q: "\u265b", k: "\u265a",
};

let wasm = null;
let board = [];        // 64 entries, index 0 = a8 ... 63 = h1
let fen = START_FEN;
let legal = [];        // UCI moves in the current position
let selected = null;   // square index
let lastMove = null;   // {from,to}
let thinking = false;
let history = [];
let pendingPromo = null;

const files = "abcdefgh";
function squareName(i) { return files[i % 8] + (8 - Math.floor(i / 8)); }
function squareIndex(name) { return (8 - parseInt(name[1], 10)) * 8 + files.indexOf(name[0]); }

function parseFen(f) {
  const rows = f.split(" ")[0].split("/");
  const out = [];
  for (let r = 0; r < 8; r++) {
    for (const ch of rows[r]) {
      if (/\d/.test(ch)) { for (let k = 0; k < +ch; k++) out.push(""); }
      else out.push(ch);
    }
  }
  return out;
}

const enc = new TextEncoder();
const dec = new TextDecoder();
function mem() { return new Uint8Array(wasm.memory.buffer); }
function putIn(text) {
  const bytes = enc.encode(text);
  mem().set(bytes, wasm.input_ptr());
  return bytes.length;
}
function readOut(len) {
  if (len < 0) return null;
  return dec.decode(mem().slice(wasm.output_ptr(), wasm.output_ptr() + len));
}
function legalMoves(f) {
  const n = putIn(f);
  const out = readOut(wasm.legal_moves_of(n));
  return out ? out.split("\n").filter(Boolean) : [];
}
function applyMove(f, uci) {
  const bytes = enc.encode(f + uci);
  mem().set(bytes, wasm.input_ptr());
  const out = readOut(wasm.apply_move(enc.encode(f).length, enc.encode(uci).length));
  return out;
}
function inCheck(f) { return wasm.in_check(putIn(f)) === 1; }
function valueOf(f) { return wasm.value_of(putIn(f)); }
function modelMove(f) {
  const n = putIn(f);
  return readOut(wasm.best_move(n));
}

const boardEl = document.getElementById("board");
const statusEl = document.getElementById("status");
const evalEl = document.getElementById("eval");
const errEl = document.getElementById("err");
const undoBtn = document.getElementById("undo");
const promoEl = document.getElementById("promo");

function render() {
  boardEl.innerHTML = "";
  const targets = new Set();
  if (selected !== null) {
    for (const mv of legal) {
      if (squareIndex(mv.slice(0, 2)) === selected) targets.add(squareIndex(mv.slice(2, 4)));
    }
  }
  for (let i = 0; i < 64; i++) {
    const sq = document.createElement("div");
    sq.className = "sq " + (((Math.floor(i / 8) + i % 8) % 2 === 0) ? "light" : "dark");
    const piece = board[i];
    if (piece) sq.classList.add(piece === piece.toUpperCase() ? "piece-white" : "piece-black");
    if (selected === i) sq.classList.add("sel");
    if (lastMove && (lastMove.from === i || lastMove.to === i)) sq.classList.add("last");
    if (piece) sq.textContent = GLYPHS[piece];
    if (targets.has(i)) {
      const mark = document.createElement("span");
      mark.className = piece ? "ring" : "dot";
      sq.appendChild(mark);
    }
    sq.addEventListener("click", () => onClick(i));
    boardEl.appendChild(sq);
  }
  undoBtn.disabled = history.length === 0 || thinking;
}

function setPosition(f) {
  fen = f;
  board = parseFen(f);
  legal = legalMoves(f);
  selected = null;
  render();
}

function status(text, valueText) {
  statusEl.textContent = text;
  evalEl.textContent = valueText || "";
}

function turnIsWhite() { return fen.split(" ")[1] === "w"; }

function afterMove(moveUci) {
  const from = squareIndex(moveUci.slice(0, 2));
  const to = squareIndex(moveUci.slice(2, 4));
  const next = applyMove(fen, moveUci);
  if (next === null) { errEl.textContent = "move rejected: " + moveUci; return false; }
  errEl.textContent = "";
  history.push({ fen, lastMove });
  lastMove = { from, to };
  setPosition(next);
  return true;
}

function gameOverText() {
  if (legal.length > 0) return null;
  const check = inCheck(fen);
  return check ? "Checkmate — " + (turnIsWhite() ? "the model wins." : "you win!") : "Stalemate — draw.";
}

function modelTurn() {
  const over = gameOverText();
  if (over) { status(over); return; }
  if (!turnIsWhite()) {
    thinking = true;
    status("Model thinking\u2026");
    render();
    setTimeout(() => {
      const mv = modelMove(fen);
      thinking = false;
      if (!mv) { status("Model has no move."); return; }
      afterMove(mv);
      const v = valueOf(fen); // side to move is White after the model's reply
      const sign = v >= 0 ? "+" : "";
      status("Your move.", "model value " + sign + v.toFixed(2) + " (White)");
    }, 20);
  } else {
    const v = valueOf(fen);
    const sign = v >= 0 ? "+" : "";
    status("Your move.", "model value " + sign + v.toFixed(2) + " (White)");
  }
}

function finishHumanMove(uci) {
  if (!afterMove(uci)) return;
  modelTurn();
}

function onClick(i) {
  if (thinking) return;
  const over = gameOverText();
  if (over) return;
  const piece = board[i];
  // Select an own piece (White for the human), or move to a highlighted target.
  if (selected !== null) {
    const moves = legal.filter(mv => squareIndex(mv.slice(0, 2)) === selected && squareIndex(mv.slice(2, 4)) === i);
    if (moves.length > 0) {
      if (moves.length === 1) { finishHumanMove(moves[0]); return; }
      // Promotion: choose the piece.
      pendingPromo = moves;
      promoEl.classList.add("on");
      for (const btn of promoEl.querySelectorAll("button")) {
        btn.onclick = () => {
          const p = btn.dataset.p;
          promoEl.classList.remove("on");
          const chosen = pendingPromo.find(mv => mv[4] === p);
          pendingPromo = null;
          if (chosen) finishHumanMove(chosen);
        };
      }
      return;
    }
  }
  if (piece && piece === piece.toUpperCase()) {
    selected = i;
    const v = valueOf(fen);
    const sign = v >= 0 ? "+" : "";
    status("Your move.", "model value " + sign + v.toFixed(2) + " (White)");
    render();
  } else {
    selected = null;
    render();
  }
}

function newGame() {
  history = [];
  lastMove = null;
  selected = null;
  thinking = false;
  promoEl.classList.remove("on");
  errEl.textContent = "";
  setPosition(START_FEN);
  modelTurn();
}

document.getElementById("new").addEventListener("click", newGame);
undoBtn.addEventListener("click", () => {
  if (history.length === 0 || thinking) return;
  // Undo the model's reply and the human's move, back to the human's turn.
  let entry = history.pop();
  if (history.length > 0 && !entry.fen.split(" ")[1] === "w") entry = history.pop();
  // history stores positions before each move; take the most recent one where
  // it is White to move.
  while (entry && entry.fen.split(" ")[1] !== "w" && history.length > 0) entry = history.pop();
  lastMove = entry ? entry.lastMove : null;
  setPosition(entry ? entry.fen : START_FEN);
  modelTurn();
});

(async () => {
  try {
    const response = await fetch("app.wasm");
    const bytes = await response.arrayBuffer();
    const { instance } = await WebAssembly.instantiate(bytes, {});
    wasm = instance.exports;
    board = parseFen(fen);
    legal = legalMoves(fen);
    render();
    newGame();
  } catch (e) {
    status("failed to load wasm: " + e.message);
  }
})();
