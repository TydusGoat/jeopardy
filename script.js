const $ = (id) => document.getElementById(id);
const SUPABASE_URL = 'https://oqcfyvcxapynhofbpwdj.supabase.co';
const SUPABASE_KEY = 'sb_publishable_uibDkqmtmMjBFTbbEzj-5Q_BQbn_IqM';
const screenIds = ['home-view', 'lobby-view', 'player-view', 'host-view', 'board-view', 'clue-view'];
let client;
let channel;
let pollTimer;
let room;
let role = '';
let userId;
let boards = [];
let busy = false;
let endingRoom = false;
let lastRevision = -1;
let actionQueue = Promise.resolve();
let hostBuzzes = [];
let myBuzzToken = null;
let buzzConfirmed = false;
let buzzPending = false;
let avatars = [];
const AVATAR_DIRECTORY = './public/avatars/';
const DEFAULT_AVATAR = 'fox.svg';

function validAvatarFile(file) {
  return typeof file === 'string' && /^[a-z0-9][a-z0-9_. -]*\.(png|jpe?g|svg|webp)$/i.test(file);
}

function avatarFile(player) {
  return avatars.some((avatar) => avatar.file === player?.avatar) ? player.avatar : DEFAULT_AVATAR;
}

function setAvatarImage(image, file) {
  const safeFile = avatars.some((avatar) => avatar.file === file) ? file : DEFAULT_AVATAR;
  const src = AVATAR_DIRECTORY + encodeURIComponent(safeFile);
  if (image.getAttribute('src') !== src) image.setAttribute('src', src);
  image.onerror = () => {
    image.onerror = null;
    image.setAttribute('src', AVATAR_DIRECTORY + DEFAULT_AVATAR);
  };
}

function avatarImage(player, className = 'score-avatar') {
  const image = element('img', className);
  image.alt = '';
  image.width = 192;
  image.height = 192;
  setAvatarImage(image, avatarFile(player));
  return image;
}

function populateAvatarPickers() {
  ['join-avatar', 'add-player-avatar'].forEach((id) => {
    $(id).replaceChildren();
    avatars.forEach((avatar) => {
      const option = element('option', '', avatar.name);
      option.value = avatar.file;
      $(id).append(option);
    });
    $(id).value = avatars[0].file;
    $(id).disabled = false;
    setAvatarImage($(id + '-preview'), $(id).value);
  });
  $('join-game-button').disabled = false;
}

// Position avatar rectangles on an ellipse and grow it until they clear each
// other and the central title. The same calculation adapts to a narrow screen.
function computeLobbyLayout(count, width) {
  const w = Math.max(280, width);
  if (w < 700) {
    const cardWidth = Math.min(110, w / 3 - 16);
    const imageSize = cardWidth * .84;
    const cardHeight = imageSize + 46;
    const extraRows = count > 8 ? Math.ceil(Math.ceil((count - 2) / 2) / 3) : 1;
    const height = 260 + 2 * extraRows * (cardHeight + 16) + 24;
    const xs = [w / 6, w / 2, w * 5 / 6];
    const ys = [12 + cardHeight / 2, height / 2, height - 12 - cardHeight / 2];
    const slots = [[xs[0],ys[0]],[xs[1],ys[0]],[xs[2],ys[0]],
      [xs[0],ys[1]],[xs[2],ys[1]],[xs[0],ys[2]],[xs[1],ys[2]],[xs[2],ys[2]]];
    const orders = { 0: [], 1: [6], 2: [3,4], 3: [0,2,6], 4: [0,2,5,7], 5: [1,3,4,5,7],
      6: [0,2,3,4,5,7], 7: [0,2,3,4,5,6,7], 8: [0,1,2,3,4,5,6,7] };
    let positions;
    if (count <= 8) positions = orders[count].map((slot) => ({ x: slots[slot][0], y: slots[slot][1] }));
    else {
      positions = [{ x: xs[0], y: ys[1] }, { x: xs[2], y: ys[1] }];
      const counts = [Math.ceil((count - 2) / 2), Math.floor((count - 2) / 2)];
      counts.forEach((n, side) => {
        for (let i = 0; i < n; i++) {
          const row = Math.floor(i / 3), inRow = Math.min(3, n - row * 3);
          const x = w * ((i % 3 + .5) / inRow);
          const y = 12 + cardHeight / 2 + row * (cardHeight + 16);
          positions.push({ x, y: side ? height - y : y });
        }
      });
    }
    return { positions, height, cardWidth, cardHeight, imageSize };
  }
  const cardWidth = Math.min(180, w * .24, count > 8 ? w * 1.2 / count : 180);
  const imageSize = Math.min(138, cardWidth * .84);
  const cardHeight = imageSize + 46;
  let height = Math.max(440, count > 8 ? count * 48 : 520);
  const angles = {
    1: [90], 2: [180, 0], 3: [-135, -45, 90], 4: [-135, -45, 135, 45],
    5: [-90, 180, 0, 135, 45], 6: [-135, -45, 180, 0, 135, 45],
    7: [-135, -45, 180, 0, 135, 90, 45], 8: [-135, -90, -45, 180, 0, 135, 90, 45],
  };
  const degrees = angles[count] || Array.from({ length: count }, (_, i) => -90 + i * 360 / count);
  let positions = [];
  for (let attempt = 0; attempt < 180; attempt++) {
    const rx = w / 2 - cardWidth / 2 - 12;
    const ry = height / 2 - cardHeight / 2 - 12;
    positions = degrees.map((angle) => ({
      x: w / 2 + rx * Math.cos(angle * Math.PI / 180),
      y: height / 2 + ry * Math.sin(angle * Math.PI / 180),
    }));
    const hitsCenter = positions.some((p) => Math.abs(p.x - w / 2) < cardWidth / 2 + Math.min(130, w * .16) + 8
      && Math.abs(p.y - height / 2) < cardHeight / 2 + 130);
    const overlaps = positions.some((p, i) => positions.slice(i + 1).some((q) =>
      Math.abs(p.x - q.x) < cardWidth + 10 && Math.abs(p.y - q.y) < cardHeight + 10));
    if (!hitsCenter && !overlaps) break;
    height += 24;
  }
  return { positions, height, cardWidth, cardHeight, imageSize };
}

function layoutLobbyPlayers() {
  const count = $('lobby-players').children.length;
  const layout = computeLobbyLayout(count, $('lobby-stage').clientWidth || 1100);
  $('lobby-stage').style.setProperty('--stage-height', layout.height + 'px');
  $('lobby-stage').style.setProperty('--avatar-size', layout.imageSize + 'px');
  Array.from($('lobby-players').children).forEach((node, i) => {
    node.style.setProperty('--player-x', layout.positions[i].x + 'px');
    node.style.setProperty('--player-y', layout.positions[i].y + 'px');
    node.style.setProperty('--player-width', layout.cardWidth + 'px');
  });
}

function money(value) {
  return new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 }).format(value);
}

function notice(message) { $('notice').textContent = message; }

function showScreen(id) {
  screenIds.forEach((screen) => { $(screen).hidden = screen !== id; });
}

function element(tag, className, text) {
  const node = document.createElement(tag);
  node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

async function connection() {
  if (!window.supabase) throw new Error('Connection library unavailable. Reload and check your internet connection.');
  client ||= window.supabase.createClient(SUPABASE_URL, SUPABASE_KEY);
  const { data: session, error: sessionError } = await client.auth.getSession();
  if (sessionError) throw sessionError;
  if (session.session) userId = session.session.user.id;
  else {
    const { data, error } = await client.auth.signInAnonymously();
    if (error) throw error;
    userId = data.user.id;
  }
  return client;
}

async function task(work) {
  if (busy) return;
  busy = true;
  document.body.classList.add('working');
  notice('Connecting...');
  try { await work(); notice(''); }
  catch (error) { notice(error.message); }
  finally { busy = false; document.body.classList.remove('working'); }
}

function initialState() {
  return { phase: 'lobby', activeClue: null, answerRevealed: false, players: [],
    buzzersEnabled: false, clueToken: null, questionOpenedAt: null,
    answered: Array.from({ length: 6 }, () => Array(5).fill(false)), revision: 0 };
}

function saveSession() {
  sessionStorage.setItem('quiz-room', JSON.stringify({ id: room.id, role }));
}

async function refreshRoom() {
  if (!room) return;
  const id = room.id;
  const { data, error } = await client.from('game_rooms').select('*').eq('id', id).maybeSingle();
  if (error) throw error;
  if (room?.id !== id) return;
  if (!data) { await resetRoom('Game ended. Room data has been removed.'); return; }
  acceptRoom(data);
}

function acceptRoom(next) {
  const revision = next.state.revision || 0;
  if (revision < lastRevision) return;
  lastRevision = revision;
  room = next;
  if (myBuzzToken !== next.state.clueToken) {
    myBuzzToken = next.state.clueToken || null;
    buzzConfirmed = false;
    buzzPending = false;
    hostBuzzes = [];
  }
  render();
  refreshBuzzInfo().catch((error) => notice('Could not refresh buzzers: ' + error.message));
}

function subscribe() {
  if (channel) client.removeChannel(channel);
  clearInterval(pollTimer);
  const id = room.id;
  channel = client.channel('room-' + id).on('postgres_changes', {
    event: 'UPDATE', schema: 'public', table: 'game_rooms', filter: 'id=eq.' + id,
  }, ({ new: next }) => { if (room?.id === id) { acceptRoom(next); notice(''); } })
    .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'game_buzzes', filter: 'room_id=eq.' + id }, () => {
      if (room?.id === id && role === 'host') refreshBuzzInfo().catch((error) => notice(error.message));
    })
    .subscribe((status) => {
      if (status === 'SUBSCRIBED') refreshRoom().catch((error) => notice(error.message));
      if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') notice('Live connection interrupted. Retrying...');
    });
  // Refresh after mobile sleep or missed events, including on the host.
  pollTimer = setInterval(() => refreshRoom().catch(() => notice('Reconnecting to the game...')), 5000);
}

function hostAction(action, args = {}) {
  const targetId = room?.id;
  actionQueue = actionQueue.then(async () => {
    if (!targetId || role !== 'host' || room?.id !== targetId || endingRoom) return false;
    const { data, error } = await client.rpc('host_game_action', { p_room_id: targetId, p_action: action, p_args: args });
    if (error) throw error;
    if (room?.id === targetId) { acceptRoom(data); notice(''); }
    return true;
  }).catch((error) => { notice('Could not update the game: ' + error.message); return false; });
  return actionQueue;
}

async function createRoom() {
  await connection();
  const selected = boards.find((board) => board.name === $('board-select').value);
  if (!selected) throw new Error('Choose a board first.');
  let data;
  for (let attempt = 0; attempt < 5; attempt++) {
    const random = new Uint32Array(1);
    crypto.getRandomValues(random);
    const code = String(10000000 + (random[0] % 90000000));
    const result = await client.from('game_rooms').insert({
      host_id: userId, room_code: code, board_name: selected.name, board_data: selected, state: initialState(),
    }).select('*').single();
    if (!result.error) { data = result.data; break; }
    if (result.error.code !== '23505') throw result.error;
  }
  if (!data) throw new Error('Could not create a unique game code. Try again.');
  role = 'host';
  lastRevision = -1;
  acceptRoom(data);
  saveSession();
  subscribe();
}

async function joinRoom(code, name, display = false, avatar = DEFAULT_AVATAR) {
  await connection();
  const rpc = display ? 'join_game_room' : 'join_player_room';
  const args = display ? { p_room_code: code.trim() } : { p_room_code: code.trim(), p_name: name.trim(), p_avatar: avatar };
  const { data: id, error } = await client.rpc(rpc, args);
  if (error) throw error;
  const { data, error: readError } = await client.from('game_rooms').select('*').eq('id', id).single();
  if (readError) throw readError;
  if (!boards.some((board) => board.name === data.board_name)) throw new Error('This board is unavailable. Reload the site.');
  role = display ? 'display' : 'player';
  lastRevision = -1;
  acceptRoom(data);
  saveSession();
  subscribe();
}

function renderScores(target, players) {
  target.replaceChildren();
  players.forEach((player) => {
    const row = element('div', 'player-score-row');
    row.append(avatarImage(player), element('span', 'player-score-name', player.name), element('strong', 'player-score-total', money(player.score)));
    target.append(row);
  });
}

function renderLobby() {
  const players = room.state.players;
  showScreen('lobby-view');
  $('lobby-code').textContent = room.room_code;
  $('lobby-board').textContent = room.board_name;
  $('player-count').textContent = '(' + players.length + ')';
  // Keep existing avatar nodes so polling doesn't replay join animations.
  const existing = new Map(Array.from($('lobby-players').children).map((node) => [node.dataset.playerId, node]));
  const wanted = new Set(players.map((player) => player.id));
  existing.forEach((node, id) => { if (!wanted.has(id)) node.remove(); });
  players.forEach((player) => {
    let node = existing.get(player.id);
    if (!node) {
      node = element('li', 'lobby-player');
      node.dataset.playerId = player.id;
      const figure = element('div', 'lobby-avatar-figure');
      figure.append(avatarImage(player, 'lobby-avatar'), element('span', 'you-badge', 'You'));
      node.append(figure, element('span', 'lobby-player-name'));
      $('lobby-players').append(node);
    }
    setAvatarImage(node.children[0].children[0], avatarFile(player));
    node.children[1].textContent = player.name;
    node.classList.toggle('is-you', player.id === userId);
    node.children[0].children[1].hidden = player.id !== userId;
  });
  layoutLobbyPlayers();
  $('host-lobby-controls').hidden = role !== 'host';
  $('lobby-wait').hidden = role === 'host';
  $('lobby-wait').textContent = players.length ? 'Waiting for the host to start.' : 'Waiting for players to join...';
  $('start-game').disabled = !players.length;
  $('buzzers-enabled').value = room.state.buzzersEnabled ? 'true' : 'false';
}

function buzzerIsActive() {
  return Boolean(room?.state.buzzersEnabled && room.state.phase === 'clue'
    && !room.state.answerRevealed && room.state.clueToken);
}

async function refreshBuzzInfo() {
  const id = room?.id;
  const token = room?.state.clueToken;
  if (!id || !token || !buzzerIsActive()) return;
  if (role === 'host') {
    const { data, error } = await client.from('game_buzzes').select('player_id, elapsed_ms, id')
      .eq('room_id', id).eq('clue_token', token).order('id');
    if (error) throw error;
    if (room?.id !== id || room.state.clueToken !== token || role !== 'host') return;
    if (Number(data.at(-1)?.id || 0) < Number(hostBuzzes.at(-1)?.id || 0)) return;
    hostBuzzes = data;
    const board = room.board_data || boards.find((item) => item.name === room.board_name);
    if (board) renderHost(board);
  } else if (role === 'player' && !buzzConfirmed) {
    const { data, error } = await client.rpc('has_buzzed_in', { p_room_id: id, p_clue_token: token });
    if (error) throw error;
    if (room?.id === id && room.state.clueToken === token && role === 'player' && data) {
      buzzConfirmed = true;
      renderPlayer();
    }
  }
}

async function buzzIn() {
  if (role !== 'player' || !buzzerIsActive() || buzzConfirmed || buzzPending || endingRoom) return;
  const id = room.id;
  const token = room.state.clueToken;
  buzzPending = true;
  renderPlayer();
  try {
    const { error } = await client.rpc('buzz_in', { p_room_id: id, p_clue_token: token });
    if (error) throw error;
    if (room?.id === id && room.state.clueToken === token) buzzConfirmed = true;
  } catch (error) {
    if (room?.id === id && room.state.clueToken === token) notice('Could not buzz in: ' + error.message);
  } finally {
    if (room?.id === id && room.state.clueToken === token) {
      buzzPending = false;
      if (role === 'player') renderPlayer();
    }
  }
}

function renderPlayer() {
  showScreen('player-view');
  const player = room.state.players.find((item) => item.id === userId);
  setAvatarImage($('player-avatar'), avatarFile(player));
  $('player-name').textContent = player?.name || 'Player';
  $('player-code').textContent = room.room_code;
  $('player-status').textContent = player ? 'Joined successfully' : 'Your player is no longer in this room.';
  $('player-score').textContent = money(player?.score || 0);
  $('player-phase').textContent = room.state.phase === 'lobby'
    ? 'Waiting in the lobby. The host will start the game.'
    : 'Game in progress. Watch the main display for clues.';
  const active = Boolean(player && buzzerIsActive());
  $('buzz-button').disabled = !active || buzzConfirmed || buzzPending;
  $('buzz-button').textContent = active && buzzConfirmed ? 'BUZZED IN' : 'BUZZ';
  $('buzzer-status').textContent = !room.state.buzzersEnabled ? 'Off — buzzers disabled for this game' : !active ? 'Off — waiting for a question'
    : buzzConfirmed ? 'Buzzed in' : buzzPending ? 'Sending your buzz...' : 'Active — tap to buzz';
  $('buzzer-status').classList.toggle('is-active', active && !buzzConfirmed && !buzzPending);
}

function renderHost(board) {
  showScreen('host-view');
  const state = room.state;
  const active = state.activeClue;
  const isClue = state.phase === 'clue' && active;
  $('host-title').textContent = isClue ? 'Current clue' : 'Choose a clue';
  $('host-categories').hidden = Boolean(isClue);
  $('host-clue').hidden = !isClue;
  if (!isClue) {
    $('host-categories').replaceChildren();
    board.categories.forEach((category, ci) => {
      const block = element('section', 'host-category');
      block.append(element('h2', '', category.name));
      const values = element('div', 'host-values');
      category.questions.forEach((question, row) => {
        const button = element('button', 'host-value', state.answered[ci][row] ? 'Used' : money(question.value));
        button.type = 'button';
        button.disabled = state.answered[ci][row];
        button.addEventListener('click', () => hostAction('open', { categoryIndex: ci, row }));
        values.append(button);
      });
      block.append(values);
      $('host-categories').append(block);
    });
  } else {
    const category = board.categories[active.categoryIndex];
    const question = category.questions[active.row];
    $('host-clue-label').textContent = category.name + ' · ' + money(question.value);
    $('host-question').textContent = question.clue;
    $('host-answer').textContent = question.answer;
    $('host-reveal').hidden = state.answerRevealed;
    $('host-answer-panel').hidden = false;
    $('host-buzzer-status').textContent = !state.buzzersEnabled ? 'Buzzers are off for this game.'
      : buzzerIsActive() ? 'Buzzers active — players can buzz now.' : 'Buzzers off — waiting for the next question.';
    $('host-score-controls').replaceChildren();
    const buzzByPlayer = new Map(hostBuzzes.map((buzz, index) => [buzz.player_id, { ...buzz, rank: index + 1 }]));
    const sortedPlayers = [...state.players].sort((a, b) =>
      (buzzByPlayer.get(a.id)?.rank ?? Infinity) - (buzzByPlayer.get(b.id)?.rank ?? Infinity));
    sortedPlayers.forEach((player) => {
      const row = element('div', 'host-score-row');
      const info = element('div', 'host-player-info');
      info.append(avatarImage(player), element('strong', '', player.name), element('span', '', money(player.score)));
      const controls = element('div', 'host-adjustments');
      [-1, 1].forEach((direction) => {
        const button = element('button', direction < 0 ? 'score-minus' : 'score-plus', (direction < 0 ? '−' : '+') + money(question.value));
        button.type = 'button';
        button.setAttribute('aria-label', (direction < 0 ? 'Subtract from ' : 'Add to ') + player.name + ': ' + money(question.value));
        button.addEventListener('click', () => hostAction('score', { playerId: player.id, direction }));
        controls.append(button);
      });
      row.append(info, controls);
      if (state.buzzersEnabled) {
        const buzz = buzzByPlayer.get(player.id);
        const status = element('p', 'host-buzz-result', buzz
          ? '#' + buzz.rank + ' · Buzzed · ' + (Number(buzz.elapsed_ms) / 1000).toFixed(2) + ' seconds'
          : 'Not buzzed');
        row.classList.toggle('has-buzzed', Boolean(buzz));
        row.append(status);
      }
      $('host-score-controls').append(row);
    });
  }
  renderScores($('host-score-summary'), state.players);
}

function renderDisplay(board) {
  const state = room.state;
  $('players-panel').hidden = false;
  renderScores($('player-scores'), state.players);
  if (state.phase === 'clue' && state.activeClue) {
    showScreen('clue-view');
    const category = board.categories[state.activeClue.categoryIndex];
    const question = category.questions[state.activeClue.row];
    $('category-title').textContent = category.name;
    $('clue-value').textContent = money(question.value);
    $('clue-text').textContent = question.clue;
    $('answer-text').textContent = question.answer;
    $('answer-panel').hidden = !state.answerRevealed;
  } else {
    showScreen('board-view');
    $('board').replaceChildren();
    board.categories.forEach((category) => $('board').append(element('div', 'category-cell', category.name)));
    for (let row = 0; row < 5; row++) board.categories.forEach((category, ci) => {
      const used = state.answered[ci][row];
      const tile = element('button', 'clue-cell', used ? '✓' : money(category.questions[row].value));
      tile.type = 'button';
      tile.disabled = used;
      tile.setAttribute('aria-disabled', 'true');
      tile.setAttribute('aria-label', category.name + ', ' + money(category.questions[row].value) + (used ? ', answered' : ''));
      $('board').append(tile);
    });
    $('board-message').textContent = state.answered.flat().every(Boolean) ? "That's the game! Great playing." : '';
  }
}

function render() {
  document.body.classList.toggle('mobile-mode', role !== 'display');
  document.body.classList.toggle('lobby-display', role === 'display' && room.state.phase === 'lobby');
  $('players-panel').hidden = true;
  $('room-banner').hidden = false;
  $('room-banner-text').textContent = role.toUpperCase() + ' · GAME ' + room.room_code;
  $('copy-display-link').hidden = role !== 'host';
  $('home-button').hidden = false;
  $('home-button').textContent = 'Leave room';
  $('fullscreen-button').hidden = role !== 'display' || Boolean(document.fullscreenElement);
  if (role === 'player') return renderPlayer();
  if (room.state.phase === 'lobby') return renderLobby();
  const board = room.board_data || boards.find((item) => item.name === room.board_name);
  if (!board) { notice('The board is unavailable. Reload the page.'); return; }
  if (role === 'host') renderHost(board);
  else renderDisplay(board);
}

async function resetRoom(message = '') {
  clearInterval(pollTimer);
  const oldChannel = channel;
  channel = null;
  sessionStorage.removeItem('quiz-room');
  room = null;
  role = '';
  lastRevision = -1;
  hostBuzzes = [];
  myBuzzToken = null;
  buzzConfirmed = false;
  buzzPending = false;
  const url = new URL(window.location.href);
  url.searchParams.delete('mode');
  url.searchParams.delete('room');
  window.history.replaceState(null, '', url.href);
  $('room-banner').hidden = true;
  $('players-panel').hidden = true;
  $('home-button').hidden = true;
  $('fullscreen-button').hidden = true;
  document.body.classList.add('mobile-mode');
  document.body.classList.remove('lobby-display');
  showScreen('home-view');
  $('home-button').disabled = false;
  ['lobby-players', 'host-categories', 'host-score-controls', 'host-score-summary', 'player-scores', 'board'].forEach((id) => $(id).replaceChildren());
  ['lobby-code', 'player-name', 'player-code', 'room-banner-text', 'host-question', 'host-answer', 'clue-text', 'answer-text', 'display-link-fallback'].forEach((id) => { $(id).textContent = ''; });
  $('join-name').value = '';
  $('room-code').value = '';
  $('add-player-name').value = '';
  $('display-link-fallback').hidden = true;
  notice(message);
  if (oldChannel) await client.removeChannel(oldChannel).catch(() => {});
  if (document.fullscreenElement) await document.exitFullscreen().catch(() => {});
}

async function leaveRoom() {
  if (endingRoom || !room) return;
  endingRoom = true;
  $('home-button').disabled = true;
  const targetId = room.id;
  const shouldEndGame = role === 'host' || role === 'display';
  try {
    if (shouldEndGame) {
      notice('Ending game and removing room data...');
      await actionQueue;
      const { error } = await client.rpc('end_game_room', { p_room_id: targetId });
      if (error) throw error;
    }
    if (room?.id === targetId) await resetRoom(shouldEndGame ? 'Game ended. Room data has been removed.' : 'You left the room.');
  } catch (error) {
    notice('Could not leave the room: ' + error.message + '. Please try again.');
  } finally {
    endingRoom = false;
    $('home-button').disabled = false;
  }
}

$('choose-host').addEventListener('click', () => { $('host-form').hidden = false; $('join-form').hidden = true; });
$('choose-join').addEventListener('click', () => { $('join-form').hidden = false; $('host-form').hidden = true; });
$('host-form').addEventListener('submit', (event) => { event.preventDefault(); task(createRoom); });
$('join-form').addEventListener('submit', (event) => {
  event.preventDefault();
  notice('Joining...');
  task(async () => {
    try { await joinRoom($('room-code').value, $('join-name').value, false, $('join-avatar').value); }
    catch (error) { throw new Error('Failed to join: ' + error.message); }
  });
});
$('add-player-form').addEventListener('submit', (event) => {
  event.preventDefault();
  const name = $('add-player-name').value.trim();
  if (!name) return;
  hostAction('add_player', { name, avatar: $('add-player-avatar').value }).then((success) => { if (success) $('add-player-name').value = ''; });
});

['join-avatar', 'add-player-avatar'].forEach((id) => {
  $(id).addEventListener('change', () => setAvatarImage($(id + '-preview'), $(id).value));
});
if (typeof ResizeObserver !== 'undefined') new ResizeObserver(() => {
  if (!$('lobby-view').hidden) layoutLobbyPlayers();
}).observe($('lobby-stage'));
$('start-game').addEventListener('click', () => hostAction('start'));
$('buzzers-enabled').addEventListener('change', () => hostAction('set_buzzers', { enabled: $('buzzers-enabled').value === 'true' }));
$('buzz-button').addEventListener('click', buzzIn);
$('host-reveal').addEventListener('click', () => hostAction('reveal'));
$('host-back').addEventListener('click', () => hostAction('back'));
$('home-button').addEventListener('click', leaveRoom);
$('copy-display-link').addEventListener('click', async () => {
  const url = new URL(window.location.href);
  url.search = new URLSearchParams({ mode: 'display', room: room.room_code }).toString();
  try {
    await navigator.clipboard.writeText(url.href);
    $('copy-display-link').textContent = 'Display link copied';
  } catch {
    $('display-link-fallback').hidden = false;
    $('display-link-fallback').textContent = url.href;
  }
});
$('fullscreen-button').addEventListener('click', () => {
  document.documentElement.requestFullscreen().catch((error) => notice(error.message));
});
document.addEventListener('fullscreenchange', () => {
  document.body.classList.toggle('presentation-mode', Boolean(document.fullscreenElement));
  $('fullscreen-button').hidden = role !== 'display' || Boolean(document.fullscreenElement);
});
document.addEventListener('visibilitychange', () => {
  if (!document.hidden && room) refreshRoom().catch((error) => notice(error.message));
});

async function init() {
  try {
    const avatarResponse = await fetch(AVATAR_DIRECTORY + 'avatars.json');
    if (!avatarResponse.ok) throw new Error('Unable to load avatar choices.');
    const avatarData = await avatarResponse.json();
    if (!Array.isArray(avatarData) || !avatarData.length || avatarData.some((a) => !validAvatarFile(a.file) || typeof a.name !== 'string' || !a.name.trim())
      || new Set(avatarData.map((a) => a.file)).size !== avatarData.length) throw new Error('Invalid avatar manifest.');
    avatars = avatarData;
    populateAvatarPickers();
    const response = await fetch('./questions.json');
    if (!response.ok) throw new Error('Unable to load the board collection.');
    const data = await response.json();
    boards = data.boards;
    if (!Array.isArray(boards) || !boards.length) throw new Error('No boards available.');
    boards.forEach((board) => {
      if (!board.name || board.categories?.length !== 6 || board.categories.some((c) => c.questions?.length !== 5)) throw new Error('Invalid board: ' + board.name);
      const option = element('option', '', board.name);
      option.value = board.name;
      $('board-select').append(option);
    });
    $('board-select').firstElementChild.remove();
    $('board-select').disabled = false;
    $('create-room').disabled = false;
    const params = new URLSearchParams(window.location.search);
    if (params.get('mode') === 'display' && params.get('room')) {
      await task(() => joinRoom(params.get('room'), '', true));
    } else {
      const saved = JSON.parse(sessionStorage.getItem('quiz-room') || 'null');
      if (saved && ['host', 'player', 'display'].includes(saved.role)) {
        await task(async () => {
          await connection();
          const { data: restored, error } = await client.from('game_rooms').select('*').eq('id', saved.id).maybeSingle();
          if (error) { sessionStorage.removeItem('quiz-room'); throw error; }
          if (!restored) {
            await resetRoom();
            throw new Error('Game ended. Create or join a new room.');
          }
          if (saved.role === 'host' && restored.host_id !== userId) throw new Error('Host session unavailable.');
          role = saved.role;
          acceptRoom(restored);
          subscribe();
        });
      }
    }
  } catch (error) { notice(error.message); }
}
init();
