const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const path = require('path');

const app = express();
const server = http.createServer(app);
const io = new Server(server);

app.use(express.static(path.join(__dirname, 'public')));

const rooms = {};
const PICKS_EACH = 5;
const NUM_DRAFTERS = 8;

function buildPickOrder(n, rounds, type) {
  const arr = [];
  for (let r = 0; r < rounds; r++) {
    const rev = type === 'snake' && r % 2 === 1;
    for (let i = 0; i < n; i++) arr.push(rev ? n - 1 - i : i);
  }
  return arr;
}

function createRoom(code, settings) {
  return {
    code,
    screen: 'waiting',
    drafters: settings.drafters.map(name => ({ name, picks: [], claimed: false })),
    draftType: settings.draftType || 'snake',
    entryFee: settings.entryFee || 30,
    pickTimeoutSecs: settings.pickTimeoutSecs || 60,
    picks: {},
    pickOrder: [],
    pickNum: 0,
    timer: null,
    timerEndsAt: null,
    mvpId: null,
    winner: null,
    createdAt: Date.now(),
  };
}

function getPublicState(room) {
  const { timer, ...pub } = room;
  return pub;
}

function startPickTimer(room) {
  clearPickTimer(room);
  room.timerEndsAt = Date.now() + room.pickTimeoutSecs * 1000;
  room.timer = setTimeout(() => {
    room.pickNum++;
    if (room.pickNum >= room.pickOrder.length) {
      room.screen = 'mvp';
      clearPickTimer(room);
    } else {
      startPickTimer(room);
    }
    io.to(room.code).emit('state', getPublicState(room));
  }, room.pickTimeoutSecs * 1000);
}

function clearPickTimer(room) {
  if (room.timer) { clearTimeout(room.timer); room.timer = null; }
  room.timerEndsAt = null;
}

function generateCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let code = '';
  for (let i = 0; i < 4; i++) code += chars[Math.floor(Math.random() * chars.length)];
  return code;
}

setInterval(() => {
  const now = Date.now();
  for (const code of Object.keys(rooms)) {
    if (now - rooms[code].createdAt > 24 * 60 * 60 * 1000) {
      clearPickTimer(rooms[code]);
      delete rooms[code];
    }
  }
}, 60 * 60 * 1000);

io.on('connection', (socket) => {
  console.log('Client connected:', socket.id);

  socket.on('create_room', (settings, callback) => {
    let code;
    do { code = generateCode(); } while (rooms[code]);
    rooms[code] = createRoom(code, settings);
    socket.join(code);
    console.log(`Room ${code} created`);
    callback({ success: true, code, state: getPublicState(rooms[code]) });
  });

  socket.on('join_room', (code, callback) => {
    const room = rooms[code?.toUpperCase()];
    if (!room) return callback({ success: false, error: 'Room not found. Check your code and try again.' });
    socket.join(code.toUpperCase());
    callback({ success: true, state: getPublicState(room) });
  });

  // NEW: player claims a seat by picking their name from the list
  socket.on('claim_seat', ({ code, drafterIdx }, callback) => {
    const room = rooms[code];
    if (!room) return callback({ success: false, error: 'Room not found' });
    if (room.drafters[drafterIdx].claimed) return callback({ success: false, error: 'That seat is already taken!' });
    room.drafters[drafterIdx].claimed = true;
    io.to(code).emit('state', getPublicState(room));
    callback({ success: true });
  });

  socket.on('start_draft', (code, callback) => {
    const room = rooms[code];
    if (!room) return callback({ success: false, error: 'Room not found' });
    room.pickOrder = buildPickOrder(NUM_DRAFTERS, PICKS_EACH, room.draftType);
    room.screen = 'drafting';
    room.pickNum = 0;
    startPickTimer(room);
    io.to(code).emit('state', getPublicState(room));
    callback({ success: true });
  });

  socket.on('make_pick', ({ code, playerId, drafterIdx }, callback) => {
    const room = rooms[code];
    if (!room) return callback({ success: false, error: 'Room not found' });
    if (room.screen !== 'drafting') return callback({ success: false, error: 'Draft not active' });
    if (room.pickOrder[room.pickNum] !== drafterIdx) return callback({ success: false, error: "It's not your turn!" });
    if (room.picks[playerId] !== undefined) return callback({ success: false, error: 'Player already drafted' });

    room.picks[playerId] = drafterIdx;
    room.drafters[drafterIdx].picks.push(playerId);
    room.pickNum++;

    if (room.pickNum >= room.pickOrder.length) {
      room.screen = 'mvp';
      clearPickTimer(room);
    } else {
      startPickTimer(room);
    }

    io.to(code).emit('state', getPublicState(room));
    callback({ success: true });
  });

  socket.on('set_mvp', ({ code, playerId }, callback) => {
    const room = rooms[code];
    if (!room) return callback({ success: false, error: 'Room not found' });
    room.mvpId = playerId;
    const winnerIdx = room.picks[playerId];
    room.winner = winnerIdx !== undefined ? winnerIdx : -1;
    room.screen = 'winner';
    io.to(code).emit('state', getPublicState(room));
    callback({ success: true });
  });

  socket.on('disconnect', () => {
    console.log('Client disconnected:', socket.id);
  });
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
  console.log(`WBC Draft server running on port ${PORT}`);
});
