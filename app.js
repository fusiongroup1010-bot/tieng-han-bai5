(() => {
  const VOCAB = (window.BAI5_MANIFEST && window.BAI5_MANIFEST.vocab) || [];
  const EX = window.BAI5_EXERCISES || { mcq: [], trueFalse: [], fillBlank: [], translations: [], readings: [] };

  const GROUP_LABELS = {
    all: 'Tất cả',
    conj: 'Liên từ',
    letter1: 'Thư từ 1',
    letter2: 'Bưu điện 2',
    new1: 'Từ mới 1',
    new2: 'Từ mới 2',
  };

  const DB_KEY = 'bai5_users_db_v1';
  const MAX_USERS = 8;
  const TEACHER_PIN = '1234';
  // Dán URL Firebase Realtime Database vào đây (ví dụ: 'https://tieng-han-bai5-default-rtdb.asia-southeast1.firebasedatabase.app')
  const FIREBASE_DB_URL = 'https://tieng-han-bai5-default-rtdb.asia-southeast1.firebasedatabase.app';

  const TOTAL_PROGRESS_ITEMS =
    VOCAB.length +
    EX.trueFalse.length +
    EX.fillBlank.length +
    EX.translations.length +
    EX.readings.length +
    1; // +1 bài trắc nghiệm

  const db = {
    currentUser: null,
    speed: 1.0,
    users: {},
  };

  function isTeacherFromUrl() {
    const params = new URLSearchParams(window.location.search);
    return (
      params.get('admin') === '1' ||
      params.get('role') === 'teacher' ||
      window.location.hash.toLowerCase().includes('admin')
    );
  }

  function getCloudBaseUrl() {
    return FIREBASE_DB_URL.trim().replace(/\/+$/, '');
  }

  function normalizeUserKey(name) {
    return name
      .trim()
      .toLowerCase()
      .replace(/[.#$\[\]/]/g, '_');
  }

  async function syncUserToCloud(user) {
    const base = getCloudBaseUrl();
    if (!base || !user || !user.name) return;
    try {
      const key = normalizeUserKey(user.name);
      await fetch(`${base}/users/${encodeURIComponent(key)}.json`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(user),
      });
    } catch {
      // ignore offline errors; localStorage remains source of truth locally
    }
  }

  async function fetchCloudUsers() {
    const base = getCloudBaseUrl();
    if (!base) return false;
    try {
      const res = await fetch(`${base}/users.json`, { cache: 'no-store' });
      if (!res.ok) return false;
      const data = await res.json();
      if (data && typeof data === 'object') {
        const merged = { ...db.users };
        Object.values(data).forEach((remote) => {
          if (!remote || !remote.name) return;
          const localKey = findUserKeyByName(remote.name) || remote.name;
          const local = merged[localKey];
          if (!local || (remote.updatedAt || 0) >= (local.updatedAt || 0)) {
            merged[localKey] = remote;
          }
        });
        db.users = merged;
        persistDB();
        updateCloudBadge(true);
        return true;
      }
      updateCloudBadge(true);
      return true;
    } catch {
      updateCloudBadge(false, 'Không kết nối được máy chủ trực tuyến');
      return false;
    }
  }

  function updateCloudBadge(isOnline, customText = '') {
    const el = $('#cloudStatusBadge');
    if (!el) return;
    const base = getCloudBaseUrl();
    if (!base) {
      el.textContent = '💾 Chưa kết nối đồng bộ trực tuyến (đang lưu cục bộ trên máy này)';
      el.classList.remove('online');
      return;
    }
    if (customText) {
      el.textContent = `⚠️ ${customText}`;
      el.classList.remove('online');
      return;
    }
    if (isOnline) {
      el.textContent = '🟢 Đã đồng bộ bảng xếp hạng trực tuyến';
      el.classList.add('online');
    }
  }

  const state = {
    mode: 'flashcard',
    group: 'all',
    speed: 1.0,
    isTeacher: isTeacherFromUrl(),
    learned: new Set(),
    favs: new Set(),
    practiceDone: new Set(),
    // Flashcard
    fcDeck: [],
    fcIndex: 0,
    fcFlipped: false,
    // Quiz
    quizType: 'mixed',
    quizLen: '15',
    quizQuestions: [],
    quizIdx: 0,
    quizScore: 0,
    quizAnswered: false,
    quizMistakes: [],
    quizStartedAt: null,
    // Practice
    practiceType: 'tf',
    tfIdx: 0,
    tfAnswered: false,
    fillIdx: 0,
    fillAnswered: false,
    trIdx: 0,
    trBank: [],
    trSelectedIndices: [],
    rdIdx: 0,
    // Match
    matchTiles: [],
    matchSelected: null,
    matchMatchedIds: new Set(),
    matchMoves: 0,
    matchStartTime: null,
    matchTimerInterval: null,
    matchLocked: false,
  };

  let currentAudio = null;
  let currentAudioBtn = null;

  // --- Multi-User Persistence (Max 8 users) ---
  function createEmptyUser(name) {
    return {
      name,
      learned: [],
      favs: [],
      practiceDone: [],
      quizSession: null,
      lastResult: null,
      bestResult: null,
      attempts: 0,
      practiceState: { tfIdx: 0, fillIdx: 0, trIdx: 0, rdIdx: 0 },
      updatedAt: Date.now(),
    };
  }

  function loadDB() {
    try {
      const raw = localStorage.getItem(DB_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === 'object') {
          db.currentUser = parsed.currentUser || null;
          db.speed = parsed.speed === 0.75 ? 0.75 : 1.0;
          db.users = parsed.users && typeof parsed.users === 'object' ? parsed.users : {};
        }
      }
    } catch {
      // ignore corrupted storage
    }
    state.speed = db.speed;
    if (db.currentUser && db.users[db.currentUser]) {
      applyUserToState(db.users[db.currentUser]);
    }
  }

  function persistDB() {
    try {
      db.speed = state.speed;
      localStorage.setItem(DB_KEY, JSON.stringify(db));
    } catch {
      // ignore
    }
  }

  function getCurrentUser() {
    if (!db.currentUser || !db.users[db.currentUser]) return null;
    return db.users[db.currentUser];
  }

  function applyUserToState(user) {
    state.learned = new Set(Array.isArray(user.learned) ? user.learned : []);
    state.favs = new Set(Array.isArray(user.favs) ? user.favs : []);
    state.practiceDone = new Set(Array.isArray(user.practiceDone) ? user.practiceDone : []);
    const ps = user.practiceState || {};
    state.tfIdx = ps.tfIdx || 0;
    state.fillIdx = ps.fillIdx || 0;
    state.trIdx = ps.trIdx || 0;
    state.rdIdx = ps.rdIdx || 0;
  }

  function saveProgress() {
    const user = getCurrentUser();
    if (!user) return;
    user.learned = [...state.learned];
    user.favs = [...state.favs];
    user.practiceDone = [...state.practiceDone];
    user.practiceState = {
      tfIdx: state.tfIdx,
      fillIdx: state.fillIdx,
      trIdx: state.trIdx,
      rdIdx: state.rdIdx,
    };
    user.updatedAt = Date.now();
    persistDB();
    syncUserToCloud(user);
  }

  function markPracticeDone(key) {
    if (!state.practiceDone.has(key)) {
      state.practiceDone.add(key);
    }
    saveProgress();
    updateHeaderStats();
  }

  function findUserKeyByName(name) {
    const lower = name.trim().toLowerCase();
    return Object.keys(db.users).find((k) => k.toLowerCase() === lower) || null;
  }

  function selectOrCreateUser(rawName) {
    const name = rawName.trim();
    if (!name) {
      showToast('Vui lòng nhập tên của bạn.');
      return false;
    }

    const existingKey = findUserKeyByName(name);
    if (existingKey) {
      db.currentUser = existingKey;
    } else {
      const count = Object.keys(db.users).length;
      if (count >= MAX_USERS) {
        showToast(`Đã đủ ${MAX_USERS} người tham gia! Hãy chọn tên trong danh sách bên dưới.`);
        return false;
      }
      db.users[name] = createEmptyUser(name);
      db.currentUser = name;
    }

    applyUserToState(db.users[db.currentUser]);
    persistDB();
    updateHeaderStats();
    initFlashcards();
    $('#quizPlay').classList.add('hidden');
    $('#quizResult').classList.add('hidden');
    $('#quizSetup').classList.remove('hidden');
    updateQuizBanners();
    if (state.mode === 'practice') renderPractice();
    if (state.mode === 'leaderboard') renderLeaderboard($('#leaderboardBody'));
    closeUserModal();
    showToast(`Xin chào, ${db.currentUser}!`);
    return true;
  }

  function openUserModal() {
    $('#userNameInput').value = '';
    $('#userModal').classList.remove('hidden');
    setTimeout(() => $('#userNameInput').focus(), 50);
  }

  function closeUserModal() {
    if (!getCurrentUser()) {
      showToast('Vui lòng chọn hoặc nhập tên để bắt đầu học.');
      return;
    }
    $('#userModal').classList.add('hidden');
  }

  function renderSavedUsersList() {
    const keys = Object.keys(db.users);
    $('#userSlotCount').textContent = String(keys.length);
    const listEl = $('#savedUsersList');
    listEl.innerHTML = '';

    if (keys.length === 0) {
      listEl.innerHTML = '<div class="saved-user-meta">Chưa có người học nào. Nhập tên của bạn ở trên để bắt đầu!</div>';
      return;
    }

    keys.forEach((key) => {
      const u = db.users[key];
      const row = document.createElement('div');
      row.className = `saved-user-row${db.currentUser === key ? ' active' : ''}`;
      const statusText = u.quizSession
        ? `⏸️ Đang làm dở câu ${u.quizSession.quizIdx + 1}/${u.quizSession.questions.length}`
        : u.bestResult
        ? `🏆 Cao nhất: ${u.bestResult.score}/${u.bestResult.total} (${u.bestResult.pct}%)`
        : 'Chưa làm bài kiểm tra';

      row.innerHTML = `
        <div>
          <strong>${u.name}</strong>
          <div class="saved-user-meta">Đã thuộc ${u.learned.length}/40 từ · ${statusText}</div>
        </div>
        <span class="switch-link">${db.currentUser === key ? 'Đang chọn' : 'Chọn'}</span>
      `;
      row.addEventListener('click', () => selectOrCreateUser(u.name));
      listEl.appendChild(row);
    });
  }

  // --- Helpers ---
  const $ = (sel) => document.querySelector(sel);
  const $$ = (sel) => Array.from(document.querySelectorAll(sel));

  function showToast(msg) {
    const el = $('#toast');
    el.textContent = msg;
    el.classList.remove('hidden');
    clearTimeout(el._t);
    el._t = setTimeout(() => el.classList.add('hidden'), 2200);
  }

  function shuffle(arr) {
    const copy = arr.slice();
    for (let i = copy.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [copy[i], copy[j]] = [copy[j], copy[i]];
    }
    return copy;
  }

  function getGroupVocab(group = state.group) {
    return group === 'all' ? VOCAB : VOCAB.filter((v) => v.group === group);
  }

  function playAudio(src, btnEl = null) {
    if (!src) return;
    if (currentAudio) {
      currentAudio.pause();
      currentAudio.currentTime = 0;
    }
    if (currentAudioBtn) {
      currentAudioBtn.classList.remove('playing');
    }

    const audio = new Audio(src);
    audio.playbackRate = state.speed;
    currentAudio = audio;
    currentAudioBtn = btnEl;
    if (btnEl) btnEl.classList.add('playing');

    audio.addEventListener('ended', () => {
      if (btnEl) btnEl.classList.remove('playing');
      if (currentAudio === audio) {
        currentAudio = null;
        currentAudioBtn = null;
      }
    });
    audio.addEventListener('error', () => {
      if (btnEl) btnEl.classList.remove('playing');
      showToast('Không thể phát tệp âm thanh này.');
    });
    audio.play().catch(() => {
      if (btnEl) btnEl.classList.remove('playing');
    });
  }

  function updateHeaderStats() {
    const user = getCurrentUser();
    $('#currentUserName').textContent = user ? user.name : 'Chưa chọn';
    const totalVocab = VOCAB.length;
    const learned = state.learned.size;
    const quizDone = user && user.attempts > 0 ? 1 : 0;
    const doneCount = learned + state.practiceDone.size + quizDone;
    const pct = TOTAL_PROGRESS_ITEMS ? Math.min(100, Math.round((doneCount / TOTAL_PROGRESS_ITEMS) * 100)) : 0;

    $('#masteredCount').textContent = `${learned} / ${totalVocab}`;
    $('#progressSummary').textContent = `${doneCount} / ${TOTAL_PROGRESS_ITEMS}`;
    $('#overallProgressBar').style.width = `${pct}%`;
    $('#overallProgressPct').textContent = `${pct}%`;
    $('#speedLabel').textContent = `${state.speed}x`;
  }

  function updateTeacherUI() {
    document.body.classList.toggle('teacher-only', state.isTeacher);
    $('#leaderboardTabBtn').classList.toggle('hidden', !state.isTeacher);
    $('#teacherUnlockBtn').classList.toggle('hidden', !state.isTeacher);
    $('#teacherUnlockBtn').textContent = state.isTeacher ? '🔓 Giáo viên (Đang mở)' : '🔒 Giáo viên';
    if (!state.isTeacher && state.mode === 'leaderboard') {
      setMode('flashcard');
    }
  }

  function toggleLearned(id) {
    if (state.learned.has(id)) {
      state.learned.delete(id);
    } else {
      state.learned.add(id);
    }
    saveProgress();
    updateHeaderStats();
  }

  function toggleFav(id) {
    if (state.favs.has(id)) {
      state.favs.delete(id);
    } else {
      state.favs.add(id);
    }
    saveProgress();
    updateHeaderStats();
  }

  // --- Mode & Group Switching ---
  function setMode(mode) {
    state.mode = mode;
    $$('.mode-tab').forEach((btn) => {
      const active = btn.dataset.mode === mode;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-selected', String(active));
    });
    $$('.mode-panel').forEach((panel) => {
      panel.classList.toggle('active', panel.id === `mode-${mode}`);
    });

    const showGroupBar = mode === 'flashcard' || mode === 'match';
    $('#groupFilterBar').classList.toggle('hidden', !showGroupBar);

    if (mode === 'flashcard') renderFlashcard();
    if (mode === 'quiz') updateQuizBanners();
    if (mode === 'practice') renderPractice();
    if (mode === 'match' && state.matchTiles.length === 0) startMatchGame();
    if (mode === 'leaderboard') {
      renderLeaderboard($('#leaderboardBody'));
      fetchCloudUsers().then(() => renderLeaderboard($('#leaderboardBody')));
    }
  }

  function setGroup(group) {
    state.group = group;
    $$('.group-pill').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.group === group);
    });
    if (state.mode === 'flashcard') initFlashcards();
    if (state.mode === 'match') startMatchGame();
  }

  // --- MODE 1: FLASHCARD (40 từ) ---
  function initFlashcards(preserveShuffle = false) {
    const onlyUnlearned = $('#fcOnlyUnlearned').checked;
    let pool = getGroupVocab();
    if (onlyUnlearned) {
      pool = pool.filter((v) => !state.learned.has(v.id));
    }
    if (!preserveShuffle) {
      state.fcDeck = pool;
    }
    state.fcIndex = 0;
    state.fcFlipped = false;
    renderFlashcard();
  }

  function renderFlashcard() {
    const deck = state.fcDeck;
    const stage = $('#fcStage');
    const controls = $('#fcControls');
    const empty = $('#fcEmpty');

    $('#fcGroupBadge').textContent = GROUP_LABELS[state.group];

    if (!deck.length) {
      stage.classList.add('hidden');
      controls.classList.add('hidden');
      empty.classList.remove('hidden');
      $('#fcIndex').textContent = '0';
      $('#fcTotal').textContent = '0';
      return;
    }

    stage.classList.remove('hidden');
    controls.classList.remove('hidden');
    empty.classList.add('hidden');

    if (state.fcIndex >= deck.length) state.fcIndex = 0;
    const card = deck[state.fcIndex];

    $('#fcIndex').textContent = String(state.fcIndex + 1);
    $('#fcTotal').textContent = String(deck.length);

    $('#flashcard').classList.toggle('flipped', state.fcFlipped);
    $('#fcFrontGroup').textContent = GROUP_LABELS[card.group] || card.group;
    $('#fcImage').src = card.image;
    $('#fcImage').alt = card.ko;
    $('#fcWordKo').textContent = card.ko;
    $('#fcBackKo').textContent = card.ko;
    $('#fcWordVi').textContent = card.vi;
    $('#fcExKo').textContent = card.example_ko;
    $('#fcExVi').textContent = card.example_vi;

    const isFav = state.favs.has(card.id);
    $('#fcFavBtn').textContent = isFav ? '★' : '☆';
    $('#fcFavBtn').classList.toggle('active', isFav);
    $('#fcMasteredBadge').classList.toggle('hidden', !state.learned.has(card.id));

    if ($('#fcAutoAudio').checked && !state.fcFlipped && state.mode === 'flashcard') {
      playAudio(card.audio_word, $('#fcPlayWordBtn'));
    }
  }

  function flipFlashcard() {
    if (!state.fcDeck.length) return;
    state.fcFlipped = !state.fcFlipped;
    $('#flashcard').classList.toggle('flipped', state.fcFlipped);
  }

  function moveFlashcard(delta) {
    if (!state.fcDeck.length) return;
    state.fcIndex = (state.fcIndex + delta + state.fcDeck.length) % state.fcDeck.length;
    state.fcFlipped = false;
    renderFlashcard();
  }

  // --- MODE 2: QUIZ (Từ vựng + Ngữ pháp + Nghe) ---
  function makeListeningQuestion(target) {
    const distractors = shuffle(VOCAB.filter((v) => v.id !== target.id)).slice(0, 3);
    const optionsObj = shuffle([target, ...distractors]);
    return {
      kind: 'listen',
      categoryLabel: 'Nghe hiểu',
      audio: target.audio_word,
      question: 'Nghe phát âm tiếng Hàn và chọn đáp án đúng:',
      options: optionsObj.map((o) => o.vi),
      answer: optionsObj.findIndex((o) => o.id === target.id),
      explanation: `${target.ko} = ${target.vi}. Ví dụ: ${target.example_ko} (${target.example_vi})`,
    };
  }

  function mapCuratedMcq(q) {
    return {
      kind: 'curated',
      categoryLabel: q.category === 'vocab' ? 'Từ vựng' : 'Ngữ pháp',
      question: q.question,
      options: q.options,
      answer: q.answer,
      explanation: q.explanation,
    };
  }

  function saveQuizSession() {
    const user = getCurrentUser();
    if (!user) return;
    user.quizSession = {
      quizType: state.quizType,
      questions: state.quizQuestions,
      quizIdx: state.quizIdx,
      quizScore: state.quizScore,
      quizAnswered: state.quizAnswered,
      quizMistakes: state.quizMistakes,
      startedAt: state.quizStartedAt || Date.now(),
    };
    user.updatedAt = Date.now();
    persistDB();
    syncUserToCloud(user);
  }

  function clearQuizSession() {
    const user = getCurrentUser();
    if (!user) return;
    user.quizSession = null;
    user.updatedAt = Date.now();
    persistDB();
    syncUserToCloud(user);
  }

  function updateQuizBanners() {
    const user = getCurrentUser();
    const resumeEl = $('#quizResumeBanner');
    const lastEl = $('#quizLastResultBox');

    if (user && user.quizSession && Array.isArray(user.quizSession.questions) && user.quizSession.questions.length) {
      const sess = user.quizSession;
      const resumeAt = sess.quizAnswered ? Math.min(sess.quizIdx + 2, sess.questions.length) : sess.quizIdx + 1;
      $('#quizResumeText').textContent = `${user.name} đang làm dở Câu ${resumeAt} / ${sess.questions.length} · Điểm hiện tại: ${sess.quizScore}`;
      resumeEl.classList.remove('hidden');
    } else {
      resumeEl.classList.add('hidden');
    }

    if (user && user.lastResult) {
      const lr = user.lastResult;
      const br = user.bestResult || lr;
      lastEl.innerHTML = `
        <span>📊 <strong>Kết quả lần trước của ${user.name}:</strong> ${lr.score}/${lr.total} (${lr.pct}%)</span>
        <span>🏆 <strong>Thành tích cao nhất:</strong> ${br.score}/${br.total} (${br.pct}%) · Số lần làm: ${user.attempts || 1}</span>
      `;
      lastEl.classList.remove('hidden');
    } else {
      lastEl.classList.add('hidden');
    }
  }

  function resumeQuizSession() {
    const user = getCurrentUser();
    if (!user || !user.quizSession) return;
    const sess = user.quizSession;

    state.quizType = sess.quizType || 'mixed';
    state.quizQuestions = sess.questions;
    state.quizScore = sess.quizScore || 0;
    state.quizMistakes = sess.quizMistakes || [];
    state.quizStartedAt = sess.startedAt || Date.now();

    if (sess.quizAnswered) {
      if (sess.quizIdx + 1 >= sess.questions.length) {
        state.quizIdx = sess.quizIdx;
        showQuizResult();
        return;
      }
      state.quizIdx = sess.quizIdx + 1;
    } else {
      state.quizIdx = sess.quizIdx;
    }
    state.quizAnswered = false;

    $('#quizResumeBanner').classList.add('hidden');
    $('#quizLastResultBox').classList.add('hidden');
    $('#quizSetup').classList.add('hidden');
    $('#quizResult').classList.add('hidden');
    $('#quizPlay').classList.remove('hidden');
    renderQuizQuestion();
  }

  function startQuiz() {
    if (!getCurrentUser()) {
      openUserModal();
      return;
    }
    let questions = [];
    const reqLen = state.quizLen === 'all' ? null : Number(state.quizLen);

    if (state.quizType === 'listen-vi') {
      const count = reqLen ? Math.min(reqLen, VOCAB.length) : VOCAB.length;
      questions = shuffle(VOCAB).slice(0, count).map(makeListeningQuestion);
    } else if (state.quizType === 'mixed') {
      const vocabPool = shuffle(EX.mcq.filter((q) => q.category === 'vocab')).map(mapCuratedMcq);
      const grammarPool = shuffle(EX.mcq.filter((q) => q.category === 'grammar')).map(mapCuratedMcq);
      const listenPool = shuffle(VOCAB).map(makeListeningQuestion);

      const total = reqLen || (vocabPool.length + grammarPool.length + 10);
      const listenCount = Math.max(3, Math.round(total / 3));
      const grammarCount = Math.min(grammarPool.length, Math.round((total - listenCount) / 2));
      const vocabCount = Math.min(vocabPool.length, total - listenCount - grammarCount);

      questions = shuffle([
        ...vocabPool.slice(0, vocabCount),
        ...grammarPool.slice(0, grammarCount),
        ...listenPool.slice(0, listenCount),
      ]);
    } else {
      const pool = EX.mcq.filter((q) => q.category === state.quizType);
      const count = reqLen ? Math.min(reqLen, pool.length) : pool.length;
      questions = shuffle(pool).slice(0, count).map(mapCuratedMcq);
    }

    state.quizQuestions = questions;
    state.quizIdx = 0;
    state.quizScore = 0;
    state.quizAnswered = false;
    state.quizMistakes = [];
    state.quizStartedAt = Date.now();
    saveQuizSession();

    $('#quizResumeBanner').classList.add('hidden');
    $('#quizLastResultBox').classList.add('hidden');
    $('#quizSetup').classList.add('hidden');
    $('#quizResult').classList.add('hidden');
    $('#quizPlay').classList.remove('hidden');
    renderQuizQuestion();
  }

  function renderQuizQuestion() {
    const q = state.quizQuestions[state.quizIdx];
    const total = state.quizQuestions.length;
    state.quizAnswered = false;

    $('#quizProgressText').textContent = `Câu ${state.quizIdx + 1} / ${total}`;
    $('#quizCatBadge').textContent = q.categoryLabel;
    $('#quizScoreLive').textContent = String(state.quizScore);
    $('#quizProgressBar').style.width = `${Math.round(((state.quizIdx + 1) / total) * 100)}%`;
    $('#quizFeedback').classList.add('hidden');

    const promptArea = $('#quizPromptArea');
    const optionsEl = $('#quizOptions');
    optionsEl.innerHTML = '';

    if (q.kind === 'listen') {
      promptArea.innerHTML = `
        <p class="quiz-prompt-question" style="margin-bottom:12px;">${q.question}</p>
        <button id="quizReplayBtn" class="btn-primary-lg" type="button">🔊 Nghe lại từ vựng</button>
      `;
      const replayBtn = $('#quizReplayBtn');
      replayBtn.addEventListener('click', () => playAudio(q.audio, replayBtn));
      playAudio(q.audio, replayBtn);
    } else {
      promptArea.innerHTML = `<div class="quiz-prompt-question">${q.question}</div>`;
    }

    const letters = ['A', 'B', 'C', 'D'];
    q.options.forEach((optText, i) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'quiz-opt';
      btn.dataset.idx = String(i);
      btn.innerHTML = `<span style="opacity:.6; font-weight:800;">${letters[i]}.</span> <span>${optText}</span>`;
      btn.addEventListener('click', () => handleQuizAnswer(i, btn));
      optionsEl.appendChild(btn);
    });
  }

  function handleQuizAnswer(selectedIdx, btnEl) {
    if (state.quizAnswered) return;
    state.quizAnswered = true;

    const q = state.quizQuestions[state.quizIdx];
    const isCorrect = selectedIdx === q.answer;

    $$('#quizOptions .quiz-opt').forEach((b) => {
      b.disabled = true;
      if (Number(b.dataset.idx) === q.answer) b.classList.add('correct');
    });

    if (isCorrect) {
      state.quizScore++;
      $('#quizScoreLive').textContent = String(state.quizScore);
      $('#quizFeedbackText').innerHTML = `
        <div>✅ <strong>Chính xác!</strong></div>
        <div class="feedback-explain">${q.explanation}</div>
      `;
    } else {
      btnEl.classList.add('wrong');
      state.quizMistakes.push(q);
      $('#quizFeedbackText').innerHTML = `
        <div>❌ <strong>Chưa đúng.</strong> Đáp án đúng: <strong>${q.options[q.answer]}</strong></div>
        <div class="feedback-explain">${q.explanation}</div>
      `;
    }

    $('#quizNextBtn').textContent =
      state.quizIdx + 1 >= state.quizQuestions.length ? 'Xem kết quả →' : 'Câu tiếp theo →';
    $('#quizFeedback').classList.remove('hidden');
    saveQuizSession();
  }

  function showQuizResult() {
    $('#quizPlay').classList.add('hidden');
    $('#quizResult').classList.remove('hidden');

    const total = state.quizQuestions.length;
    const score = state.quizScore;
    const pct = Math.round((score / total) * 100);
    const durationSec = Math.max(1, Math.round((Date.now() - (state.quizStartedAt || Date.now())) / 1000));

    const user = getCurrentUser();
    if (user) {
      const resultObj = {
        score,
        total,
        pct,
        quizType: state.quizType,
        durationSec,
        finishedAt: Date.now(),
      };
      user.lastResult = resultObj;
      user.attempts = (user.attempts || 0) + 1;
      user.quizSession = null;

      const prevBest = user.bestResult;
      const isBetter =
        !prevBest ||
        pct > prevBest.pct ||
        (pct === prevBest.pct && score > prevBest.score) ||
        (pct === prevBest.pct && score === prevBest.score && durationSec < prevBest.durationSec);
      if (isBetter) {
        user.bestResult = resultObj;
      }
      user.updatedAt = Date.now();
      persistDB();
      syncUserToCloud(user).then(() => fetchCloudUsers()).then(() => {
        renderLeaderboard($('#quizResultLeaderboardBody'));
      });
    }

    $('#quizResultScore').textContent = `${score} / ${total} (${pct}%)`;
    $('#quizResultMsg').textContent =
      pct >= 80
        ? 'Rất tốt! Bạn nắm vững cả từ vựng và ngữ pháp Bài 5.'
        : 'Cố lên! Hãy xem lại giải thích các câu bị nhầm bên dưới nhé.';
    updateHeaderStats();

    const wrap = $('#quizMistakesWrap');
    const list = $('#quizMistakesList');
    list.innerHTML = '';

    if (state.quizMistakes.length === 0) {
      wrap.classList.add('hidden');
    } else {
      wrap.classList.remove('hidden');
      state.quizMistakes.forEach((m) => {
        const row = document.createElement('div');
        row.className = 'mistake-item';
        row.style.flexDirection = 'column';
        row.style.alignItems = 'flex-start';
        row.style.gap = '4px';
        row.innerHTML = `
          <div><strong>[${m.categoryLabel}]</strong> ${m.question.replace(/\n/g, ' ')}</div>
          <div style="color:var(--success); font-weight:600;">→ Đáp án: ${m.options[m.answer]}</div>
          <div style="color:var(--ink-muted); font-size:0.84rem;">${m.explanation}</div>
        `;
        list.appendChild(row);
      });
    }

    renderLeaderboard($('#quizResultLeaderboardBody'));
  }

  // --- MODE 5: LEADERBOARD ---
  function renderLeaderboard(containerEl) {
    if (!containerEl) return;
    const users = Object.values(db.users);
    containerEl.innerHTML = '';
    if (users.length === 0) {
      containerEl.innerHTML = '<div class="saved-user-meta">Chưa có ai tham gia làm bài. Hãy nhập tên để ghi danh đầu tiên!</div>';
      return;
    }

    const sorted = users.slice().sort((a, b) => {
      const ab = a.bestResult;
      const bb = b.bestResult;
      if (ab && !bb) return -1;
      if (!ab && bb) return 1;
      if (ab && bb) {
        if (bb.pct !== ab.pct) return bb.pct - ab.pct;
        if (bb.score !== ab.score) return bb.score - ab.score;
        if (ab.durationSec !== bb.durationSec) return ab.durationSec - bb.durationSec;
      }
      return (b.learned ? b.learned.length : 0) - (a.learned ? a.learned.length : 0);
    });

    const medals = ['🥇', '🥈', '🥉'];
    sorted.forEach((u, idx) => {
      const row = document.createElement('div');
      const isMe = db.currentUser === u.name;
      const topClass = idx < 3 && u.bestResult ? ` top-${idx + 1}` : '';
      row.className = `lb-row${topClass}${isMe ? ' current-user' : ''}`;

      const rankDisplay = idx < 3 && u.bestResult ? medals[idx] : `#${idx + 1}`;
      const statusText = u.quizSession
        ? `⏸️ Đang làm dở câu ${u.quizSession.quizIdx + 1}/${u.quizSession.questions.length}`
        : u.bestResult
        ? `Hoàn thành ${u.attempts || 1} lần · ${u.bestResult.durationSec}s`
        : 'Chưa hoàn thành bài thi';

      const scoreHtml = u.bestResult
        ? `${u.bestResult.pct}% <small>${u.bestResult.score}/${u.bestResult.total} câu</small>`
        : `— <small>Chưa có điểm</small>`;

      row.innerHTML = `
        <div class="lb-rank">${rankDisplay}</div>
        <div>
          <div class="lb-name">${u.name} ${isMe ? '<span class="group-badge">Bạn</span>' : ''}</div>
          <div class="lb-sub">Đã thuộc ${u.learned ? u.learned.length : 0}/40 từ · ${statusText}</div>
        </div>
        <div class="lb-score">${scoreHtml}</div>
      `;
      containerEl.appendChild(row);
    });
  }

  // --- MODE 3: PRACTICE ---
  function setPracticeType(ptype) {
    state.practiceType = ptype;
    $$('.practice-subtabs .subtab-btn').forEach((b) =>
      b.classList.toggle('active', b.dataset.ptype === ptype)
    );
    ['tf', 'fill', 'translate', 'reading'].forEach((t) => {
      $(`#practice-${t}`).classList.toggle('hidden', t !== ptype);
    });
    renderPractice();
  }

  function renderPractice() {
    if (state.practiceType === 'tf') renderTrueFalse();
    if (state.practiceType === 'fill') renderFillBlank();
    if (state.practiceType === 'translate') renderTranslation();
    if (state.practiceType === 'reading') renderReading();
  }

  // 3A: True / False
  function renderTrueFalse() {
    const list = EX.trueFalse;
    if (!list.length) return;
    const item = list[state.tfIdx % list.length];
    state.tfAnswered = false;

    $('#tfProgress').textContent = `Câu ${(state.tfIdx % list.length) + 1} / ${list.length}`;
    $('#tfStatement').textContent = item.statement;
    $('#tfFeedback').classList.add('hidden');
    $('#tfBtnTrue').disabled = false;
    $('#tfBtnFalse').disabled = false;
    $('#tfBtnTrue').classList.remove('correct', 'wrong');
    $('#tfBtnFalse').classList.remove('correct', 'wrong');
  }

  function handleTrueFalse(choiceBool) {
    if (state.tfAnswered) return;
    state.tfAnswered = true;
    const item = EX.trueFalse[state.tfIdx % EX.trueFalse.length];
    const isCorrect = choiceBool === item.isTrue;

    $('#tfBtnTrue').disabled = true;
    $('#tfBtnFalse').disabled = true;

    const chosenBtn = choiceBool ? $('#tfBtnTrue') : $('#tfBtnFalse');
    const rightBtn = item.isTrue ? $('#tfBtnTrue') : $('#tfBtnFalse');
    rightBtn.classList.add('correct');
    if (!isCorrect) chosenBtn.classList.add('wrong');

    const fixHtml = item.correction
      ? `<div style="margin-top:4px;">✏️ <strong>Sửa lại:</strong> ${item.correction}</div>`
      : '';
    $('#tfFeedbackText').innerHTML = `
      <div>${isCorrect ? '✅ <strong>Chính xác!</strong>' : '❌ <strong>Chưa đúng.</strong>'}</div>
      ${fixHtml}
      <div class="feedback-explain">${item.explanation}</div>
    `;
    $('#tfFeedback').classList.remove('hidden');
    markPracticeDone(`tf:${item.id}`);
  }

  // 3B: Fill in the blank (A, B, C, D)
  function renderFillBlank() {
    const list = EX.fillBlank;
    if (!list.length) return;
    const item = list[state.fillIdx % list.length];
    state.fillAnswered = false;

    $('#fillContext').textContent = item.context;
    $('#fillProgress').textContent = `Câu ${(state.fillIdx % list.length) + 1} / ${list.length}`;
    $('#fillPrompt').textContent = item.prompt;
    $('#fillHintText').textContent = item.hint;
    $('#fillFeedback').classList.add('hidden');

    const optsEl = $('#fillOptions');
    optsEl.innerHTML = '';
    const letters = ['A', 'B', 'C', 'D'];
    item.options.forEach((optText, i) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'quiz-opt';
      btn.dataset.idx = String(i);
      btn.innerHTML = `<span style="opacity:.6; font-weight:800;">${letters[i]}.</span> <span>${optText}</span>`;
      btn.addEventListener('click', () => handleFillAnswer(i, btn));
      optsEl.appendChild(btn);
    });
  }

  function handleFillAnswer(selectedIdx, btnEl) {
    if (state.fillAnswered) return;
    state.fillAnswered = true;
    const item = EX.fillBlank[state.fillIdx % EX.fillBlank.length];
    const isCorrect = selectedIdx === item.answer;

    $$('#fillOptions .quiz-opt').forEach((b) => {
      b.disabled = true;
      if (Number(b.dataset.idx) === item.answer) b.classList.add('correct');
    });
    if (!isCorrect) btnEl.classList.add('wrong');

    $('#fillFeedbackText').innerHTML = `
      <div>${
        isCorrect
          ? '✅ <strong>Chính xác!</strong>'
          : `❌ <strong>Chưa đúng.</strong> Đáp án đúng: <strong>${item.options[item.answer]}</strong>`
      }</div>
      <div class="feedback-explain">${item.explanation}</div>
    `;
    $('#fillFeedback').classList.remove('hidden');
    markPracticeDone(`fb:${item.id}`);
  }

  // 3C: Korean -> Vietnamese Translation (Hover hints + Vietnamese word-bank builder)
  function renderTranslation() {
    const list = EX.translations;
    if (!list.length) return;
    const item = list[state.trIdx % list.length];

    $('#trProgress').textContent = `Câu ${(state.trIdx % list.length) + 1} / ${list.length}`;
    $('#trFeedback').classList.add('hidden');

    const box = $('#trSentenceBox');
    box.innerHTML = '';
    item.tokens.forEach((tok) => {
      const span = document.createElement('span');
      span.className = 'tr-token';
      span.tabIndex = 0;
      span.dataset.hint = tok.hint;
      span.textContent = tok.word;
      box.appendChild(span);
    });

    state.trBank = shuffle([...item.correctChunks, ...item.distractors]);
    state.trSelectedIndices = [];
    renderTranslationBuilder();
  }

  function renderTranslationBuilder() {
    const tray = $('#trAnswerTray');
    const bank = $('#trWordBank');
    tray.innerHTML = '';
    bank.innerHTML = '';

    tray.classList.toggle('empty', state.trSelectedIndices.length === 0);

    state.trSelectedIndices.forEach((bankIdx, pos) => {
      const chip = document.createElement('button');
      chip.type = 'button';
      chip.className = 'vi-chip in-tray';
      chip.textContent = state.trBank[bankIdx];
      chip.title = 'Nhấn để bỏ từ này';
      chip.addEventListener('click', () => {
        state.trSelectedIndices.splice(pos, 1);
        renderTranslationBuilder();
      });
      tray.appendChild(chip);
    });

    state.trBank.forEach((text, idx) => {
      const isUsed = state.trSelectedIndices.includes(idx);
      const chip = document.createElement('button');
      chip.type = 'button';
      chip.className = `vi-chip${isUsed ? ' used' : ''}`;
      chip.textContent = text;
      chip.disabled = isUsed;
      chip.addEventListener('click', () => {
        state.trSelectedIndices.push(idx);
        renderTranslationBuilder();
      });
      bank.appendChild(chip);
    });
  }

  function checkTranslation() {
    const list = EX.translations;
    const item = list[state.trIdx % list.length];
    if (state.trSelectedIndices.length === 0) {
      showToast('Hãy chọn các từ tiếng Việt để ghép thành câu trước nhé.');
      return;
    }

    const userSentence = state.trSelectedIndices.map((i) => state.trBank[i]).join(' ').trim();
    const expectedSentence = item.correctChunks.join(' ').trim();
    const isCorrect = userSentence === expectedSentence;

    $('#trFeedbackText').innerHTML = `
      <div>${
        isCorrect
          ? '✅ <strong>Chính xác tuyệt đối!</strong>'
          : '❌ <strong>Chưa khớp hoàn toàn.</strong> Hãy thử sắp xếp lại hoặc xem đáp án chuẩn:'
      }</div>
      <div style="margin-top:6px;"><strong>Đáp án chuẩn:</strong> ${item.viSample}</div>
    `;
    $('#trFeedback').classList.remove('hidden');
    markPracticeDone(`tr:${item.id}`);
  }

  // 3D: Reading Comprehension
  function renderReading() {
    const list = EX.readings;
    if (!list.length) return;
    const passageObj = list[state.rdIdx % list.length];

    $$('.rd-switcher .chip-btn').forEach((b) =>
      b.classList.toggle('active', Number(b.dataset.rdidx) === state.rdIdx)
    );
    $('#rdTitle').textContent = passageObj.title;
    $('#rdPassage').textContent = passageObj.passage;

    const qWrap = $('#rdQuestions');
    qWrap.innerHTML = '';

    passageObj.questions.forEach((qItem, qIdx) => {
      const card = document.createElement('div');
      card.className = 'rd-q-card';
      card.innerHTML = `
        <div class="rd-q-title">Câu ${qIdx + 1}: ${qItem.q}</div>
        <div class="rd-q-vi">${qItem.qVi}</div>
        <div class="rd-opts"></div>
        <div class="rd-explain hidden"></div>
      `;

      const optsEl = card.querySelector('.rd-opts');
      const explainEl = card.querySelector('.rd-explain');

      qItem.options.forEach((opt, optIdx) => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'quiz-opt';
        btn.textContent = `${['A', 'B', 'C', 'D'][optIdx]}. ${opt}`;
        btn.addEventListener('click', () => {
          optsEl.querySelectorAll('button').forEach((b, idx) => {
            b.disabled = true;
            if (idx === qItem.answer) b.classList.add('correct');
          });
          if (optIdx !== qItem.answer) btn.classList.add('wrong');
          explainEl.textContent = `Giải thích: ${qItem.explanation}`;
          explainEl.classList.remove('hidden');
          markPracticeDone(`rd:${passageObj.id}`);
        });
        optsEl.appendChild(btn);
      });

      qWrap.appendChild(card);
    });
  }

  // --- MODE 4: MATCHING GAME ---
  function stopMatchTimer() {
    if (state.matchTimerInterval) {
      clearInterval(state.matchTimerInterval);
      state.matchTimerInterval = null;
    }
  }

  function formatDuration(ms) {
    const secs = Math.floor(ms / 1000);
    const m = String(Math.floor(secs / 60)).padStart(2, '0');
    const s = String(secs % 60).padStart(2, '0');
    return `${m}:${s}`;
  }

  function startMatchGame() {
    stopMatchTimer();
    const pool = getGroupVocab();
    const picked = shuffle(pool.length >= 6 ? pool : VOCAB).slice(0, 6);

    const tiles = [];
    picked.forEach((v) => {
      tiles.push({ key: `${v.id}-ko`, id: v.id, lang: 'ko', text: v.ko, audio: v.audio_word });
      tiles.push({ key: `${v.id}-vi`, id: v.id, lang: 'vi', text: v.vi });
    });

    state.matchTiles = shuffle(tiles);
    state.matchSelected = null;
    state.matchMatchedIds = new Set();
    state.matchMoves = 0;
    state.matchLocked = false;
    state.matchStartTime = Date.now();

    $('#matchMoves').textContent = '0';
    $('#matchTimer').textContent = '00:00';
    $('#matchWinBanner').classList.add('hidden');

    state.matchTimerInterval = setInterval(() => {
      $('#matchTimer').textContent = formatDuration(Date.now() - state.matchStartTime);
    }, 500);

    renderMatchBoard();
  }

  function renderMatchBoard() {
    const board = $('#matchBoard');
    board.innerHTML = '';

    state.matchTiles.forEach((tile) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `match-tile ${tile.lang}`;
      if (state.matchMatchedIds.has(tile.id)) btn.classList.add('matched');
      if (state.matchSelected && state.matchSelected.key === tile.key) btn.classList.add('selected');
      btn.textContent = tile.text;
      btn.dataset.key = tile.key;

      btn.addEventListener('click', () => handleMatchClick(tile, btn));
      board.appendChild(btn);
    });
  }

  function handleMatchClick(tile, btnEl) {
    if (state.matchLocked || state.matchMatchedIds.has(tile.id)) return;
    if (tile.lang === 'ko' && tile.audio) playAudio(tile.audio);

    if (!state.matchSelected) {
      state.matchSelected = tile;
      btnEl.classList.add('selected');
      return;
    }

    if (state.matchSelected.key === tile.key) {
      state.matchSelected = null;
      btnEl.classList.remove('selected');
      return;
    }

    if (state.matchSelected.lang === tile.lang) {
      const prevBtn = $(`.match-tile[data-key="${state.matchSelected.key}"]`);
      if (prevBtn) prevBtn.classList.remove('selected');
      state.matchSelected = tile;
      btnEl.classList.add('selected');
      return;
    }

    state.matchMoves++;
    $('#matchMoves').textContent = String(state.matchMoves);

    const first = state.matchSelected;
    const firstBtn = $(`.match-tile[data-key="${first.key}"]`);

    if (first.id === tile.id) {
      state.matchMatchedIds.add(tile.id);
      state.matchSelected = null;
      if (firstBtn) {
        firstBtn.classList.remove('selected');
        firstBtn.classList.add('matched');
      }
      btnEl.classList.add('matched');

      if (state.matchMatchedIds.size === 6) {
        stopMatchTimer();
        const elapsed = formatDuration(Date.now() - state.matchStartTime);
        $('#matchWinSummary').textContent = `Hoàn thành trong ${elapsed} với ${state.matchMoves} lượt thử.`;
        $('#matchWinBanner').classList.remove('hidden');
      }
    } else {
      state.matchLocked = true;
      if (firstBtn) firstBtn.classList.add('wrong');
      btnEl.classList.add('wrong');
      setTimeout(() => {
        if (firstBtn) firstBtn.classList.remove('selected', 'wrong');
        btnEl.classList.remove('wrong');
        state.matchSelected = null;
        state.matchLocked = false;
      }, 520);
    }
  }

  // --- Wire Events ---
  function bindEvents() {
    $$('.mode-tab').forEach((btn) =>
      btn.addEventListener('click', () => setMode(btn.dataset.mode))
    );

    $$('.group-pill').forEach((btn) =>
      btn.addEventListener('click', () => setGroup(btn.dataset.group))
    );

    $('#speedToggleBtn').addEventListener('click', () => {
      state.speed = state.speed === 1.0 ? 0.75 : 1.0;
      saveProgress();
      updateHeaderStats();
      showToast(`Tốc độ phát âm: ${state.speed}x`);
    });

    $('#resetProgressBtn').addEventListener('click', () => {
      if (!confirm('Bạn có chắc muốn đặt lại toàn bộ tiến độ đã thuộc và yêu thích?')) return;
      state.learned.clear();
      state.favs.clear();
      saveProgress();
      updateHeaderStats();
      initFlashcards();
      showToast('Đã đặt lại tiến độ học.');
    });

    // Flashcard
    $('#flashcard').addEventListener('click', (e) => {
      if (e.target.closest('button')) return;
      flipFlashcard();
    });
    $('#fcPlayWordBtn').addEventListener('click', (e) => {
      e.stopPropagation();
      const card = state.fcDeck[state.fcIndex];
      if (card) playAudio(card.audio_word, e.currentTarget);
    });
    $('#fcPlayExBtn').addEventListener('click', (e) => {
      e.stopPropagation();
      const card = state.fcDeck[state.fcIndex];
      if (card) playAudio(card.audio_example, e.currentTarget);
    });
    $('#fcFavBtn').addEventListener('click', (e) => {
      e.stopPropagation();
      const card = state.fcDeck[state.fcIndex];
      if (!card) return;
      toggleFav(card.id);
      renderFlashcard();
    });
    $('#fcPrevBtn').addEventListener('click', () => moveFlashcard(-1));
    $('#fcNextBtn').addEventListener('click', () => moveFlashcard(1));
    $('#fcNeedReviewBtn').addEventListener('click', () => {
      const card = state.fcDeck[state.fcIndex];
      if (card && state.learned.has(card.id)) toggleLearned(card.id);
      moveFlashcard(1);
    });
    $('#fcLearnedBtn').addEventListener('click', () => {
      const card = state.fcDeck[state.fcIndex];
      if (card && !state.learned.has(card.id)) toggleLearned(card.id);
      if ($('#fcOnlyUnlearned').checked) {
        initFlashcards(false);
      } else {
        moveFlashcard(1);
      }
    });
    $('#fcOnlyUnlearned').addEventListener('change', () => initFlashcards(false));
    $('#fcShuffleBtn').addEventListener('click', () => {
      state.fcDeck = shuffle(state.fcDeck);
      state.fcIndex = 0;
      state.fcFlipped = false;
      renderFlashcard();
      showToast('Đã trộn ngẫu nhiên bộ thẻ!');
    });

    // Quiz
    $$('#quizTypeSeg .seg-btn').forEach((btn) =>
      btn.addEventListener('click', () => {
        state.quizType = btn.dataset.qtype;
        $$('#quizTypeSeg .seg-btn').forEach((b) => b.classList.remove('active'));
        btn.classList.add('active');
      })
    );
    $$('#quizLenSeg .seg-btn').forEach((btn) =>
      btn.addEventListener('click', () => {
        state.quizLen = btn.dataset.qlen;
        $$('#quizLenSeg .seg-btn').forEach((b) => b.classList.remove('active'));
        btn.classList.add('active');
      })
    );
    $('#startQuizBtn').addEventListener('click', startQuiz);
    $('#quizNextBtn').addEventListener('click', () => {
      if (state.quizIdx + 1 >= state.quizQuestions.length) {
        showQuizResult();
      } else {
        state.quizIdx++;
        state.quizAnswered = false;
        saveQuizSession();
        renderQuizQuestion();
      }
    });
    $('#quizRetryBtn').addEventListener('click', startQuiz);
    $('#quizBackSetupBtn').addEventListener('click', () => {
      $('#quizResult').classList.add('hidden');
      $('#quizSetup').classList.remove('hidden');
      updateQuizBanners();
    });
    $('#resumeQuizBtn').addEventListener('click', resumeQuizSession);
    $('#discardResumeBtn').addEventListener('click', () => {
      clearQuizSession();
      updateQuizBanners();
      showToast('Đã bỏ bài làm dở cũ.');
    });

    // User profile & Leaderboard
    $('#currentUserPill').addEventListener('click', openUserModal);
    $('#currentUserPill').addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        openUserModal();
      }
    });
    $('#lbSwitchUserBtn').addEventListener('click', openUserModal);
    const lbRefreshBtn = $('#lbRefreshBtn');
    if (lbRefreshBtn) {
      lbRefreshBtn.addEventListener('click', async () => {
        lbRefreshBtn.textContent = '⏳ Đang tải...';
        await fetchCloudUsers();
        renderLeaderboard($('#leaderboardBody'));
        lbRefreshBtn.textContent = '🔄 Làm mới';
        showToast(getCloudBaseUrl() ? 'Đã làm mới bảng xếp hạng trực tuyến!' : 'Chưa kết nối Firebase trực tuyến.');
      });
    }
    $('#teacherUnlockBtn').addEventListener('click', () => {
      if (state.isTeacher) {
        state.isTeacher = false;
        updateTeacherUI();
        showToast('Đã khóa chế độ giáo viên.');
        return;
      }
      const pin = prompt('Nhập mã giáo viên để xem Bảng xếp hạng (mặc định: 1234):');
      if (pin === null) return;
      if (pin.trim() === TEACHER_PIN) {
        state.isTeacher = true;
        updateTeacherUI();
        setMode('leaderboard');
        showToast('Đã mở quyền giáo viên.');
      } else {
        showToast('Mã giáo viên không đúng.');
      }
    });
    $('#userModalCloseBtn').addEventListener('click', closeUserModal);
    $('#userModal').addEventListener('click', (e) => {
      if (e.target.id === 'userModal') closeUserModal();
    });
    $('#userForm').addEventListener('submit', (e) => {
      e.preventDefault();
      selectOrCreateUser($('#userNameInput').value);
    });

    // Practice
    $$('.practice-subtabs .subtab-btn').forEach((btn) =>
      btn.addEventListener('click', () => setPracticeType(btn.dataset.ptype))
    );
    $('#tfBtnTrue').addEventListener('click', () => handleTrueFalse(true));
    $('#tfBtnFalse').addEventListener('click', () => handleTrueFalse(false));
    $('#tfNextBtn').addEventListener('click', () => {
      state.tfIdx = (state.tfIdx + 1) % EX.trueFalse.length;
      renderTrueFalse();
    });

    $('#fillNextBtn').addEventListener('click', () => {
      state.fillIdx = (state.fillIdx + 1) % EX.fillBlank.length;
      renderFillBlank();
    });

    $('#trCheckBtn').addEventListener('click', checkTranslation);
    $('#trClearBtn').addEventListener('click', () => {
      state.trSelectedIndices = [];
      $('#trFeedback').classList.add('hidden');
      renderTranslationBuilder();
    });
    $('#trNextBtn').addEventListener('click', () => {
      state.trIdx = (state.trIdx + 1) % EX.translations.length;
      renderTranslation();
    });

    $$('.rd-switcher .chip-btn').forEach((btn) =>
      btn.addEventListener('click', () => {
        state.rdIdx = Number(btn.dataset.rdidx);
        renderReading();
      })
    );

    // Match
    $('#matchRestartBtn').addEventListener('click', startMatchGame);
    $('#matchPlayAgainBtn').addEventListener('click', startMatchGame);

    // Keyboard shortcuts for Flashcard
    document.addEventListener('keydown', (e) => {
      if (state.mode === 'flashcard' && state.fcDeck.length) {
        const tag = document.activeElement && document.activeElement.tagName;
        if (tag === 'INPUT' || tag === 'TEXTAREA') return;
        if (e.code === 'Space') {
          e.preventDefault();
          flipFlashcard();
        } else if (e.key === 'ArrowRight') {
          moveFlashcard(1);
        } else if (e.key === 'ArrowLeft') {
          moveFlashcard(-1);
        } else if (e.key.toLowerCase() === 'a') {
          playAudio(state.fcDeck[state.fcIndex].audio_word, $('#fcPlayWordBtn'));
        } else if (e.key.toLowerCase() === 's') {
          playAudio(state.fcDeck[state.fcIndex].audio_example, $('#fcPlayExBtn'));
        } else if (e.key === '1') {
          $('#fcNeedReviewBtn').click();
        } else if (e.key === '2') {
          $('#fcLearnedBtn').click();
        }
      }
    });
  }

  // --- Init ---
  loadDB();
  updateHeaderStats();
  updateTeacherUI();
  updateCloudBadge(false);
  bindEvents();
  if (state.isTeacher) {
    setMode('leaderboard');
  } else {
    initFlashcards();
    updateQuizBanners();
    if (!getCurrentUser()) {
      openUserModal();
    }
  }
})();
