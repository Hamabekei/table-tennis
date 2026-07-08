import * as THREE from 'three';

// ============================================================
// フィールド定数(server.jsと一致させる)
// ============================================================
const TABLE_HALF_WIDTH = 137;
const TABLE_HALF_LENGTH = 228;
const NET_HEIGHT = 15.25;
const PADDLE_NEAR_Z = -210;
const PADDLE_FAR_Z = 210;
const BALL_RADIUS = 6;
const MAX_PADDLE_ANGLE = 0.55;

// ============================================================
// Socket.io通信
// ============================================================
const socket = io();
const statusEl = document.getElementById('status');
const startBtn = document.getElementById('startBtn');
const overlay = document.getElementById('overlay');
const overlayText = document.getElementById('overlayText');
const scoreNearEl = document.getElementById('scoreNear');
const scoreFarEl = document.getElementById('scoreFar');
const spinIndicatorEl = document.getElementById('spinIndicator');

let mySide = null;   // 'near' | 'far'
let inGame = false;

let latestState = {
  ball: { x: 0, y: 75, z: 0, spinTop: 0, spinSide: 0 },
  near: { x: 0, y: 70, pitch: 0, yaw: 0, score: 0 },
  far: { x: 0, y: 70, pitch: 0, yaw: 0, score: 0 }
};

startBtn.addEventListener('click', () => {
  startBtn.disabled = true;
  statusEl.textContent = '対戦相手を探しています...';
  overlay.style.display = 'none';
  socket.emit('findMatch');
});

socket.on('waiting', () => {
  statusEl.textContent = '対戦相手を待っています...';
});

socket.on('matchFound', ({ side }) => {
  mySide = side;
  inGame = true;
  statusEl.textContent = `マッチ成立! あなたは ${side === 'near' ? '手前' : '奥'}側です`;
  startBtn.disabled = true;
  overlay.style.display = 'none';
});

socket.on('state', (state) => {
  latestState = state;
  scoreNearEl.textContent = state.near.score;
  scoreFarEl.textContent = state.far.score;

  const spinTop = state.ball.spinTop;
  const spinSide = state.ball.spinSide;
  if (Math.abs(spinTop) > 2 || Math.abs(spinSide) > 2) {
    const parts = [];
    if (spinTop > 2) parts.push('トップスピン');
    if (spinTop < -2) parts.push('バックスピン');
    if (spinSide > 2) parts.push('右カーブ');
    if (spinSide < -2) parts.push('左カーブ');
    spinIndicatorEl.textContent = '回転: ' + parts.join(' / ');
  } else {
    spinIndicatorEl.textContent = '';
  }
});

socket.on('gameOver', ({ winner, nearScore, farScore }) => {
  inGame = false;
  startBtn.disabled = false;
  const iWon = winner === mySide;
  overlayText.textContent = iWon ? '🎉 あなたの勝ち!' : '残念、負けました';
  overlay.style.display = 'flex';
  statusEl.textContent = `試合終了 (${nearScore} - ${farScore})。もう一度「対戦を探す」を押してください`;
});

socket.on('opponentLeft', () => {
  inGame = false;
  startBtn.disabled = false;
  overlayText.textContent = '相手が退出しました';
  overlay.style.display = 'flex';
  statusEl.textContent = '相手が切断しました。「対戦を探す」でもう一度マッチングできます';
});

// ============================================================
// Three.js セットアップ
// ============================================================
const container = document.getElementById('three-container');
const scene = new THREE.Scene();
scene.background = new THREE.Color(0x05070a);
scene.fog = new THREE.Fog(0x05070a, 500, 1400);

const camera = new THREE.PerspectiveCamera(50, 900 / 560, 1, 3000);
// 固定の「放送カメラ」視点: 全員が同じ視点で観戦し、near側が手前・far側が奥に見える
camera.position.set(0, 260, -430);
camera.lookAt(0, 30, 40);

const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.shadowMap.enabled = true;
container.appendChild(renderer.domElement);

function resizeRenderer() {
  const w = container.clientWidth;
  const h = container.clientHeight;
  renderer.setSize(w, h, false);
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
}
window.addEventListener('resize', resizeRenderer);

// ---- ライト ----
scene.add(new THREE.AmbientLight(0xffffff, 0.55));
const dirLight = new THREE.DirectionalLight(0xffffff, 1.1);
dirLight.position.set(80, 300, -150);
dirLight.castShadow = true;
dirLight.shadow.mapSize.set(1024, 1024);
dirLight.shadow.camera.left = -300;
dirLight.shadow.camera.right = 300;
dirLight.shadow.camera.top = 300;
dirLight.shadow.camera.bottom = -300;
scene.add(dirLight);

// ---- 床 ----
const floor = new THREE.Mesh(
  new THREE.PlaneGeometry(2000, 2000),
  new THREE.MeshStandardMaterial({ color: 0x11151c, roughness: 0.9 })
);
floor.rotation.x = -Math.PI / 2;
floor.position.y = -76;
floor.receiveShadow = true;
scene.add(floor);

// ---- 卓球台 ----
const tableGroup = new THREE.Group();
const tableTop = new THREE.Mesh(
  new THREE.BoxGeometry(TABLE_HALF_WIDTH * 2, 6, TABLE_HALF_LENGTH * 2),
  new THREE.MeshStandardMaterial({ color: 0x1c5c8a, roughness: 0.5, metalness: 0.05 })
);
tableTop.position.y = -3;
tableTop.receiveShadow = true;
tableTop.castShadow = true;
tableGroup.add(tableTop);

// 白線(外周)
const lineMat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.6 });
function addLine(w, d, x, z) {
  const line = new THREE.Mesh(new THREE.BoxGeometry(w, 0.6, d), lineMat);
  line.position.set(x, 0.3, z);
  tableGroup.add(line);
}
const lineThickness = 3;
addLine(TABLE_HALF_WIDTH * 2, lineThickness, 0, -TABLE_HALF_LENGTH + lineThickness / 2);
addLine(TABLE_HALF_WIDTH * 2, lineThickness, 0, TABLE_HALF_LENGTH - lineThickness / 2);
addLine(lineThickness, TABLE_HALF_LENGTH * 2, -TABLE_HALF_WIDTH + lineThickness / 2, 0);
addLine(lineThickness, TABLE_HALF_LENGTH * 2, TABLE_HALF_WIDTH - lineThickness / 2, 0);
addLine(lineThickness, TABLE_HALF_LENGTH * 2, 0, 0); // センターライン

// 脚
const legMat = new THREE.MeshStandardMaterial({ color: 0x222831, roughness: 0.8 });
[[-1, -1], [1, -1], [-1, 1], [1, 1]].forEach(([sx, sz]) => {
  const leg = new THREE.Mesh(new THREE.BoxGeometry(8, 76, 8), legMat);
  leg.position.set(sx * (TABLE_HALF_WIDTH - 10), -42, sz * (TABLE_HALF_LENGTH - 20));
  leg.castShadow = true;
  tableGroup.add(leg);
});
scene.add(tableGroup);

// ---- ネット ----
const netGroup = new THREE.Group();
const net = new THREE.Mesh(
  new THREE.PlaneGeometry(TABLE_HALF_WIDTH * 2 + 30, NET_HEIGHT),
  new THREE.MeshStandardMaterial({ color: 0xffffff, transparent: true, opacity: 0.35, side: THREE.DoubleSide })
);
net.position.set(0, NET_HEIGHT / 2, 0);
netGroup.add(net);
const netTape = new THREE.Mesh(
  new THREE.BoxGeometry(TABLE_HALF_WIDTH * 2 + 30, 1.6, 1.6),
  new THREE.MeshStandardMaterial({ color: 0xffffff })
);
netTape.position.set(0, NET_HEIGHT, 0);
netGroup.add(netTape);
scene.add(netGroup);

// ---- ボール(回転が見えるようキャンバステクスチャを使用) ----
function makeBallTexture() {
  const size = 128;
  const c = document.createElement('canvas');
  c.width = size; c.height = size;
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, size, size);
  ctx.fillStyle = '#ff7a1a';
  ctx.beginPath();
  ctx.arc(size * 0.28, size * 0.3, size * 0.1, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = '#333333';
  ctx.fillRect(0, size * 0.48, size, size * 0.04);
  ctx.fillRect(size * 0.48, 0, size * 0.04, size);
  return new THREE.CanvasTexture(c);
}
const ballTexture = makeBallTexture();
const ball = new THREE.Mesh(
  new THREE.SphereGeometry(BALL_RADIUS, 24, 24),
  new THREE.MeshStandardMaterial({ map: ballTexture, roughness: 0.4 })
);
ball.castShadow = true;
scene.add(ball);

// ---- ラケット(パドル) ----
function makePaddle(color) {
  const group = new THREE.Group();
  const blade = new THREE.Mesh(
    new THREE.CylinderGeometry(22, 22, 4, 32),
    new THREE.MeshStandardMaterial({ color, roughness: 0.4 })
  );
  blade.rotation.x = Math.PI / 2;
  blade.castShadow = true;
  group.add(blade);
  const handle = new THREE.Mesh(
    new THREE.BoxGeometry(8, 22, 6),
    new THREE.MeshStandardMaterial({ color: 0x3a2418, roughness: 0.7 })
  );
  handle.position.set(0, -30, 0);
  handle.castShadow = true;
  group.add(handle);
  return group;
}
const paddleNear = makePaddle(0x58a6ff);
const paddleFar = makePaddle(0xf78166);
scene.add(paddleNear);
scene.add(paddleFar);

resizeRenderer();

// ============================================================
// 入力処理(マウス/タッチでラケットの位置と角度を制御)
// ============================================================
let paddleTargetX = 0;
let paddleTargetY = 70;
let pointerVelX = 0;
let pointerVelY = 0;
let lastPointerX = null;
let lastPointerY = null;

function handlePointer(clientX, clientY) {
  const rect = container.getBoundingClientRect();
  const relX = (clientX - rect.left) / rect.width;
  const relY = (clientY - rect.top) / rect.height;

  paddleTargetX = (relX - 0.5) * (TABLE_HALF_WIDTH * 2 + 80);
  paddleTargetY = (1 - relY) * 130 + 10;

  if (lastPointerX !== null) {
    const dx = clientX - lastPointerX;
    const dy = clientY - lastPointerY;
    pointerVelX = pointerVelX * 0.55 + dx * 0.45;
    pointerVelY = pointerVelY * 0.55 + dy * 0.45;
  }
  lastPointerX = clientX;
  lastPointerY = clientY;
}

container.addEventListener('mousemove', (e) => {
  if (!inGame) return;
  handlePointer(e.clientX, e.clientY);
});
container.addEventListener('mouseleave', () => {
  lastPointerX = null;
  lastPointerY = null;
});
container.addEventListener('touchmove', (e) => {
  if (!inGame) return;
  e.preventDefault();
  const t = e.touches[0];
  handlePointer(t.clientX, t.clientY);
}, { passive: false });
container.addEventListener('touchend', () => {
  lastPointerX = null;
  lastPointerY = null;
});

function clamp(v, min, max) { return Math.max(min, Math.min(max, v)); }

// ============================================================
// メインループ: 角度を計算して送信 + 描画
// ============================================================
function updateInputAndSend() {
  // 動きが無いフレームは速度を減衰させ、ラケットが自然に正面へ戻るようにする
  pointerVelX *= 0.88;
  pointerVelY *= 0.88;

  const yaw = clamp(pointerVelX * 0.018, -MAX_PADDLE_ANGLE, MAX_PADDLE_ANGLE);
  const pitch = clamp(-pointerVelY * 0.018, -MAX_PADDLE_ANGLE, MAX_PADDLE_ANGLE);

  if (inGame) {
    socket.emit('paddleMove', { x: paddleTargetX, y: paddleTargetY, pitch, yaw });
  }
}

function applyPaddleTransform(mesh, state, side) {
  const baseZ = side === 'near' ? PADDLE_NEAR_Z : PADDLE_FAR_Z;
  mesh.position.set(state.x, state.y, baseZ);
  // ラケットの傾き: pitch(上下)はX軸回転、yaw(左右)はY軸回転で表現
  mesh.rotation.set(0, 0, 0);
  mesh.rotateY(side === 'near' ? state.yaw : -state.yaw + Math.PI);
  mesh.rotateX(state.pitch);
}

let ballSpinAnimX = 0;
let ballSpinAnimZ = 0;

function render() {
  requestAnimationFrame(render);
  updateInputAndSend();

  const s = latestState;
  ball.position.set(s.ball.x, s.ball.y, s.ball.z);

  // ボールの見た目上の回転(スピンの向きを視覚的に表現)
  ballSpinAnimZ += s.ball.spinSide * 0.02;
  ballSpinAnimX += (6 + Math.abs(s.ball.spinTop) * 0.3) * 0.05 * (s.ball.spinTop >= 0 ? 1 : -1) + 0.15;
  ball.rotation.x = ballSpinAnimX;
  ball.rotation.z = ballSpinAnimZ;

  applyPaddleTransform(paddleNear, s.near, 'near');
  applyPaddleTransform(paddleFar, s.far, 'far');

  renderer.render(scene, camera);
}
render();
