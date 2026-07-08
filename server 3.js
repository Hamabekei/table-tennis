const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const path = require('path');

const app = express();
const server = http.createServer(app);
const io = new Server(server);

app.use(express.static(path.join(__dirname, 'public')));

// ============================================================
// フィールド定義(単位はcm相当。x=左右, y=高さ, z=前後(近い側〜遠い側))
// ============================================================
const TABLE_HALF_WIDTH = 137;      // x: -137 ~ 137
const TABLE_HALF_LENGTH = 228;     // z: -228 ~ 228 (ネットはz=0)
const NET_HEIGHT = 15.25;
const TABLE_Y = 0;                 // 卓球台の上面
const BALL_RADIUS = 6;

const PADDLE_NEAR_Z = -210;
const PADDLE_FAR_Z = 210;
const PADDLE_HALF_W = 24;
const PADDLE_HALF_H = 24;
const HIT_TOLERANCE = 16;          // ラケットで打ち返せるzの許容幅
const MISS_MARGIN = 45;            // これを越えて通過したら得点

// ---- 物理定数 ----
const GRAVITY = 0.34;
const RESTITUTION = 0.80;          // 台バウンド時の反発係数
const MAGNUS_SIDE_K = 0.030;       // 横回転が軌道を曲げる強さ
const MAGNUS_TOP_K = 0.022;        // 縦回転(トップ/バック)が軌道に与える強さ
const BOUNCE_KICK_SIDE = 0.55;     // バウンド時、横回転が横速度に与える蹴り
const BOUNCE_KICK_TOP = 0.10;      // バウンド時、縦回転が前後速度に与える蹴り
const SPIN_DECAY = 0.85;           // バウンドごとの回転減衰
const MAX_SPIN = 18;
const HIT_POWER = 11;              // ラケットが当たった時の基本speed
const CARRY_FACTOR = 0.38;         // 入射速度をどれだけ引き継ぐか
const MAX_PADDLE_ANGLE = 0.55;     // ラケット角度の最大(約31.5度)
const SPIN_FROM_ANGLE = 15;        // ラケット角度→回転量への変換係数
const MAX_BALL_SPEED = 24;
const WIN_SCORE = 11;
const TICK_MS = 1000 / 45; // 低スペック環境でも安定するよう抑えめのfps

function clamp(v, min, max) {
  return Math.max(min, Math.min(max, v));
}

let waitingPlayer = null;
const rooms = new Map();

function createRoom(p1, p2) {
  const roomId = `room-${p1.id}-${p2.id}`;
  const serveDir = Math.random() < 0.5 ? 1 : -1;

  const room = {
    id: roomId,
    players: {
      [p1.id]: { socket: p1, side: 'near', x: 0, y: 70, pitch: 0, yaw: 0, score: 0 },
      [p2.id]: { socket: p2, side: 'far', x: 0, y: 70, pitch: 0, yaw: 0, score: 0 }
    },
    ball: newBall(serveDir),
    interval: null
  };
  rooms.set(roomId, room);

  [p1, p2].forEach((s) => {
    s.join(roomId);
    s.data.roomId = roomId;
  });

  io.to(p1.id).emit('matchFound', { side: 'near' });
  io.to(p2.id).emit('matchFound', { side: 'far' });

  room.interval = setInterval(() => tickRoom(roomId), TICK_MS);
  return room;
}

function newBall(serveDir) {
  return {
    x: (Math.random() * 40 - 20),
    y: 75,
    z: 0,
    vx: (Math.random() * 3 - 1.5),
    vy: 3,
    vz: serveDir * 6.5,
    spinTop: 0,
    spinSide: 0
  };
}

function getPlayersBySide(room) {
  const ids = Object.keys(room.players);
  const near = room.players[ids.find((id) => room.players[id].side === 'near')];
  const far = room.players[ids.find((id) => room.players[id].side === 'far')];
  return { near, far };
}

function tryPaddleHit(room, side, near, far) {
  const ball = room.ball;
  const p = side === 'near' ? near : far;
  const baseZ = side === 'near' ? PADDLE_NEAR_Z : PADDLE_FAR_Z;
  const movingToward = side === 'near' ? ball.vz < 0 : ball.vz > 0;
  if (!movingToward) return;
  if (Math.abs(ball.z - baseZ) > HIT_TOLERANCE) return;

  const dx = ball.x - p.x;
  const dy = ball.y - p.y;
  if (Math.abs(dx) > PADDLE_HALF_W || Math.abs(dy) > PADDLE_HALF_H) return; // 空振り

  // ラケットの向き(pitch:上下の傾き, yaw:左右の傾き)から法線ベクトルを計算
  const pitch = p.pitch;
  const yaw = p.yaw;
  const baseDir = side === 'near' ? 1 : -1;

  const nx = Math.sin(yaw) * Math.cos(pitch);
  const ny = Math.sin(pitch);
  const nz = baseDir * Math.cos(yaw) * Math.cos(pitch);

  const newVx = nx * HIT_POWER + ball.vx * CARRY_FACTOR;
  const newVy = ny * HIT_POWER + 3.2 + ball.vy * CARRY_FACTOR * 0.25;
  const newVz = nz * HIT_POWER + ball.vz * CARRY_FACTOR;

  ball.vx = newVx;
  ball.vy = newVy;
  ball.vz = newVz;

  // ラケットの傾き具合が、そのまま打球のスピン量になる
  ball.spinTop = clamp(ball.spinTop * 0.25 + pitch * SPIN_FROM_ANGLE, -MAX_SPIN, MAX_SPIN);
  ball.spinSide = clamp(ball.spinSide * 0.25 + yaw * SPIN_FROM_ANGLE, -MAX_SPIN, MAX_SPIN);

  // 連続ヒット判定を避けるため少し押し出す
  ball.z = baseZ + baseDir * (HIT_TOLERANCE + 2);
}

function tickRoom(roomId) {
  const room = rooms.get(roomId);
  if (!room) return;
  const { near, far } = getPlayersBySide(room);
  const ball = room.ball;

  // 重力
  ball.vy -= GRAVITY;

  // マグナス効果(回転による軌道の変化)
  ball.vx += ball.spinSide * MAGNUS_SIDE_K;
  ball.vy -= ball.spinTop * MAGNUS_TOP_K;

  // 速度上限
  const speed = Math.hypot(ball.vx, ball.vy, ball.vz);
  if (speed > MAX_BALL_SPEED) {
    const scale = MAX_BALL_SPEED / speed;
    ball.vx *= scale;
    ball.vy *= scale;
    ball.vz *= scale;
  }

  // 移動
  ball.x += ball.vx;
  ball.y += ball.vy;
  ball.z += ball.vz;

  // 台へのバウンド
  if (
    ball.y - BALL_RADIUS <= TABLE_Y &&
    ball.vy < 0 &&
    Math.abs(ball.x) <= TABLE_HALF_WIDTH &&
    Math.abs(ball.z) <= TABLE_HALF_LENGTH
  ) {
    ball.y = TABLE_Y + BALL_RADIUS;
    ball.vy = -ball.vy * RESTITUTION;

    // 回転によるバウンド後の「蹴り」(トップスピンは加速、バックスピンは減速/引っかかる)
    ball.vx += ball.spinSide * BOUNCE_KICK_SIDE;
    const travelDir = Math.sign(ball.vz) || 1;
    ball.vz += ball.spinTop * BOUNCE_KICK_TOP * travelDir;

    ball.spinTop *= SPIN_DECAY;
    ball.spinSide *= SPIN_DECAY;
  }

  // ネットとの衝突(簡略化: ネットに当たると勢いを失って落ちる)
  if (Math.abs(ball.z) < 8 && ball.y < NET_HEIGHT + BALL_RADIUS && Math.abs(ball.x) <= TABLE_HALF_WIDTH) {
    ball.vz *= -0.2;
    ball.vy = Math.min(ball.vy, 0.5);
  }

  // ラケットとの当たり判定
  tryPaddleHit(room, 'near', near, far);
  tryPaddleHit(room, 'far', near, far);

  // 得点判定(相手側のベースラインを大きく越えたら得点)
  let scored = false;
  if (ball.z < PADDLE_NEAR_Z - MISS_MARGIN) {
    far.score += 1;
    scored = true;
  } else if (ball.z > PADDLE_FAR_Z + MISS_MARGIN) {
    near.score += 1;
    scored = true;
  } else if (ball.y < -80) {
    // 万が一台外に落ち続けた場合の保険(直前の進行方向側の相手に得点)
    if (ball.vz <= 0) far.score += 1; else near.score += 1;
    scored = true;
  }

  if (scored) {
    const serveDir = Math.random() < 0.5 ? 1 : -1;
    room.ball = newBall(serveDir);

    const winner = near.score >= WIN_SCORE ? 'near' : far.score >= WIN_SCORE ? 'far' : null;
    if (winner) {
      io.to(roomId).emit('gameOver', { winner, nearScore: near.score, farScore: far.score });
      clearInterval(room.interval);
      rooms.delete(roomId);
      return;
    }
  }

  io.to(roomId).emit('state', {
    ball: {
      x: ball.x, y: ball.y, z: ball.z,
      spinTop: ball.spinTop, spinSide: ball.spinSide
    },
    near: { x: near.x, y: near.y, pitch: near.pitch, yaw: near.yaw, score: near.score },
    far: { x: far.x, y: far.y, pitch: far.pitch, yaw: far.yaw, score: far.score }
  });
}

io.on('connection', (socket) => {
  console.log('connected:', socket.id);

  socket.on('findMatch', () => {
    if (waitingPlayer && waitingPlayer.connected && waitingPlayer.id !== socket.id) {
      const opponent = waitingPlayer;
      waitingPlayer = null;
      createRoom(opponent, socket);
    } else {
      waitingPlayer = socket;
      socket.emit('waiting');
    }
  });

  socket.on('paddleMove', (data) => {
    const roomId = socket.data.roomId;
    if (!roomId) return;
    const room = rooms.get(roomId);
    if (!room) return;
    const player = room.players[socket.id];
    if (!player) return;

    if (typeof data.x === 'number') {
      player.x = clamp(data.x, -TABLE_HALF_WIDTH - 40, TABLE_HALF_WIDTH + 40);
    }
    if (typeof data.y === 'number') {
      player.y = clamp(data.y, 10, 150);
    }
    if (typeof data.pitch === 'number') {
      player.pitch = clamp(data.pitch, -MAX_PADDLE_ANGLE, MAX_PADDLE_ANGLE);
    }
    if (typeof data.yaw === 'number') {
      player.yaw = clamp(data.yaw, -MAX_PADDLE_ANGLE, MAX_PADDLE_ANGLE);
    }
  });

  socket.on('disconnect', () => {
    console.log('disconnected:', socket.id);
    if (waitingPlayer && waitingPlayer.id === socket.id) {
      waitingPlayer = null;
    }
    const roomId = socket.data.roomId;
    if (roomId && rooms.has(roomId)) {
      const room = rooms.get(roomId);
      clearInterval(room.interval);
      socket.to(roomId).emit('opponentLeft');
      rooms.delete(roomId);
    }
  });
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
  console.log(`Server running on port ${PORT}`);
});
