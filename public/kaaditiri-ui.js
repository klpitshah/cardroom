// Kaadi Tiri's screens: the table (bidding, then trump and partners, then tricks), the round
// result, the rules, and the tricks played so far. app.js passes in the helpers it shares with every
// game.

import { SUITS, SUIT_SYMBOL, RED_SUITS, cardLabel } from './shared/cards.js';
import { power } from './shared/kachuful.js';
import kaaditiri, { TOTAL_POINTS } from './shared/kaaditiri.js';

const SUIT_ORDER = { S: 0, H: 1, C: 2, D: 3 }; // black and red suits alternate in your hand
const SUIT_NAME = { S: 'Spades', H: 'Hearts', D: 'Diamonds', C: 'Clubs' };
const RANKS = [1, 13, 12, 11, 10, 9, 8, 7, 6, 5, 4, 3, 2]; // high first, for calling partners
const HOLD_MS = 1800; // how long a finished trick stays on the table after the last card

const sortHand = (cards) => [...cards].sort((a, b) => SUIT_ORDER[a.s] - SUIT_ORDER[b.s] || power(a) - power(b));
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
const signed = (n) => (n > 0 ? `+${n}` : n < 0 ? `−${-n}` : '0');
const cardOf = (id) => {
  const m = /^([SHDC])(\d+)\./.exec(id);
  return { id, r: Number(m[2]), s: m[1] };
};
const label = (id) => cardLabel(cardOf(id));

// Who played a card this round, or null if it hasn't been played yet.
function playedBy(t, id) {
  for (const k of [...t.tricks.map((x) => x.cards), t.trick]) {
    const p = k.find((x) => x.card.id === id);
    if (p) return p.by;
  }
  return null;
}

export function kaadiTiriUI(kit) {
  const { esc, ui, send, render, cardHTML, avatarHTML, playerName, joinNames, seatingOrder, voiceBadge, soundButtonHTML, sitOutLink, notDealtStatus, notDealtLine } =
    kit;

  // When a trick is finished, its cards stay where they were played for a moment, so everyone can
  // see who won it, even if the winner leads again at once.
  const seen = { round: null, tricks: 0 };
  let holdUntil = 0;
  let holdTimer = null;
  // What you're choosing before you send it: your bid, and trump and partner cards.
  const draft = { round: null, bid: null, trump: null, suit: 'H', cards: [] };

  function onState(state) {
    const t = state.phase === 'playing' && state.game === kaaditiri.id ? state.table : null;
    const round = t ? `${state.code}:${state.deal}` : null; // a round dealt again is a new round here
    if (t && round === seen.round && t.tricks.length > seen.tricks) {
      holdUntil = Date.now() + HOLD_MS;
      clearTimeout(holdTimer);
      holdTimer = setTimeout(() => ui.room && render(), HOLD_MS + 30);
    }
    seen.round = round;
    seen.tricks = t ? t.tricks.length : 0;
    if (round !== draft.round) Object.assign(draft, { round, bid: null, trump: null, suit: 'H', cards: [] });
  }

  // The finished trick to show instead of the one being played, if any.
  function shownTrick(t) {
    const last = t.tricks.at(-1);
    if (!last) return null;
    return !t.trick.length || Date.now() < holdUntil ? last : null;
  }

  const name = (r, id) => (id === r.you ? 'You' : playerName(r, id));
  const suitSpan = (s) => `<span class="kt-s ${RED_SUITS.has(s) ? 'red' : ''}">${SUIT_SYMBOL[s]}</span>`;
  const cardSpan = (id) => {
    const c = cardOf(id);
    return `<span class="kt-c ${RED_SUITS.has(c.s) ? 'red' : ''}">${cardLabel(c)}</span>`;
  };

  // The bidder, and the partners who have shown themselves by playing a called card.
  const knownTeam = (t) => new Set(t.bidder ? [t.bidder, ...t.revealed] : []);
  const teamSoFar = (t) => [...knownTeam(t)].reduce((a, p) => a + (t.taken[p] ?? 0), 0);

  const trumpBadge = (suit, cls = '') =>
    `<span class="trump ${RED_SUITS.has(suit) ? 'red' : ''} ${cls}" title="Trump: ${SUIT_NAME[suit]}">
       <span class="trump-suit">${SUIT_SYMBOL[suit]}</span>
       <span class="trump-text"><small>Trump</small><b>${SUIT_NAME[suit]}</b></span>
     </span>`;

  // ----- the table -----

  function table(r) {
    const t = r.table;
    const me = r.you;
    const hand = t.hand ? sortHand(t.hand) : null;
    const myTurn = !!hand && t.turn === me;
    const byId = Object.fromEntries(r.players.map((p) => [p.id, p]));
    const held = shownTrick(t);
    const onTable = Object.fromEntries((held ? held.cards : t.trick).map((p) => [p.by, p.card]));
    const team = knownTeam(t);

    const order = seatingOrder(t, me);
    const n = order.length;
    const seats = order
      .map((id, i) => {
        const p = byId[id];
        if (!p) return '';
        const angle = Math.PI / 2 + (i * 2 * Math.PI) / n;
        const cx = Math.cos(angle);
        const cy = Math.sin(angle);
        const side = cx < -0.2 ? 'side-left' : cx > 0.2 ? 'side-right' : 'side-mid';
        let chip = '';
        if (t.step === 'bid') {
          if (t.passed.includes(id)) chip = `<span class="k-chip is-out">pass</span>`;
          else if (t.turn === id) chip = `<span class="k-chip live">bidding…</span>`;
          else if (t.bids[id] != null) chip = `<span class="k-chip ${t.high?.by === id ? 'is-on' : ''}">${t.bids[id]}</span>`;
        } else if (t.step === 'call') {
          if (id === t.bidder) chip = `<span class="k-chip live">bid ${t.bid}</span>`;
        } else {
          const pts = t.taken[id] ?? 0;
          chip = `<span class="k-chip ${team.has(id) ? 'is-team' : ''}" title="${plural(pts, 'point')} won in tricks">${pts}</span>`;
        }
        let badge = '';
        if (id === t.bidder) badge = `<span class="seat-dealer" title="Won the bid">B</span>`;
        else if (t.revealed.includes(id)) badge = `<span class="seat-dealer" title="Partner: played a called card">P</span>`;
        else if (t.step === 'bid' && id === t.dealer) badge = `<span class="seat-dealer" title="Dealer: bids last">D</span>`;
        const card = onTable[id];
        const wins = held && held.winner === id;
        const cards = card
          ? `<div class="seat-cards"><span class="k-played ${held ? 'done' : ''} ${wins ? 'win' : ''}">${cardHTML(card, { cls: 'trick' })}${wins ? '<span class="k-won">won</span>' : ''}</span></div>`
          : '';
        return `
        <div class="seat-at ${side} ${t.turn === id ? 'turn' : ''} ${p.online ? '' : 'away'}"
             style="--cx:${cx.toFixed(3)};--cy:${cy.toFixed(3)}">
          <div class="seat-core">
            <span class="seat-avatar">
              ${avatarHTML(r, p)}
              <span class="seat-count" title="${plural(t.counts[id], 'card')} in hand">${t.counts[id]}</span>
              ${badge}
              ${voiceBadge(r, id)}
            </span>
            <span class="seat-tag"><b>${id === me ? 'You' : esc(p.name)}</b><span>${p.score}</span></span>
            ${chip}
          </div>
          ${cards}
        </div>`;
      })
      .join('');

    // Middle of the table: the bid or trump, the partner cards, and what just happened.
    let top;
    let lines = [];
    if (t.step === 'bid') {
      top = `<span class="trump kt-badge"><span class="trump-suit">${t.high ? t.high.n : '–'}</span>
               <span class="trump-text"><small>High bid</small><b>${t.high ? esc(name(r, t.high.by)) : 'None yet'}</b></span></span>`;
      lines = [`<span>Round ${t.no}</span><span class="k-sep"> · </span><span>${plural(t.cards, 'card')} each</span>`, `Bids from ${t.minBid} to ${TOTAL_POINTS}`];
    } else {
      top = t.trump
        ? trumpBadge(t.trump)
        : `<span class="trump kt-badge"><span class="trump-suit">${t.bid}</span><span class="trump-text"><small>Won the bid</small><b>${esc(name(r, t.bidder))}</b></span></span>`;
      if (t.trump) {
        lines.push(`<span>${esc(name(r, t.bidder))} bid ${t.bid}</span><span class="k-sep"> · </span><span>team has ${teamSoFar(t)}</span>`);
        const called = t.called.map((id) => {
          const by = playedBy(t, id);
          return `${cardSpan(id)} ${by ? esc(name(r, by)) : '<span class="kt-q" title="Not played yet">?</span>'}`;
        });
        lines.push(`<span class="kt-who">Partner${called.length > 1 ? 's' : ''}: ${called.join(', ')}</span>`);
      } else {
        lines.push(`Choosing trump and ${t.partnersNeeded > 1 ? 'partners' : 'a partner'}`);
      }
    }
    let note;
    if (held) {
      const card = held.cards.find((p) => p.by === held.winner)?.card;
      note = `${esc(playerName(r, held.winner))} won the trick${card ? ` with ${cardLabel(card)}` : ''}${held.points ? `, ${plural(held.points, 'point')}` : ''}.`;
    } else if (t.step === 'bid') {
      note = t.turn === me ? 'Your bid.' : `${esc(playerName(r, t.turn))} is bidding.`;
    } else if (t.step === 'call') {
      note = t.turn === me ? 'Your call.' : `${esc(playerName(r, t.turn))} is choosing.`;
    } else if (!t.trick.length) {
      note = t.turn === me ? 'Your lead.' : `${esc(playerName(r, t.turn))} leads.`;
    } else {
      note = `${SUIT_SYMBOL[t.lead]} was led.`;
    }

    const seeTricks = t.step !== 'bid';

    return `
    <section class="table kachuful kaaditiri">
      <div class="arena">
        <div class="felt-oval" aria-hidden="true"></div>
        ${seeTricks ? `<button class="pill plain arena-corner" data-action="sheet" data-sheet="history">Tricks</button>` : ''}
        <div class="table-center k-center">
          ${top}
          ${lines.map((l) => `<p class="k-line">${l}</p>`).join('')}
          <p class="center-note">${note}</p>
        </div>
        ${seats}
      </div>
      ${notDealtLine(r, t)}
      ${meArea(r, t, hand, myTurn)}
    </section>`;
  }

  function bidValue(t) {
    const low = t.lowest ?? TOTAL_POINTS;
    return Math.min(TOTAL_POINTS, Math.max(low, draft.bid ?? low));
  }

  function bidControls(t) {
    if (t.lowest == null) return '';
    const v = bidValue(t);
    return `
      <div class="kt-bid" role="group" aria-label="Your bid">
        <div class="stepper kt-stepper">
          <button data-action="kt-step" data-delta="-5" ${v <= t.lowest ? 'disabled' : ''} aria-label="Bid less">−</button>
          <output>${v}</output>
          <button data-action="kt-step" data-delta="5" ${v >= TOTAL_POINTS ? 'disabled' : ''} aria-label="Bid more">+</button>
        </div>
        <button class="btn primary" data-action="kt-bid" ${ui.pending ? 'disabled' : ''}>Bid ${v}</button>
        ${t.canPass ? `<button class="btn" data-action="kt-pass" ${ui.pending ? 'disabled' : ''}>Pass</button>` : ''}
      </div>`;
  }

  function callControls(t, hand) {
    const need = t.partnersNeeded;
    const mine = new Set(hand.map((c) => c.id));
    const out = new Set(t.removed);
    const tabs = SUITS.map(
      (s) =>
        `<button class="kt-tab ${draft.suit === s ? 'on' : ''} ${RED_SUITS.has(s) ? 'red' : ''}" data-action="kt-suit" data-s="${s}"
                 aria-pressed="${draft.suit === s}" title="${SUIT_NAME[s]}">${SUIT_SYMBOL[s]}</button>`,
    ).join('');
    const ranks = RANKS.map((rank) => {
      const id = `${draft.suit}${rank}.0`;
      const on = draft.cards.includes(id);
      const why = mine.has(id) ? 'You hold this card' : out.has(id) ? 'Taken out of the deck' : '';
      return `<button class="bid-btn kt-rank ${on ? 'on' : ''} ${RED_SUITS.has(draft.suit) ? 'red' : ''}" data-action="kt-card" data-id="${id}"
                      aria-pressed="${on}" ${why ? `disabled title="${why}"` : ''}>${cardLabel(cardOf(id))}</button>`;
    }).join('');
    const chosen = draft.cards.length
      ? draft.cards.map((id) => `<button class="kt-pick" data-action="kt-card" data-id="${id}" title="Remove">${cardSpan(id)} <span aria-hidden="true">×</span></button>`).join('')
      : `<span class="muted small">none yet</span>`;
    const trumps = SUITS.map(
      (s) =>
        `<button class="bid-btn kt-trump ${draft.trump === s ? 'on' : ''} ${RED_SUITS.has(s) ? 'red' : ''}" data-action="kt-trump" data-s="${s}"
                 aria-pressed="${draft.trump === s}" title="${SUIT_NAME[s]}">${SUIT_SYMBOL[s]}</button>`,
    ).join('');
    const ready = draft.trump && draft.cards.length === need;
    return `
      <div class="kt-call">
        <div class="kt-step-row"><span class="kt-label">Trump</span><div class="kt-opts">${trumps}</div></div>
        <div class="kt-step-row"><span class="kt-label">Partner${need > 1 ? `s <small>${draft.cards.length}/${need}</small>` : ''}</span><div class="kt-opts">${chosen}</div></div>
        <div class="kt-tabs" role="group" aria-label="Suit of the partner card">${tabs}</div>
        <div class="kt-ranks" role="group" aria-label="Partner card">${ranks}</div>
        <button class="btn primary wide" data-action="kt-call" ${ready && !ui.pending ? '' : 'disabled'}>
          ${ready ? `Play with trump ${SUIT_SYMBOL[draft.trump]}, partner ${draft.cards.map(label).join(' ')}` : `Pick trump and ${plural(need, 'partner card')}`}
        </button>
      </div>`;
  }

  // What you are in this round, for the line under your hand.
  function roleText(r, t, hand) {
    const me = r.you;
    if (!t.bidder) return '';
    const b = esc(playerName(r, t.bidder));
    if (t.bidder === me) return `You bid ${t.bid}`;
    if (t.partner) {
      const held = hand.filter((c) => t.called.includes(c.id)).map((c) => cardLabel(c));
      return t.revealed.includes(me)
        ? `You're ${b}'s partner`
        : `You hold ${held.join(' ')}: you're ${b}'s secret partner`;
    }
    if (t.step === 'call') return `${b} won the bid at ${t.bid}`;
    return `Keep ${b}'s team under ${t.bid}`;
  }

  function meArea(r, t, hand, myTurn) {
    const me = r.you;
    const myScore = r.players.find((p) => p.id === me)?.score ?? 0;
    if (!hand) {
      return `<div class="me">${soundButtonHTML()}<p class="status">${notDealtStatus(r)}</p></div>`;
    }
    const playing = t.step === 'play' && myTurn;
    const canPlay = new Set(playing ? t.playable ?? [] : []);
    const picked = playing && canPlay.has(ui.selected[0]) ? hand.find((c) => c.id === ui.selected[0]) : null;

    let status;
    let controls = '';
    if (t.step === 'bid') {
      if (!myTurn) {
        status = `<span class="pulse"></span>${esc(playerName(r, t.turn))} is bidding`;
      } else if (!t.canPass) {
        status = `<strong>Your bid.</strong> Everyone else passed, so you have to bid at least ${t.lowest}.`;
        controls = bidControls(t);
      } else {
        const high = t.high ? `${t.high.n}, by ${esc(playerName(r, t.high.by))}` : 'none yet';
        status = `<strong>Your bid.</strong> How many points will your team win? Highest so far: ${high}.`;
        controls = bidControls(t);
      }
    } else if (t.step === 'call') {
      if (!myTurn) {
        status = `<span class="pulse"></span>${esc(playerName(r, t.turn))} won the bid at ${t.bid} and is choosing trump and ${t.partnersNeeded > 1 ? 'partners' : 'a partner'}`;
      } else {
        const need = t.partnersNeeded;
        status = `<strong>You won the bid at ${t.bid}.</strong> Pick trump, and call ${need > 1 ? `${need} cards` : 'a card'} you don't have: whoever holds ${need > 1 ? 'one' : 'it'} is your partner.`;
        controls = callControls(t, hand);
      }
    } else if (!myTurn) {
      status = `<span class="pulse"></span>${esc(playerName(r, t.turn))}'s turn`;
    } else if (!t.lead) {
      status = `<strong>Your lead.</strong> Play any card.`;
    } else if (hand.some((c) => c.s === t.lead)) {
      status = `<strong>Your turn.</strong> Follow ${SUIT_SYMBOL[t.lead]}.`;
    } else {
      const canTrump = t.lead !== t.trump && hand.some((c) => c.s === t.trump);
      status = `<strong>Your turn.</strong> No ${SUIT_SYMBOL[t.lead]}, so play any card.${canTrump ? ` A trump (${SUIT_SYMBOL[t.trump]}) can win it.` : ''}`;
    }

    const cards = hand
      .map((c) => {
        const called = t.called.includes(c.id) ? 'called' : '';
        if (!playing) return cardHTML(c, { cls: `still ${called}` });
        const ok = canPlay.has(c.id);
        const sel = picked?.id === c.id;
        return cardHTML(c, {
          tag: 'button',
          cls: `${sel ? 'sel' : ''} ${ok ? '' : 'dim'} ${called}`,
          attrs: `data-action="kt-pick" data-id="${c.id}" aria-pressed="${sel}" ${ok && !ui.pending ? '' : 'disabled'}`,
        });
      })
      .join('');

    const role = roleText(r, t, hand);
    const foot = `${role ? `${role} · ` : ''}${t.step === 'play' ? `You took ${t.taken[me] ?? 0} · ` : ''}Total ${myScore}`;
    const playBtn = picked
      ? `<button class="btn primary" data-action="kt-play" ${ui.pending ? 'disabled' : ''}>Play ${cardLabel(picked)}</button>`
      : '';

    return `
    <div class="me ${myTurn ? 'my-turn' : ''}">
      ${soundButtonHTML()}
      <p class="status">${status}</p>
      <div class="hand" style="--n:${hand.length}">${cards}</div>
      ${controls}
      <div class="me-foot">
        <span class="muted small">${foot}${sitOutLink(r)}</span>
        <div class="actions">${playBtn}</div>
      </div>
    </div>`;
  }

  // ----- tricks so far (the sheet) -----

  function trickRow(r, cards, title, note, winner) {
    const plays = cards
      .map((p) => {
        return `<span class="trick-play ${p.by === winner ? 'win' : ''}">${cardHTML(p.card, { cls: 'mini' })}<small>${esc(name(r, p.by))}</small></span>`;
      })
      .join('');
    return `
      <li class="trick-row">
        <span class="trick-label"><b>${title}</b><span class="muted small">${note}</span></span>
        <span class="trick-cards">${plays}</span>
      </li>`;
  }

  const trickNote = (r, k) => `${esc(playerName(r, k.winner))} won${k.points ? ` ${k.points}` : ''}`;

  function history(r) {
    const t = r.table;
    const done = t.tricks.map((k, i) => trickRow(r, k.cards, `Trick ${i + 1}`, trickNote(r, k), k.winner));
    if (t.trick.length) done.push(trickRow(r, t.trick, `Trick ${t.tricks.length + 1}`, 'being played', null));
    const team = knownTeam(t);
    const rows = seatingOrder(t, r.you)
      .map((id) => {
        const bid = t.bids[id];
        const what =
          id === t.bidder
            ? `won the bid at ${t.bid}`
            : t.passed.includes(id)
              ? bid != null
                ? `bid ${bid}, then passed`
                : 'passed'
              : bid != null
                ? `bid ${bid}`
                : 'no bid';
        const role = id === t.bidder ? '' : team.has(id) ? ' · partner' : '';
        return `<li>${avatarHTML(r, r.players.find((p) => p.id === id), 'sm')}<span class="grow">${esc(playerName(r, id))}</span>
          <span class="muted small">${what}${role} · took ${t.taken[id] ?? 0}</span></li>`;
      })
      .join('');
    const called = t.called.length ? ` · Partner${t.called.length > 1 ? 's' : ''} ${t.called.map(label).join(' ')}` : '';
    return `
      <h2>This round so far</h2>
      <p class="muted small">Round ${t.no}${t.trump ? ` · Trump ${SUIT_SYMBOL[t.trump]} ${SUIT_NAME[t.trump]}` : ''}${called}</p>
      <ul class="k-bid-list">${rows}</ul>
      ${done.length ? `<ol class="trick-list">${done.join('')}</ol>` : '<p class="muted small">No cards played yet.</p>'}`;
  }

  // ----- the end of a round -----

  function result(r) {
    const res = r.result;
    const byId = Object.fromEntries(r.players.map((p) => [p.id, p]));
    const yours = res.bidder === r.you;
    const who = yours ? 'Your' : `${esc(playerName(r, res.bidder))}'s`;
    const title = res.made ? `${who} team made ${res.bid}` : `${who} team fell short of ${res.bid}`;
    const partners = res.called.map((id) => `${cardSpan(id)} ${esc(name(r, res.holders[id]))}`).join(', ');
    const head = `
      <p class="eyebrow">Round ${res.no} · took ${res.teamPoints} of ${TOTAL_POINTS} points</p>
      <h2>${title}</h2>
      <p class="muted kt-partners">Partner${res.called.length > 1 ? 's' : ''}: ${partners}</p>
      ${trumpBadge(res.trump, 'compact')}`;

    const rank = (id) => (id === res.bidder ? 0 : res.team.includes(id) ? 1 : 2);
    const ids = [...res.order].sort((a, b) => rank(a) - rank(b) || res.taken[b] - res.taken[a]);
    const rows = ids
      .map((id) => {
        const tag =
          id === res.bidder
            ? `<span class="tag ${res.made ? '' : 'bad'}">bid ${res.bid}</span>`
            : res.team.includes(id)
              ? `<span class="tag ${res.made ? '' : 'bad'}">partner</span>`
              : '';
        return `
        <li class="result-row kt ${id === r.you ? 'is-you' : ''}">
          <div class="result-who">${avatarHTML(r, byId[id])}<span>${esc(playerName(r, id))}</span>${tag}</div>
          <div class="result-num"><span class="muted small">took</span>${res.taken[id]}</div>
          <div class="result-num"><span class="muted small">points</span>${signed(res.points[id])}</div>
          <div class="result-num"><span class="muted small">total</span><strong>${byId[id] ? byId[id].score : '—'}</strong></div>
        </li>`;
      })
      .join('');
    const last = res.lastTrick;
    const lastTrick = last
      ? `<ol class="trick-list last">${trickRow(r, last.cards, 'Last trick', trickNote(r, last), last.winner)}</ol>`
      : '';
    return { head, body: `<ul class="result-list">${rows}</ul>${lastTrick}` };
  }

  // A round stopped because someone left.
  function stopped(r) {
    const res = r.result;
    return {
      head: `<h2>Round ${res.no} stopped</h2>
        <p class="muted">${res.left ? esc(res.left) : 'A player'} left. Every hand counts in Kaadi Tiri, so the round can't be finished. No points were given.</p>`,
      body: '',
    };
  }

  // ----- rules -----

  function rules(r) {
    const s = r.settings;
    return `
      <h2>How to play Kaadi Tiri</h2>
      <p class="muted">Also called Kaali Teeri: the 3 of spades. Bid for points, call secret partners, and win the points in tricks.</p>
      <h3>Points</h3>
      <p>3♠ is worth 30. Every A, K, Q, J and 10 is worth 10, and every 5 is worth 5. That's ${TOTAL_POINTS} points in all; other cards are worth nothing.</p>
      <h3>Dealing</h3>
      <p>${esc(kaaditiri.summary(s, r.players.length))} One 52-card deck, Ace high.</p>
      <h3>Bidding</h3>
      <p>Starting after the dealer, say how many points your team will win, or pass. Bids go from ${s.minBid} to ${TOTAL_POINTS},
        and each one is at least ${s.bidStep} more than the last. Once you pass, you're out of the bidding for that round.
        When everyone else has passed, the highest bid wins. If nobody bids, the dealer has to bid ${s.minBid}.</p>
      <h3>Trump and partners</h3>
      <p>The winner of the bid picks trump and names cards they don't hold, like "A♥". Whoever holds a named card is their partner.
        Nobody knows who that is until they play it. The partner knows, and keeps quiet. If one player holds two named cards,
        the team is just smaller.</p>
      <h3>Playing</h3>
      <ul>
        <li>The winner of the bid leads any card. Everyone plays one card, in turn.</li>
        <li>Follow the suit that was led if you can. If you can't, play any card, including a trump.</li>
        <li>The highest trump wins the trick. With no trump in it, the highest card of the suit led wins.</li>
        <li>The winner takes the points in the trick and leads the next one.</li>
      </ul>
      <h3>Scoring</h3>
      <ul>
        <li>If the bidder and partners take at least the bid between them, each of them scores the bid.</li>
        <li>If not, each of them loses the bid. Everyone else scores 0.</li>
      </ul>
      <p>The dealer moves one seat along each round. Play as many rounds as you like. When the host ends the game, the highest total wins.</p>`;
  }

  // ----- taps -----

  function act(action) {
    if (ui.pending) return;
    if (send({ t: 'act', action })) {
      ui.pending = true;
      render();
    }
  }

  function playCard(id) {
    if (ui.pending) return;
    if (send({ t: 'act', action: { type: 'play', card: id } })) {
      ui.pending = true;
      ui.selected = [];
      render();
    }
  }

  const actions = {
    'kt-step'(el) {
      const t = ui.room?.table;
      if (!t) return;
      draft.bid = Math.min(TOTAL_POINTS, Math.max(t.lowest ?? 0, bidValue(t) + Number(el.dataset.delta)));
      render();
    },
    'kt-bid'() {
      const t = ui.room?.table;
      if (t) act({ type: 'bid', n: bidValue(t) });
    },
    'kt-pass'() {
      act({ type: 'pass' });
    },
    'kt-trump'(el) {
      draft.trump = el.dataset.s;
      render();
    },
    'kt-suit'(el) {
      draft.suit = el.dataset.s;
      render();
    },
    // Tap a card to call it, and again to take it back. With every partner card chosen, a new one
    // replaces the oldest.
    'kt-card'(el) {
      const id = el.dataset.id;
      const need = ui.room?.table?.partnersNeeded ?? 1;
      if (draft.cards.includes(id)) draft.cards = draft.cards.filter((x) => x !== id);
      else draft.cards = [...draft.cards, id].slice(-need);
      render();
    },
    'kt-call'() {
      if (draft.trump && draft.cards.length) act({ type: 'call', trump: draft.trump, cards: draft.cards });
    },
    // Tap a card to pick it, then tap it again (or the Play button) to play it.
    'kt-pick'(el) {
      const id = el.dataset.id;
      if (ui.selected[0] === id) return playCard(id);
      ui.selected = [id];
      render();
    },
    'kt-play'() {
      if (ui.selected[0]) playCard(ui.selected[0]);
    },
  };

  const fan = () =>
    [{ r: 10, s: 'H' }, { r: 1, s: 'C' }, { r: 3, s: 'S' }].map((c) => cardHTML(c, { cls: 'mini' })).join('');

  return { table, history, result, stopped, rules, actions, onState, fan };
}
