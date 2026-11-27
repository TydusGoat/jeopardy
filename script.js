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
  render();
}

function subscribe() {
  if (channel) client.removeChannel(channel);
  clearInterval(pollTimer);
  const id = room.id;
  channel = client.channel('room-' + id).on('postgres_changes', {
    event: 'UPDATE', schema: 'public', table: 'game_rooms', filter: 'id=eq.' + id,
  }, ({ new: next }) => { if (room?.id === id) { acceptRoom(next); notice(''); } })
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

async function joinRoom(code, name, display = false) {
  await connection();
  const rpc = display ? 'join_game_room' : 'join_player_room';
  const args = display ? { p_room_code: code.trim() } : { p_room_code: code.trim(), p_name: name.trim() };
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
    row.append(element('span', 'player-score-name', player.name), element('strong', 'player-score-total', money(player.score)));
    target.append(row);
  });
}

function renderLobby() {
  const players = room.state.players;
  showScreen('lobby-view');
  $('lobby-code').textContent = room.room_code;
  $('lobby-board').textContent = room.board_name;
  $('player-count').textContent = '(' + players.length + ')';
  $('lobby-players').replaceChildren();
  if (!players.length) $('lobby-players').append(element('li', 'empty-lobby', 'Waiting for players to join...'));
  players.forEach((player) => $('lobby-players').append(element('li', 'lobby-player', player.name)));
  $('host-lobby-controls').hidden = role !== 'host';
  $('lobby-wait').hidden = role === 'host';
  $('start-game').disabled = !players.length;
}

function renderPlayer() {
  showScreen('player-view');
  const player = room.state.players.find((item) => item.id === userId);
  $('player-name').textContent = player?.name || 'Player';
  $('player-code').textContent = room.room_code;
  $('player-status').textContent = player ? 'Joined successfully' : 'Your player is no longer in this room.';
  $('player-score').textContent = money(player?.score || 0);
  $('player-phase').textContent = room.state.phase === 'lobby'
    ? 'Waiting in the lobby. The host will start the game.'
    : 'Game in progress. Watch the main display for clues.';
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
    $('host-answer-panel').hidden = !state.answerRevealed;
    $('host-score-controls').replaceChildren();
    state.players.forEach((player) => {
      const row = element('div', 'host-score-row');
      const info = element('div', 'host-player-info');
      info.append(element('strong', '', player.name), element('span', '', money(player.score)));
      const controls = element('div', 'host-adjustments');
      [-1, 1].forEach((direction) => {
        const button = element('button', direction < 0 ? 'score-minus' : 'score-plus', (direction < 0 ? '−' : '+') + money(question.value));
        button.type = 'button';
        button.setAttribute('aria-label', (direction < 0 ? 'Subtract from ' : 'Add to ') + player.name + ': ' + money(question.value));
        button.addEventListener('click', () => hostAction('score', { playerId: player.id, direction }));
        controls.append(button);
      });
      row.append(info, controls);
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
  const url = new URL(window.location.href);
  url.searchParams.delete('mode');
  url.searchParams.delete('room');
  window.history.replaceState(null, '', url.href);
  $('room-banner').hidden = true;
  $('players-panel').hidden = true;
  $('home-button').hidden = true;
  $('fullscreen-button').hidden = true;
  document.body.classList.add('mobile-mode');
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
    try { await joinRoom($('room-code').value, $('join-name').value); }
    catch (error) { throw new Error('Failed to join: ' + error.message); }
  });
});
$('add-player-form').addEventListener('submit', (event) => {
  event.preventDefault();
  const name = $('add-player-name').value.trim();
  if (!name) return;
  hostAction('add_player', { name }).then((success) => { if (success) $('add-player-name').value = ''; });
});
$('start-game').addEventListener('click', () => hostAction('start'));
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
