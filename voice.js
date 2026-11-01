'use strict';

/* =========================================================
   Mode oral : réviser à voix haute sans toucher l'écran (en voiture, par exemple)
   - L'appli lit la carte (synthèse vocale du navigateur), puis écoute après un bip :
       « retourne » → lit la réponse ; « suivante », « répète », « précédente », « pause », « reprends », « stop »
       cartes à réviser : « raté », « difficile », « bien », « facile » enregistrent la note
   - Sans réponse, la carte se retourne puis passe toute seule après settings.oralAuto secondes (0 = jamais)
   - Mode podcast (settings.oralMode = 'podcast') : aucune écoute, l'appli enchaîne seule
   - Toucher l'écran n'importe où = retourner la carte, puis carte suivante
   Chargé avant app.js : les fonctions d'app.js ne sont appelées qu'à l'exécution.
   ========================================================= */
const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition;
const canSpeak = 'speechSynthesis' in window;
const oral = {
  run: 0, rec: null, timer: null, retry: null, tick: null, wake: null, audio: null, voice: null, utter: null,
  status: ['speaking', '', ''], heard: '', heardAt: 0, micOff: '', note: '', netErr: false, cancelAt: 0,
};
const RATINGS = ['again', 'hard', 'good', 'easy'];
const RATING_WORDS = ['Raté', 'Difficile', 'Bien', 'Facile'];
// Mots reconnus pour chaque commande (minuscules, sans accents)
const ORAL_WORDS = {
  flip: ['retourne', 'retourner', 'retournes', 'retournez', 'tourne', 'reponse', 'verso'],
  next: ['suivante', 'suivant', 'suivantes', 'suivants', 'passe', 'continue', 'next'],
  repeat: ['repete', 'repeter', 'repetes', 'encore', 'relis', 'relire'],
  prev: ['precedente', 'precedent', 'reviens'],
  pause: ['pause', 'attends', 'attend'],
  resume: ['reprends', 'reprend', 'reprendre', 'continue', 'continuer'],
  stop: ['stop', 'arrete', 'arreter', 'termine', 'terminer'],
  again: ['rate', 'rater', 'ratee', 'rates', 'oublie', 'revoir'],
  hard: ['difficile', 'dur'],
  good: ['bien', 'ok', 'okay', 'correct'],
  easy: ['facile'],
};

function teardownOral() {
  oralStop();
  releaseWake();
  document.body.classList.remove('oral-mode');
}
// Interrompt la lecture, l'écoute et les minuteries en cours (les rappels encore en attente sont ignorés)
function oralStop() {
  oral.run++;
  clearTimeout(oral.timer);
  clearTimeout(oral.retry);
  clearInterval(oral.tick);
  if (oral.rec) {
    const r = oral.rec;
    oral.rec = null;
    r.onend = r.onresult = r.onerror = null;
    try { r.abort(); } catch { /* déjà arrêtée */ }
    setAudioSession('playback');
  }
  if (canSpeak && (speechSynthesis.speaking || speechSynthesis.pending)) {
    speechSynthesis.cancel();
    oral.cancelAt = Date.now();
  }
}

/* ---------- Écran de réglages ---------- */
function frenchVoices() {
  return canSpeak ? speechSynthesis.getVoices().filter(v => /^fr/i.test(v.lang)) : [];
}
function pickVoice() {
  const vs = frenchVoices();
  return vs.find(v => v.voiceURI === settings.oralVoice)
    || vs.find(v => /^fr[-_]FR/i.test(v.lang) && v.localService)
    || vs.find(v => /^fr[-_]FR/i.test(v.lang)) || vs[0] || null;
}
function fillVoices(sel) {
  const vs = frenchVoices(), cur = pickVoice();
  sel.innerHTML = vs.length
    ? vs.map(v => `<option value="${esc(v.voiceURI)}" ${v === cur ? 'selected' : ''}>${esc(v.name)} (${esc(v.lang)})</option>`).join('')
    : '<option value="">Voix française par défaut</option>';
}
// La liste des voix arrive parfois après le chargement de la page
if (canSpeak) speechSynthesis.onvoiceschanged = () => { const sel = document.getElementById('o-voice'); if (sel) fillVoices(sel); };

function renderOralSetup() {
  const deck = state.deck;
  document.body.classList.remove('oral-mode');
  const due = dueCount(deck), all = deck.cards.length;
  const cards = settings.oralCards === 'all' || !due ? 'all' : 'due';
  const mode = settings.oralMode === 'podcast' || !SpeechRec ? 'podcast' : 'voice';
  const opts = (list, cur, fmt) => list.map(v => `<option value="${v}" ${v === cur ? 'selected' : ''}>${fmt(v)}</option>`).join('');
  const sec = v => `${v} s`;
  app.innerHTML = `<div class="oral-setup">
    <h2 class="oral-title">${ICON.speaker} Mode oral</h2>
    <p class="muted">L’appli lit chaque carte à voix haute. Après le bip, dis <b>« retourne »</b> pour entendre la réponse, puis <b>« suivante »</b> : pas besoin de toucher le téléphone.</p>
    <h3 class="section">Cartes</h3>
    <div class="vid-options">
      <label class="vid-opt"><input type="radio" name="ocards" value="due" ${cards === 'due' ? 'checked' : ''} ${due ? '' : 'disabled'}>
        <span><b>À réviser (${due})</b><small>${due ? 'Révision espacée : tu notes à la voix (« raté », « difficile », « bien », « facile »), ta progression est enregistrée.' : 'Aucune carte à réviser pour le moment.'}</small></span></label>
      <label class="vid-opt"><input type="radio" name="ocards" value="all" ${cards === 'all' ? 'checked' : ''}>
        <span><b>Toutes les cartes (${all})</b><small>Dans l’ordre du paquet${settings.shuffle ? ' (mélangées : option « ordre aléatoire » activée)' : ''}, sans notation.</small></span></label>
    </div>
    <h3 class="section">Fonctionnement</h3>
    <div class="vid-options">
      <label class="vid-opt"><input type="radio" name="omode" value="voice" ${mode === 'voice' ? 'checked' : ''} ${SpeechRec ? '' : 'disabled'}>
        <span><b>Commandes vocales</b><small>${SpeechRec ? 'Tu pilotes à la voix. La première fois, le téléphone demande l’accès au micro et à la reconnaissance vocale.' : 'Reconnaissance vocale indisponible sur ce navigateur.'}</small></span></label>
      <label class="vid-opt"><input type="radio" name="omode" value="podcast" ${mode === 'podcast' ? 'checked' : ''}>
        <span><b>Mode podcast</b><small>Sans micro : question, temps de réflexion, réponse, carte suivante. Fonctionne hors connexion.</small></span></label>
    </div>
    <div class="options">
      <label class="oral-field" data-for="voice"><span>Si tu ne dis rien, continuer après</span>
        <select id="o-auto">${opts([6, 10, 15, 25, 0], settings.oralAuto ?? 10, v => v ? sec(v) : 'jamais')}</select></label>
      <label class="oral-field" data-for="podcast"><span>Temps de réflexion</span>
        <select id="o-think">${opts([5, 8, 12, 20], settings.oralThink ?? 8, sec)}</select></label>
      <label class="oral-field" data-for="podcast"><span>Pause après la réponse</span>
        <select id="o-gap">${opts([2, 3, 5, 8], settings.oralGap ?? 3, sec)}</select></label>
      <label class="oral-field"><span>Vitesse de lecture</span>
        <select id="o-rate">${opts([0.85, 1, 1.2], settings.oralRate ?? 1, v => ({ 0.85: 'Lente', 1: 'Normale', 1.2: 'Rapide' })[v])}</select></label>
      <label class="oral-field"><span>Voix</span><select id="o-voice"></select></label>
    </div>
    <div class="row oral-start">
      <button class="btn" data-act="oral" data-cmd="test" ${canSpeak ? '' : 'disabled'}>${ICON.speaker} Tester la voix</button>
      <button class="btn primary big" data-act="oral" data-cmd="begin" ${canSpeak ? '' : 'disabled'}>Démarrer</button>
    </div>
    ${canSpeak ? '' : '<p class="notice">La lecture à voix haute n’est pas disponible sur ce navigateur.</p>'}
    <details class="oral-help"><summary>Les commandes vocales</summary>
      <ul>
        <li><b>« retourne »</b> : entendre la réponse</li>
        <li><b>« suivante »</b> : carte suivante (sans noter)</li>
        <li><b>« raté », « difficile », « bien », « facile »</b> : noter la carte (cartes à réviser)</li>
        <li><b>« répète »</b> : relire la carte · <b>« précédente »</b> : revenir en arrière (toutes les cartes)</li>
        <li><b>« pause »</b>, puis <b>« reprends »</b> · <b>« stop »</b> : terminer la séance</li>
      </ul>
      <p class="hint">Parle après le bip, pas pendant la lecture. Toucher l’écran n’importe où retourne aussi la carte, puis passe à la suivante.</p>
    </details>
    <p class="hint">Sur iPhone : si tu n’entends rien, désactive le <b>mode silencieux</b>. Garde l’appli ouverte au premier plan : l’écran reste allumé pendant la séance. Baisse la radio pour que l’appli te comprenne. Téléphone sur un support, séance lancée avant de démarrer.</p>
  </div>`;
  const f = $('.oral-setup');
  fillVoices($('#o-voice', f));
  const syncFields = () => {
    const m = f.querySelector('input[name=omode]:checked')?.value;
    f.querySelectorAll('[data-for]').forEach(el => { el.hidden = el.dataset.for !== m; });
  };
  f.querySelectorAll('input[name=omode]').forEach(el => { el.onchange = syncFields; });
  syncFields();
}

function readOralForm() {
  const f = $('.oral-setup');
  if (!f) return;
  const val = name => f.querySelector(`input[name=${name}]:checked`)?.value;
  Object.assign(settings, {
    oralCards: val('ocards') || 'all',
    oralMode: val('omode') || 'podcast',
    oralAuto: +$('#o-auto', f).value,
    oralThink: +$('#o-think', f).value,
    oralGap: +$('#o-gap', f).value,
    oralRate: +$('#o-rate', f).value,
    oralVoice: $('#o-voice', f).value || '',
  });
  saveSettings();
}

function testVoice() {
  readOralForm();
  oralStop();
  oral.voice = pickVoice();
  setAudioSession('playback');
  speak(['Bonjour ! C’est cette voix qui lira tes cartes.'], oral.run);
}

// Appelé au toucher de « Démarrer » : sur iPhone, la première lecture doit partir de ce toucher
function oralBegin() {
  readOralForm();
  state.session = newSession(state.deck, settings.oralCards === 'all' ? 'browse' : 'due', { oral: true, rated: 0, skipped: 0 });
  Object.assign(oral, { voice: pickVoice(), micOff: '', note: '', netErr: false });
  try {
    oral.audio ||= new (window.AudioContext || window.webkitAudioContext)();
    oral.audio.resume();
  } catch { /* pas de bip */ }
  setAudioSession('playback');
  keepAwake();
  oralGo();
}

/* ---------- Écran de la séance ---------- */
function renderOral(anim = '') {
  const s = state.session, deck = state.deck;
  if (s.setup) return renderOralSetup();
  const card = currentCard(s);
  if (!card) return;
  document.body.classList.add('oral-mode');
  const browse = s.mode === 'browse';
  const [pos, total] = browse ? [s.index + 1, s.order.length] : [Math.min(s.done + 1, s.total), s.total];
  const [q, a] = s.reverse ? [card.back, card.front] : [card.front, card.back];
  app.innerHTML = `<div class="oral">
    <div class="split-progress"><div style="width:${total ? Math.round((pos - 1) / total * 100) : 0}%"></div></div>
    <div class="split-bar">
      <button class="split-btn" data-act="oral" data-cmd="quit" aria-label="Quitter le mode oral" title="Quitter">${ICON.close}</button>
      <span class="split-count">${pos} / ${total} · ${browse ? 'toutes les cartes' : 'à réviser'}</span>
      <button class="split-btn" data-act="oral" data-cmd="repeat" aria-label="Relire la carte" title="Relire">${ICON.cycle}</button>
      <button class="split-btn" data-act="oral" data-cmd="pause" id="oral-pause"></button>
    </div>
    <div class="oral-body" data-act="oral" data-cmd="tap">
      <div class="oral-inner ${anim}">${s.flipped
        ? `<div class="face-q md">${md(q, deck)}</div><div class="md oral-answer">${md(a, deck) || '<p class="muted">(vide)</p>'}</div>`
        : `<div class="md oral-question">${md(q, deck)}</div>`}</div>
    </div>
    <p class="oral-note" id="oral-note" hidden></p>
    <div class="oral-status" id="oral-status" aria-live="polite"></div>
    ${!browse && s.flipped ? `<div class="rate oral-rate">${RATINGS.map((r, i) =>
      `<button class="btn rate-${r}" data-act="oral" data-cmd="${r}"><span>${RATING_WORDS[i]}</span><small>${fmtInterval(card, i)}</small></button>`).join('')}</div>` : ''}
    <p class="split-hint">${!s.flipped ? 'Touche l’écran pour retourner la carte' : browse ? 'Touche l’écran pour la carte suivante' : 'Dis ta note, ou touche un bouton'}</p>
  </div>`;
  renderPauseBtn();
  renderNote();
}

function setStatus(kind, title, sub = '') {
  oral.status = [kind, title, sub];
  const el = $('#oral-status');
  if (!el) return;
  const heard = Date.now() - oral.heardAt < 3500 ? oral.heard : '';
  const ico = { listening: ICON.mic, speaking: ICON.speaker, paused: ICON.pause }[kind] || ICON.cycle;
  el.dataset.kind = kind;
  el.innerHTML = `<span class="oral-ico">${ico}</span><span class="oral-msg"><b>${esc(title)}</b>${sub ? `<small>${esc(sub)}</small>` : ''}${heard ? `<small class="oral-heard">Entendu : « ${esc(heard)} » — pas compris</small>` : ''}</span>`;
}
function renderPauseBtn() {
  const b = $('#oral-pause');
  if (!b) return;
  const p = state.session.paused;
  b.innerHTML = p ? ICON.play : ICON.pause;
  b.title = p ? 'Reprendre' : 'Pause';
  b.setAttribute('aria-label', b.title);
}
function renderNote() {
  const el = $('#oral-note');
  if (!el) return;
  el.hidden = !oral.note;
  el.innerHTML = oral.note ? esc(oral.note) + (oral.micOff ? ' <button class="btn" data-act="oral" data-cmd="mic">Réessayer le micro</button>' : '') : '';
}

/* ---------- Déroulement ---------- */
// Affiche la carte en cours, la lit, puis écoute (ou attend en mode podcast)
function oralGo(anim = '', prefix = []) {
  oralStop();
  const s = state.session;
  s.paused = false;
  oral.heardAt = 0;
  if (s.mode === 'browse' ? s.index >= s.order.length : !s.queue.length) return oralEnd();
  const card = currentCard(s);
  if (!card) { // carte supprimée entre-temps (synchronisation)
    if (s.mode === 'browse') s.order.splice(s.index, 1);
    else s.queue.shift();
    return oralGo(anim, prefix);
  }
  renderOral(anim);
  const token = oral.run;
  const [q, a] = s.reverse ? [card.back, card.front] : [card.front, card.back];
  setStatus('speaking', s.flipped ? 'Réponse' : 'Question', 'Lecture en cours…');
  speak([...prefix, ...speechLines(s.flipped ? a : q)], token)
    .then(ok => { if (ok) (s.flipped ? afterAnswer : afterQuestion)(token); });
}

const useMic = () => settings.oralMode !== 'podcast' && !!SpeechRec && !oral.micOff;
// Délai sans réponse avant de continuer ; sans réseau, la reconnaissance ne marche plus : on avance quand même
const autoSec = () => (settings.oralAuto ?? 10) || (oral.netErr ? 15 : 0);

function afterQuestion(token, now = false) {
  const s = state.session;
  if (!useMic()) return countdown(token, settings.oralThink ?? 8, n => setStatus('waiting', 'Réfléchis…', `Réponse dans ${n} s`), oralFlip);
  const auto = autoSec();
  setStatus('listening', 'À toi', 'Dis « retourne »');
  listen(token, {
    now, timeout: auto, onTimeout: oralFlip,
    allowed: ['flip', 'next', 'repeat', ...(s.mode === 'browse' ? ['prev'] : []), 'pause', 'stop'],
    onTick: n => setStatus('listening', 'À toi', `Dis « retourne » · réponse dans ${n} s`),
  });
}
function afterAnswer(token, now = false) {
  const s = state.session;
  if (!useMic()) return countdown(token, settings.oralGap ?? 3, n => setStatus('waiting', 'Carte suivante', `dans ${n} s`), oralNext);
  const due = s.mode === 'due';
  const [title, hint] = due ? ['Ta note ?', '« raté », « difficile », « bien » ou « facile »'] : ['Et maintenant ?', 'Dis « suivante » ou « répète »'];
  const auto = autoSec();
  setStatus('listening', title, hint);
  listen(token, {
    now, timeout: auto, onTimeout: oralNext,
    allowed: due ? [...RATINGS, 'next', 'repeat', 'pause', 'stop'] : ['next', 'repeat', 'prev', 'pause', 'stop'],
    onTick: n => setStatus('listening', title, `${hint} · suite dans ${n} s`),
  });
}

// Mode podcast : compte à rebours affiché, puis étape suivante
function countdown(token, sec, show, done) {
  let left = sec;
  show(left);
  oral.tick = setInterval(() => { if (--left > 0) show(left); }, 1000);
  oral.timer = setTimeout(() => { if (token === oral.run) done(); }, sec * 1000);
}

function oralFlip() {
  const s = state.session;
  if (s.flipped) return;
  s.flipped = true;
  oralGo('flip-in');
}
// Carte suivante ; en révision, une carte passée sans note reste à réviser
function oralNext() {
  const s = state.session;
  if (s.mode === 'browse') s.index++;
  else { s.queue.shift(); s.done++; s.skipped++; }
  s.flipped = false;
  oralGo('slide-next');
}
function oralPrev() {
  const s = state.session;
  if (s.mode !== 'browse' || s.index === 0) return oralGo();
  s.index--;
  s.flipped = false;
  oralGo('slide-prev');
}
async function oralRate(r) {
  const s = state.session, deck = state.deck;
  if (s.mode !== 'due' || !s.flipped) return;
  const id = s.queue.shift();
  const card = deck.cards.find(c => c.id === id);
  if (r === 0) { s.queue.splice(Math.min(s.queue.length, 3), 0, id); s.again++; }
  else s.done++;
  s.rated++;
  s.flipped = false;
  oralGo('slide-next', [RATING_WORDS[r] + '.']); // confirme la note entendue
  if (card) {
    Object.assign(card, nextState(card, r));
    await putDeck(deck, 'progress');
  }
}
function oralPause(silent = false) {
  const s = state.session;
  oralStop();
  s.paused = true;
  renderPauseBtn();
  setStatus('paused', 'En pause', useMic() ? 'Dis « reprends » ou touche l’écran' : 'Touche l’écran pour reprendre');
  if (!useMic()) return;
  const token = oral.run;
  (silent ? Promise.resolve(true) : speak(['Pause.'], token))
    .then(ok => { if (ok) listen(token, { allowed: ['resume', 'stop'] }); });
}
function oralCommand(cmd) {
  const r = RATINGS.indexOf(cmd);
  if (r >= 0) return oralRate(r);
  if (cmd === 'stop') return oralEnd(true);
  if (cmd === 'pause') return oralPause();
  if (cmd === 'flip') return oralFlip();
  if (cmd === 'next') return oralNext();
  if (cmd === 'prev') return oralPrev();
  oralGo(); // « répète », « reprends »
}

function oralEnd(stopped = false) {
  oralStop();
  releaseWake();
  const s = state.session;
  s.finished = true;
  document.body.classList.remove('oral-mode');
  let title, text;
  if (s.mode === 'browse') {
    title = stopped ? 'Séance arrêtée' : 'Fin du paquet';
    text = stopped ? `Arrêt à la carte ${Math.min(s.index + 1, s.order.length)} sur ${s.order.length}.` : `Tu as écouté les ${plural(s.order.length, 'carte')}.`;
  } else {
    title = stopped ? 'Séance arrêtée' : 'Séance terminée';
    text = `${plural(s.rated, 'carte')} notée${s.rated > 1 ? 's' : ''}${s.skipped ? `, ${s.skipped} passée${s.skipped > 1 ? 's' : ''} sans note` : ''}.`;
  }
  app.innerHTML = `<div class="empty">
    <h2>${title}</h2>
    <p>${esc(text)}</p>
    <div class="row">
      <a class="btn primary" href="#/deck/${s.deckId}">Retour au paquet</a>
      <button class="btn" data-act="oral" data-cmd="new">Nouvelle séance</button>
    </div></div>`;
  speak([title + '.', text], oral.run);
}

// Boutons et toucher de l'écran
function oralAction(cmd) {
  const s = state.session;
  if (!s?.oral) return;
  if (cmd === 'test') return testVoice();
  if (cmd === 'begin') return oralBegin();
  if (cmd === 'new') return startStudy(s.deckId, 'oral');
  if (cmd === 'quit') return go(`#/deck/${s.deckId}`);
  if (s.setup || s.finished) return;
  if (cmd === 'mic') return retryMic();
  if (cmd === 'pause') return s.paused ? oralGo() : oralPause();
  if (cmd === 'repeat') return oralGo();
  if (cmd === 'next') return oralNext();
  if (cmd === 'prev') return oralPrev();
  if (cmd === 'tap') {
    if (s.paused) return oralGo();
    if (!s.flipped) return oralFlip();
    if (s.mode === 'browse') return oralNext();
    return;
  }
  const r = RATINGS.indexOf(cmd);
  if (r >= 0) oralRate(r);
}
// Clavier (PC) : Espace = toucher, ← →, P = pause, R = relire, 1-4 = note
function oralKey(e) {
  const s = state.session;
  if (s.setup || s.finished || /^(BUTTON|A|SELECT)$/.test(e.target.tagName)) return;
  const k = e.key.length === 1 ? e.key.toLowerCase() : e.key;
  const cmd = { ' ': 'tap', Enter: 'tap', ArrowRight: 'next', ArrowLeft: 'prev', p: 'pause', r: 'repeat', 1: 'again', 2: 'hard', 3: 'good', 4: 'easy' }[k];
  if (!cmd) return;
  e.preventDefault();
  oralAction(cmd);
}

/* ---------- Lecture à voix haute ---------- */
// Le contenu de la carte tel quel, sans les symboles de mise en forme ; une ligne = une phrase lue
function speechLines(text) {
  const img = /!\[[^\]]*\]\([^)]*\)/g;
  const hasImg = img.test(text);
  const lines = text.replace(img, '').split(/\r?\n/)
    .map(l => l.replace(/^\s*(#+|[-*•])\s+/, '')
      .replace(/\*\*|`/g, '')
      .replace(/(^|[^*\w])\*(?!\s)(.+?)\*(?!\w)/g, '$1$2')
      .replace(/\s*[→⇒⇨]\s*/g, ' : ')
      .replace(/\s+[/·]\s+/g, ', ')
      .trim())
    .filter(l => /[\p{L}\p{N}]/u.test(l))
    // Phrase très longue : coupée aux fins de phrase (point suivi d'une majuscule), pas aux abréviations
    .flatMap(l => l.length > 220 ? l.replace(/([.;!?])\s+(?=[A-ZÀ-ÖØ-Ý«(])/g, '$1\n').split('\n') : [l]);
  if (hasImg) lines.push('Voir le schéma.');
  return lines;
}

// Lit les lignes une par une ; renvoie false si la lecture a été interrompue
function speak(lines, token) {
  return new Promise(resolve => {
    if (!canSpeak || !lines.length) return resolve(token === oral.run);
    let i = 0;
    const next = () => {
      if (token !== oral.run) return resolve(false);
      if (i >= lines.length) return resolve(true);
      const u = new SpeechSynthesisUtterance(lines[i++]);
      u.lang = oral.voice?.lang || 'fr-FR';
      if (oral.voice) u.voice = oral.voice;
      u.rate = settings.oralRate || 1;
      oral.utter = u; // garder une référence : sans elle, certains navigateurs « oublient » la fin de lecture
      let done = false, guard = 0;
      const end = () => { if (done) return; done = true; clearTimeout(guard); setTimeout(next, 180); };
      u.onend = end;
      u.onerror = end;
      guard = setTimeout(end, 5000 + u.text.length * 120 / u.rate); // filet de sécurité si la fin n'est jamais signalée
      speechSynthesis.speak(u);
    };
    // Juste après une interruption, Chrome ignore parfois la phrase suivante : petit délai
    if (Date.now() - oral.cancelAt < 100) setTimeout(next, 100); else next();
  });
}

function beep(freq = 880, dur = 0.15) {
  const ctx = oral.audio;
  if (!ctx) return;
  try {
    if (ctx.state !== 'running') ctx.resume();
    const t = ctx.currentTime, o = ctx.createOscillator(), g = ctx.createGain();
    o.frequency.value = freq;
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(0.3, t + 0.02);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g);
    g.connect(ctx.destination);
    o.start(t);
    o.stop(t + dur + 0.05);
  } catch { /* son indisponible */ }
}

// iPhone : après l'écoute, revenir en mode « lecture » (sinon le son sort faiblement, ou pas du tout en mode silencieux)
function setAudioSession(type) {
  try { if (navigator.audioSession) navigator.audioSession.type = type; } catch { /* non pris en charge */ }
}

// Empêcher l'écran de se mettre en veille pendant la séance
async function keepAwake() {
  if (oral.wake || !('wakeLock' in navigator)) return;
  try {
    oral.wake = await navigator.wakeLock.request('screen');
    oral.wake.addEventListener('release', () => { oral.wake = null; });
  } catch { /* refusé (économie d'énergie) */ }
}
function releaseWake() {
  oral.wake?.release().catch(() => {});
  oral.wake = null;
}

/* ---------- Écoute des commandes ---------- */
function parseCommand(text, allowed) {
  const words = normWords(text);
  return allowed.find(cmd => ORAL_WORDS[cmd].some(w => words.includes(w))) || null;
}
function notUnderstood(text) {
  oral.heard = text.trim().slice(0, 60);
  oral.heardAt = Date.now();
  if (normWords(text).length <= 4) beep(330, 0.18); // probablement une commande mal comprise
  setStatus(...oral.status);
}

// Écoute après un bip jusqu'à une commande autorisée ; timeout en secondes (0 = sans limite).
// La reconnaissance s'arrête d'elle-même après un silence : on la relance tant que le délai court.
function listen(token, { allowed, timeout = 0, onTimeout, onTick, now = false }) {
  let finished = false, rec = null;
  const deadline = timeout ? Date.now() + timeout * 1000 : 0;
  const finish = fn => {
    if (finished || token !== oral.run) return;
    finished = true;
    clearTimeout(oral.timer);
    clearTimeout(oral.retry);
    clearInterval(oral.tick);
    // Attendre que le micro soit vraiment coupé avant de reparler
    let called = false;
    const after = () => {
      if (called) return;
      called = true;
      if (token !== oral.run) return;
      setAudioSession('playback');
      fn();
    };
    const r = rec;
    if (!r) return after();
    oral.rec = null;
    r.onresult = r.onerror = null;
    r.onend = after;
    setTimeout(after, 700);
    try { r.abort(); } catch { after(); }
  };
  const start = () => {
    if (finished || token !== oral.run) return;
    const r = new SpeechRec();
    rec = oral.rec = r;
    Object.assign(r, { lang: 'fr-FR', continuous: true, interimResults: true, maxAlternatives: 3 });
    r.onresult = e => {
      if (oral.netErr) { oral.netErr = false; oral.note = ''; renderNote(); }
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const res = e.results[i];
        for (let k = 0; k < res.length; k++) {
          const cmd = parseCommand(res[k].transcript, allowed);
          if (cmd) return finish(() => oralCommand(cmd));
        }
        if (res.isFinal) notUnderstood(res[0].transcript);
      }
    };
    r.onerror = e => {
      if (['not-allowed', 'service-not-allowed', 'audio-capture'].includes(e.error)) finish(() => micFailed(token, e.error));
      else if (e.error === 'network' && !oral.netErr) {
        oral.netErr = true;
        oral.note = 'Pas de réseau : l’appli ne t’entend plus, les cartes avancent toutes seules.';
        renderNote();
        if (!deadline && onTimeout) finish(() => (state.session.flipped ? afterAnswer : afterQuestion)(token));
      }
    };
    r.onend = () => {
      if (rec === r) rec = null;
      if (oral.rec === r) oral.rec = null;
      if (finished || token !== oral.run) return;
      if (!deadline || Date.now() < deadline - 600) oral.retry = setTimeout(start, oral.netErr ? 1500 : 200);
    };
    setAudioSession('auto');
    try { r.start(); } catch { rec = oral.rec = null; oral.retry = setTimeout(start, 800); }
  };
  if (timeout) {
    let left = timeout;
    onTick?.(left);
    oral.tick = setInterval(() => { if (--left > 0) onTick?.(left); }, 1000);
    oral.timer = setTimeout(() => finish(onTimeout), timeout * 1000);
  }
  beep();
  if (now) start(); // depuis un toucher : la demande d'accès au micro peut s'afficher
  else oral.retry = setTimeout(start, 250);
}

function micFailed(token, error) {
  oral.micOff = error;
  oral.note = error === 'audio-capture'
    ? 'Micro introuvable : l’appli continue en mode podcast.'
    : 'Micro ou reconnaissance vocale refusés : l’appli continue en mode podcast. Sur iPhone, vérifie Réglages › Safari › Micro, et que la dictée est activée (Réglages › Général › Clavier).';
  renderNote();
  const s = state.session;
  if (s.paused) return;
  (s.flipped ? afterAnswer : afterQuestion)(token);
}
function retryMic() {
  const s = state.session;
  Object.assign(oral, { micOff: '', note: '' });
  oralStop();
  renderNote();
  if (s.paused) return oralPause(true);
  (s.flipped ? afterAnswer : afterQuestion)(oral.run, true);
}

// Appli mise en arrière-plan (autre appli, écran verrouillé) : pause ; au retour, on attend « reprends »
document.addEventListener('visibilitychange', () => {
  const s = typeof state === 'undefined' ? null : state.session;
  if (!s?.oral || s.setup || s.finished) return;
  if (document.hidden) { oralStop(); s.paused = true; }
  else { keepAwake(); oralPause(true); }
});
