// Kachuful's screens: the table (bidding, then tricks), the round result, the rules, and the
// tricks played so far. app.js passes in the helpers it shares with every game.

import { SUIT_SYMBOL, RED_SUITS, cardLabel } from './shared/cards.js';
import kachuful, { TRUMP_NAME, power } from './shared/kachuful.js';

const SUIT_ORDER = { S: 0, H: 1, C: 2, D: 3 }; // black and red suits alternate in your hand
const HOLD_MS = 1800; // how long a finished trick stays on the table after the last card

const sortHand = (cards) => [...cards].sort((a, b) => SUIT_ORDER[a.s] - SUIT_ORDER[b.s] || power(a) - power(b));
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
const sum = (obj) => Object.values(obj).reduce((a, b) => a + b, 0);

export function kachufulUI(kit) {
  const { esc, ui, send, render, cardHTML, avatarHTML, playerName, joinNames, seatingOrder, voiceBadge, soundButtonHTML, sitOutLink, notDealtStatus, notDealtLine } =
    kit;

  // When a trick is finished, its cards stay where they were played for a moment, so everyone can
  // see who won it, even if the winner leads again at once.
  const seen = { round: null, tricks: 0 };
  let holdUntil = 0;
  let holdTimer = null;

  function onState(state) {
    const t = state.phase === 'playing' && state.game === 'kachuful' ? state.table : null;
    const round = t ? `${state.code}:${state.deal}` : null; // a round dealt again is a new round here
    if (t && round === seen.round && t.tricks.length > seen.tricks) {
      holdUntil = Date.now() + HOLD_MS;
      clearTimeout(holdTimer);
      holdTimer = setTimeout(() => ui.room && render(), HOLD_MS + 30);
    }
    seen.round = round;
    seen.tricks = t ? t.tricks.length : 0;
  }

  // The finished trick to show instead of the one being played, if any.
  function shownTrick(t) {
    const last = t.tricks.at(-1);
    if (!last) return null;
    return !t.trick.length || Date.now() < holdUntil ? last : null;
  }

  const trumpBadge = (suit, cls = '') =>
    `<span class="trump ${RED_SUITS.has(suit) ? 'red' : ''} ${cls}" title="Trump: ${TRUMP_NAME[suit]}">
       <span class="trump-suit">${SUIT_SYMBOL[suit]}</span>
       <span class="trump-text"><small>Trump</small><b>${TRUMP_NAME[suit]}</b></span>
     </span>`;

  const roundLabel = (r, no) => `Round ${no}${r.rounds ? ` of ${r.rounds}` : ''}`;

  // ----- the table -----

  function table(r) {
    const t = r.table;
    const me = r.you;
    const hand = t.hand ? sortHand(t.hand) : null;
    const myTurn = !!hand && t.turn === me;
    const byId = Object.fromEntries(r.players.map((p) => [p.id, p]));
    const held = shownTrick(t);
    const onTable = Object.fromEntries((held ? held.cards : t.trick).map((p) => [p.by, p.card]));
    const bidTotal = sum(t.bids);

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
        const bid = t.bids[id];
        const won = t.won[id] ?? 0;
        const count = t.counts[id];
        let chip = '';
        if (t.step === 'bid') {
          if (bid != null) chip = `<span class="k-chip">bid ${bid}</span>`;
          else if (t.turn === id) chip = `<span class="k-chip live">bidding…</span>`;
        } else {
          const state = won > bid ? 'is-over' : won === bid ? 'is-on' : '';
          chip = `<span class="k-chip ${state}" title="Won ${plural(won, 'trick')}, bid ${bid}">${won}<small>/${bid}</small></span>`;
        }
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
              <span class="seat-count" title="${plural(count, 'card')} in hand">${count}</span>
              ${id === t.dealer ? '<span class="seat-dealer" title="Dealer: bids last">D</span>' : ''}
              ${voiceBadge(r, id)}
            </span>
            <span class="seat-tag"><b>${id === me ? 'You' : esc(p.name)}</b><span>${p.score}</span></span>
            ${chip}
          </div>
          ${cards}
        </div>`;
      })
      .join('');

    // Middle of the table: the trump suit, the round, and what just happened.
    let note;
    if (held) {
      const card = held.cards.find((p) => p.by === held.winner)?.card;
      note = `${esc(playerName(r, held.winner))} won the trick${card ? ` with ${cardLabel(card)}` : ''}.`;
    } else if (t.step === 'bid') {
      note = t.turn === me ? 'Your bid.' : `${esc(playerName(r, t.turn))} is bidding.`;
    } else if (!t.trick.length) {
      note = t.turn === me ? 'Your lead.' : `${esc(playerName(r, t.turn))} leads.`;
    } else {
      note = `${SUIT_SYMBOL[t.lead]} was led.`;
    }
    const bidsLine =
      t.step === 'play'
        ? `Bids ${bidTotal} for ${plural(t.cards, 'trick')}`
        : Object.keys(t.bids).length
          ? `Bids so far ${bidTotal}`
          : '';

    const seeTricks = t.tricks.length || t.trick.length;

    return `
    <section class="table kachuful">
      <div class="arena">
        <div class="felt-oval" aria-hidden="true"></div>
        ${seeTricks ? `<button class="pill plain arena-corner" data-action="sheet" data-sheet="history">Tricks</button>` : ''}
        <div class="table-center k-center">
          ${trumpBadge(t.trump)}
          <p class="k-line"><span>${roundLabel(r, t.no)}</span><span class="k-sep"> · </span><span>${plural(t.cards, 'card')} each</span></p>
          ${bidsLine ? `<p class="k-line">${bidsLine}</p>` : ''}
          <p class="center-note">${note}</p>
        </div>
        ${seats}
      </div>
      ${notDealtLine(r, t)}
      ${meArea(r, t, hand, myTurn)}
    </section>`;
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
    if (t.step === 'bid') {
      if (!myTurn) {
        status = `<span class="pulse"></span>${esc(playerName(r, t.turn))} is bidding`;
      } else {
        const rule = t.forbidden != null ? ` You bid last, so you can't say ${t.forbidden}: the bids can't add up to ${t.cards}.` : '';
        status = `<strong>Your bid.</strong> How many tricks will you win?${rule}`;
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
        if (!playing) return cardHTML(c, { cls: 'still' });
        const ok = canPlay.has(c.id);
        const sel = picked?.id === c.id;
        return cardHTML(c, {
          tag: 'button',
          cls: `${sel ? 'sel' : ''} ${ok ? '' : 'dim'}`,
          attrs: `data-action="k-pick" data-id="${c.id}" aria-pressed="${sel}" ${ok && !ui.pending ? '' : 'disabled'}`,
        });
      })
      .join('');

    const bidPick =
      t.step === 'bid' && myTurn
        ? `<div class="bid-pick" role="group" aria-label="Your bid">
             ${Array.from({ length: t.cards + 1 }, (_, n) => {
               const no = n === t.forbidden;
               return `<button class="bid-btn ${no ? 'no' : ''}" data-action="k-bid" data-n="${n}" ${no || ui.pending ? 'disabled' : ''}
                         ${no ? `title="The bids can't add up to ${t.cards}"` : ''}>${n}</button>`;
             }).join('')}
           </div>`
        : '';

    const myBid = t.bids[me];
    const foot =
      myBid == null
        ? `Total ${myScore}`
        : `Bid <strong class="ink">${myBid}</strong> · Won <strong class="ink">${t.won[me] ?? 0}</strong> · Total ${myScore}`;
    const playBtn = picked
      ? `<button class="btn primary" data-action="k-play" ${ui.pending ? 'disabled' : ''}>Play ${cardLabel(picked)}</button>`
      : '';

    return `
    <div class="me ${myTurn ? 'my-turn' : ''}">
      ${soundButtonHTML()}
      <p class="status">${status}</p>
      <div class="hand" style="--n:${hand.length}">${cards}</div>
      ${bidPick}
      <div class="me-foot">
        <span class="muted small">${foot}${sitOutLink(r)}</span>
        <div class="actions">${playBtn}</div>
      </div>
    </div>`;
  }

  // ----- tricks so far (the sheet) -----

  function trickRow(r, cards, label, note, winner) {
    const plays = cards
      .map((p) => {
        const name = p.by === r.you ? 'You' : playerName(r, p.by);
        return `<span class="trick-play ${p.by === winner ? 'win' : ''}">${cardHTML(p.card, { cls: 'mini' })}<small>${esc(name)}</small></span>`;
      })
      .join('');
    return `
      <li class="trick-row">
        <span class="trick-label"><b>${label}</b><span class="muted small">${note}</span></span>
        <span class="trick-cards">${plays}</span>
      </li>`;
  }

  function history(r) {
    const t = r.table;
    const done = t.tricks.map((k, i) => trickRow(r, k.cards, `Trick ${i + 1}`, `${esc(playerName(r, k.winner))} won`, k.winner));
    if (t.trick.length) done.push(trickRow(r, t.trick, `Trick ${t.tricks.length + 1}`, 'being played', null));
    const bids = seatingOrder(t, r.you)
      .map((id) => {
        const bid = t.bids[id];
        return `<li>${avatarHTML(r, r.players.find((p) => p.id === id), 'sm')}<span class="grow">${esc(playerName(r, id))}</span>
          <span class="muted small">${bid == null ? 'no bid yet' : `bid ${bid} · won ${t.won[id] ?? 0}`}</span></li>`;
      })
      .join('');
    return `
      <h2>This round so far</h2>
      <p class="muted small">${roundLabel(r, t.no)} · ${plural(t.cards, 'card')} each · Trump ${SUIT_SYMBOL[t.trump]} ${TRUMP_NAME[t.trump]}</p>
      <ul class="k-bid-list">${bids}</ul>
      ${done.length ? `<ol class="trick-list">${done.join('')}</ol>` : '<p class="muted small">No cards played yet.</p>'}`;
  }

  // ----- the end of a round -----

  function result(r) {
    const res = r.result;
    const byId = Object.fromEntries(r.players.map((p) => [p.id, p]));
    const made = [...res.made].sort((a, b) => (b === r.you) - (a === r.you)); // you first
    const names = made.map((id) => (id === r.you ? 'You' : playerName(r, id)));
    const yours = made.includes(r.you) ? 'your' : 'their';
    const title = !made.length
      ? 'Nobody made their bid'
      : made.length === res.order.length && res.order.length > 1
        ? 'Everyone made their bid'
        : `${joinNames(names)} made ${yours} bid${made.length > 1 ? 's' : ''}`;
    const head = `
      <p class="eyebrow">${roundLabel(r, res.no)} · ${plural(res.cards, 'card')} each</p>
      <h2>${esc(title)}</h2>
      ${trumpBadge(res.trump, 'compact')}`;

    const ids = [...res.order].sort((a, b) => res.points[b] - res.points[a] || (byId[b]?.score ?? 0) - (byId[a]?.score ?? 0));
    const rows = ids
      .map((id) => {
        const ok = res.made.includes(id);
        return `
        <li class="result-row k ${id === r.you ? 'is-you' : ''}">
          <div class="result-who">${avatarHTML(r, byId[id])}<span>${esc(playerName(r, id))}</span><span class="tag ${ok ? '' : 'bad'}">${ok ? 'made it' : 'missed'}</span></div>
          <div class="result-num"><span class="muted small">bid</span>${res.bids[id]}</div>
          <div class="result-num"><span class="muted small">won</span>${res.won[id]}</div>
          <div class="result-num"><span class="muted small">points</span>+${res.points[id]}</div>
          <div class="result-num"><span class="muted small">total</span><strong>${byId[id] ? byId[id].score : '—'}</strong></div>
        </li>`;
      })
      .join('');
    const last = res.lastTrick;
    const lastTrick = last
      ? `<ol class="trick-list last">${trickRow(r, last.cards, 'Last trick', `${esc(playerName(r, last.winner))} won`, last.winner)}</ol>`
      : '';
    return { head, body: `<ul class="result-list">${rows}</ul>${lastTrick}` };
  }

  // ----- rules -----

  function rules(r) {
    const s = r.settings;
    return `
      <h2>How to play Kachuful</h2>
      <p class="muted">Say how many tricks you will win, then win exactly that many.</p>
      <h3>Rounds</h3>
      <p>${esc(kachuful.summary(s, r.players.length))} The trump suit changes every round, in the order of the name:
        Kaali ♠, Chukat ♦, Fuli ♣, Laal ♥. One 52-card deck, Ace high.</p>
      <h3>Bidding</h3>
      <p>Look at your cards and say how many tricks you will win, starting with the player after the dealer.
        The dealer bids last and can't choose the number that makes all the bids add up to the cards in each hand,
        so someone always misses.</p>
      <h3>Playing</h3>
      <ul>
        <li>The player after the dealer leads any card. Everyone plays one card, in turn.</li>
        <li>Follow the suit that was led if you can. If you can't, play any card, including a trump.</li>
        <li>The highest trump wins the trick. With no trump in it, the highest card of the suit led wins.</li>
        <li>The winner of a trick leads the next one.</li>
      </ul>
      <h3>Scoring</h3>
      <ul>
        <li>Win exactly the number you bid: ${s.bonus} points plus your bid. Bid 0 and win none: ${s.bonus}.</li>
        <li>Win more or fewer: 0.</li>
      </ul>
      <p>The dealer moves one seat along each round. After the last round, the highest total wins.</p>`;
  }

  // ----- taps -----

  function playCard(id) {
    if (ui.pending) return;
    if (send({ t: 'act', action: { type: 'play', card: id } })) {
      ui.pending = true;
      ui.selected = [];
      render();
    }
  }

  const actions = {
    // Tap a card to pick it, then tap it again (or the Play button) to play it.
    'k-pick'(el) {
      const id = el.dataset.id;
      if (ui.selected[0] === id) return playCard(id);
      ui.selected = [id];
      render();
    },
    'k-play'() {
      if (ui.selected[0]) playCard(ui.selected[0]);
    },
    'k-bid'(el) {
      if (ui.pending) return;
      if (send({ t: 'act', action: { type: 'bid', n: Number(el.dataset.n) } })) {
        ui.pending = true;
        render();
      }
    },
  };

  const fan = () =>
    [{ r: 10, s: 'D' }, { r: 13, s: 'H' }, { r: 1, s: 'S' }].map((c) => cardHTML(c, { cls: 'mini' })).join('');

  return { table, history, result, rules, actions, onState, fan };
}
