# Cardroom

Multiplayer games with friends in the browser: card games, and Pen Fight. A host makes a room, shares the link, and everyone plays live. Everyone signs in with Google and picks a username. Each player has a profile with a picture, their stats and past games, and friends who can see them.

There are four games so far, all on the home page: the card games **Declare**, **Kachuful** and **Kaadi Tiri**, and **Pen Fight**, where everyone flicks their pen across a school desk.

It runs on Cloudflare's free plan, so hosting costs $0.

## Run it on your computer

You need [Node.js](https://nodejs.org) 20 or newer.

```powershell
npm install
npm run dev
```

Everyone has to sign in, so to try it on your computer turn on the **test sign-in**: make a file called `.dev.vars` in this folder containing the line `DEV_LOGIN=1`, and restart `npm run dev`. Open http://localhost:8787, type any short name in the **Test sign-in** box, pick a username, and create a room. The test sign-in only works on `localhost`, and `.dev.vars` is never deployed. (Google sign-in works locally too once it's set up, if you add the localhost addresses in step 3 of [Turning on Google sign-in](#turning-on-google-sign-in).)

**Try several players:** each player needs their own sign-in, and tabs in one browser share it. Use a different browser, or a browser profile, for each test player.

**Play from phones on the same Wi-Fi:** run `npm run dev -- --ip 0.0.0.0`, find your computer's local IP (`ipconfig`), and open `http://<that-ip>:8787` on the phone. Browsers only allow the live camera preview and the microphone on `https` links (or `localhost`). So on this link the photo button opens the phone's own camera app instead, and phones can join voice chat to listen but not talk. Once the site is online it uses `https` and both work everywhere.

**Run the rule tests:** `npm test`

If `npm run dev` fails on Windows with `SQLITE_CANTOPEN`, the project folder's path is too long for Windows. Keep the local data in a short folder instead: `npm run dev -- --persist-to C:/cardroom-data`

## Put it online for free

1. Make a free Cloudflare account at https://dash.cloudflare.com/sign-up (the free Workers plan is enough).
2. In this folder, sign in to Cloudflare. A browser window opens to approve it:
   ```powershell
   npx wrangler login
   ```
3. Deploy:
   ```powershell
   npm run deploy
   ```
   The first time, Cloudflare asks you to pick a free `workers.dev` subdomain. When the deploy finishes it prints your link, like `https://cardroom.<your-subdomain>.workers.dev`.
4. Share that link. To update the site later, run `npm run deploy` again.

### What "free" covers

The site runs on Cloudflare Workers plus one Durable Object (a small server) per room and one for accounts and saved games, all on the free plan. Its allowance resets every day at midnight UTC:

| What | Free each day | What uses it |
| --- | --- | --- |
| Worker requests | 100,000 | Each connection to a room, creating a room, account requests (profiles, friends), loading a profile picture the browser hasn't kept yet. Pages, styles and scripts are free and don't count. |
| Room requests | 100,000 | The same connections, 1 for every 20 messages players send (moves, settings, setting up voice), and the room's idle check (about twice an hour) |
| Room awake time | 13,000 GB-seconds: about 28 hours of one room being awake | A room is awake while messages come in, and falls asleep about 10 seconds after the last one |
| Rows written | 100,000 | 2 per move, join or settings change |
| Rows read | 5 million | About 1 per move |
| Storage | 5 GB in total | A few KB per room, about 15 KB per profile picture, and well under 1 KB per saved game |

**One game:** an hour with 6 players and a move every 10 seconds uses about 30 room requests, 740 rows written and at most 450 GB-seconds of awake time. Awake time is the limit you'd reach first: about 28 hours of play per day across all rooms, for example 14 groups playing for 2 hours each.

**Pages left open cost nothing:** with nothing happening the room sleeps, and the pages' keep-alive pings are answered by Cloudflare without waking it. A room closes, and is deleted, after 30 minutes with nothing happening (no moves, joins or settings changes, and fewer than two people talking in voice chat), even if pages are still open. Anyone still on the page sees that it closed. To change the 30 minutes, set `ROOM_IDLE_MINUTES` in `wrangler.toml` and deploy again.

**If a daily allowance runs out,** rooms stop working until midnight UTC: creating, joining and playing fail with an error. Nothing is ever charged on the free plan, and it never switches you to a paid plan by itself.

**Accounts:** each page load asks who is signed in (1 Worker request and 1 request to the accounts Durable Object), and so does each connection to a room. Saving a finished game writes 1 row, plus 2 for each signed-in player in it (their game and their totals). Profile pictures, friends and stats live in the same SQLite database as the accounts (inside the accounts Durable Object), so there's no separate database to set up or pay for. For the admin page, each person's visit is moved on at most once every 2 minutes (1 row written), and making or closing a room writes 1 row. Opening the admin page asks each open room how it's doing (1 room request each), without keeping it open.

**To see your usage:** in the [Cloudflare dashboard](https://dash.cloudflare.com), open **Workers & Pages > cardroom > Metrics** for requests, and **Storage & databases > Durable Objects > Room** for room requests, awake time (duration) and rows.

Voice chat audio goes straight between players' browsers, not through Cloudflare, so it uses none of the allowance. Only the short messages that connect two players pass through the room.

## Signing in, profiles and saved games

Everyone signs in with Google to play. The first page is the sign-in page; a room link opens it too, and after signing in you go straight to the room.

- **The first time,** you pick a **username**: 3 to 20 letters, numbers or `_`, not already taken (upper and lower case count as the same). **You can't change it later** (the site's admin can, from the admin page).
- **At the table** you play under your username, and you keep your seat from any device you're signed in on.
- **Your profile** (tap your name on the home page) shows your totals (games, wins, win rate), then for each game how many you've played and won, your best final score and your average. Below that are your past games, newest first: the date, the game, your place and score, and everyone's final scores. **Sign out** is at the top of it.
- **Stats are stored,** not worked out each time: every saved game adds to each signed-in player's totals for that game. Games saved before stats existed were counted once, the first time the new version ran.
- **Profile picture (optional):** tap the square next to your name on the home page, your own avatar in the lobby, or your picture on your profile. Take a selfie with the front camera, or pick a photo. It's cropped to a small square (about 15 KB) and kept with your account, so it follows you to any device and shows beside your name at every table, in your friends' lists and on your profile. Changing it updates it at a table you're sitting at straight away. A selfie kept in your browser from before becomes your profile picture the first time you sign in there. Only signed-in players can load pictures.
- **When a game is saved:** when the host ends it (or it reaches its last round and the host shows the final scores). It's saved as "not finished" if the room closes after 30 minutes of nothing happening with rounds played but nobody ended the game, or if the host lets someone new in partway (everyone starts again from 0, see [The host](#the-host)). Wins only count in finished games. Someone who leaves or is removed before the end isn't in the saved game.
- **What's kept:** your username, when you joined, your games and totals (and how long each game lasted), your profile picture if you add one, your friends, and, for the [admin page](#the-admin-page), when you were on the site, each sign-in (when, and the kind of device: browser and system, like "Chrome on Android") and a log of what you did (signing in and out, rooms you made, joined or left, games, friend requests). From Google, the account's id and its email address are kept; only the site's admins see the address. Not your name or Google picture, and no IP addresses or locations. You stay signed in for 180 days on each device, or until you sign out. The log is kept for 180 days.
- The server checks every room creation and every seat: anyone not signed in is sent to the sign-in page.

### Friends

- **Adding a friend:** on the **Friends** page (the button beside your name on the home page, or at the top of your profile), type their username. Or tap **+ Friend** beside someone in the lobby or on the final scores.
- **They accept** on their Friends page, where a red number shows how many requests are waiting. Asking someone who has already asked you makes you friends straight away.
- **Friends can see each other's profiles:** stats and past games. Nobody else can.
- You can cancel a request you sent, decline one you got, and remove a friend from their profile. Up to 300 friends, and up to 50 requests waiting at once.

### Turning on Google sign-in

The site needs this before anyone can play on it.

1. Open https://console.cloud.google.com, signed in with any Google account, and create a project (any name, like "Cardroom").
2. Go to **APIs & Services > OAuth consent screen** (also called **Google Auth Platform**). Set it up as **External**, with the app name "Cardroom" and your email for support and contact. No extra scopes are needed. Publish the app (**Audience > Publish app**) so anyone can sign in, not only test users. Basic sign-in doesn't need Google's review.
3. Go to **Clients** (or **Credentials > Create credentials > OAuth client ID**). Choose **Web application**. Under **Authorized JavaScript origins**, add your site's address, like `https://cardroom.<your-subdomain>.workers.dev`. To use Google sign-in on your computer too, also add `http://localhost` and `http://localhost:8787`. No redirect URIs are needed.
4. Copy the **Client ID** (it ends in `.apps.googleusercontent.com`). It isn't a secret. Put it in `wrangler.toml`:
   ```toml
   GOOGLE_CLIENT_ID = "1234567890-abc123.apps.googleusercontent.com"
   ```
5. Deploy: `npm run deploy`.

## The admin page

A page for the site's owner, in tabs: **Overview**, **Users**, **Friends**, **Activity**, **Rooms** and **Sounds**.

**Who is an admin:** the Google accounts whose email addresses are in the `ADMIN_EMAILS` secret. It's a secret, so the addresses aren't in the code or shown in Cloudflare's dashboard. To set or change it (several addresses: separate them with commas), run this and type the addresses when asked:

```
npx wrangler secret put ADMIN_EMAILS
```

It takes effect straight away, with no deploy needed.

- **Someone added** becomes an admin the next time they sign in with Google (sign out on your profile, then sign in again). When they sign in, the server checks the email address Google confirmed, and keeps a fingerprint of it (a SHA-256 hash) to recognise an admin.
- **Someone taken off the list** stops being an admin straight away, on every device.
- An admin sees an **Admin** link at the bottom of the home page and at the top of their profile (or can open `?page=admin`). For everyone else the page and its data don't exist.
- **Also by username:** `ADMINS` in `wrangler.toml` (Cardroom usernames, separated by commas) makes admins too. On your own computer, `ADMINS` and `ADMIN_EMAILS` in `.dev.vars` set them for `npm run dev`. There, the test sign-in can pretend Google confirmed an address.

**What it shows** (times in your own time zone; **Refresh** at the top loads it again; the tab you're on stays in the address, so a reload keeps it):

- **Overview:**
  - **Totals:** profiles (and how many are new this week, or signed in without picking a username), rooms open now and how many people are online in them, rooms made, games played (and finished), how many people were on the site today and this week, and friendships.
  - **Rooms open now:** each room's code and game, who made it and when, how far the game is (lobby, round 3 of 13, final scores), when the last move was, how many are in voice chat, and who is in it with their scores (people not connected are greyed out, and anyone sitting out is marked), plus anyone asking to join.
  - **Close room:** asks first, then closes it straight away. Everyone in it sees "This room was closed by the site admin." Rounds already played are saved to their profiles as a game that wasn't finished (or as finished, if the final scores were showing).
  - **Recent visits:** who was on the site, from when to when, and for how long. A visit runs from opening the site until they were last seen there (opening a page, joining a room, or the end of a game they played), and a new one starts after 30 minutes away.
  - **Games:** for each game, rooms made, games played and time played.
- **Users:** a table of everyone who has signed in, most recently seen first: username, email address, when they joined, when last seen, how many devices they're signed in on now, games and friends.
  - **Rename** changes someone's username (same rules as picking one, and it must be free). Their saved games show the new name too. In a room they're already sitting in, they keep the old name until they next join a room.
  - **Activity** opens the Activity tab with only that person's sign-ins and events.
  - **Details** shows their stats, every visit, when each device they're signed in on signed in, and their latest games.
- **Friends:** a table of everyone (with a username) against everyone: **0** not friends, **1** friends, **2** a friend request is waiting (point at a 2 to see who sent it). **Copy as CSV** copies the table for a spreadsheet.
- **Activity:**
  - **Sign-ins:** each device someone signed in on: when, the kind of device, when it was last used, and whether it's still signed in (or when it signed out). The newest 20 show first.
  - **What happened:** a log, newest first, 200 at a time (**Older** for more): sign-ins and sign-outs, usernames picked, pictures changed, friend requests sent, accepted, declined or taken back, friends removed, renames, rooms made, joined, left and closed, people asking to join and the host's answer, people removed, sitting out and back in, hosting passed on, games started, ended and saved, and soundboard sounds added or removed. **Show** narrows it to one person.
- **Rooms:** every room ever made, newest first: its code, game, who made it, when it opened and closed (and why: by itself after nothing happening, from the admin page, or it was already gone), how many people sat down in it and how many games were saved. Tap a room for its history: everything that happened in it, minute by minute, and each game saved from it with the final scores. An open room has a **Close room** button there too.
- **Sounds:** the soundboard's sounds (see [Sounds](#sounds)): add an MP3 (up to 400 KB, about 25 seconds, and up to 48 sounds) with a name and an optional emoji for its button, play one, or remove one.

**What started counting when:** visits, how long games last, and the list of rooms began with the first admin page. Email addresses, the sign-in list and the activity log began with this version: someone's address appears after their next sign-in, sign-ins from before show "not known" for the device, and events from before aren't in the log. Rooms already open when it was deployed are listed the next time something happens in them.

## Sitting out

Anyone can **sit out** for a while: you stay in the room, in voice chat and the soundboard, and keep your seat and score, but aren't dealt in.

- **Sit out:** in the lobby (next to your name), under your hand during a round, or below the result between rounds. It starts from the next deal, so a round you're already playing is finished first.
- **Deal me in:** the same buttons bring you back from the next deal.
- **Scores while you sit out:** in **Declare**, each round you sit out adds the average of that round's points (the points of everyone dealt in, added up and divided by how many, rounded). In **Kachuful**, **Kaadi Tiri** and **Pen Fight** it adds 0. The round's result shows what each person sitting out got, and the scores by round mark those rounds with a `*`.
- Everyone sees who is sitting out (a "sitting out" tag in the player list, and a line under the table). A game still needs its minimum number of players dealt in; if too many sit out, the host is told who.
- The first player still moves one seat along each round, skipping anyone sitting out.
- **The host sitting out** hands hosting to the next player who is dealt in (and online, if anyone is). Everyone is told who the new host is. Dealing back in doesn't take hosting back.

## Between rounds

- **The last hand stays on the table for a pause** when a round ends (3 seconds unless the host changes it), labelled "Round N over", so everyone sees how it finished (the winning trick in Kachuful and Kaadi Tiri, the declare in Declare). In Pen Fight the last flick plays out first, then the pause.
- **Then the result shows**, and the end-of-round sounds play with it (the applause and confetti, or the fah).
- **With "Next round in 3" and a Stop button.** If nobody taps **Stop**, the next round is dealt by itself (the room's alarm deals it, so it happens even if every screen is asleep). Anyone can tap Stop; then everyone sees who stopped it, and the host gets **Deal next round** (and **End game**) as before. The host changing a setting after a round also stops it.
- **The host sets both waits**, with every game's settings (in the lobby, or under **Change settings for the next round**), under "Between rounds":
  - **Pause before the scores:** 0 to 15 seconds, default 3. At 0 the result shows straight away.
  - **Next round deals after:** Off, 3, 5, 8, 10, 15, 20, 30, 45 or 60 seconds on the result, default 3. Off means the host deals each round with **Deal next round**.
- Nothing deals by itself after the last round of a game with set rounds, when a round was stopped (someone left or was removed), or when too few players are dealt in.

## The host

- **Making someone else the host:** the host taps the **⋯** next to a player (in the lobby, or in **Players** during a game) and picks **Make host**. The old host becomes an ordinary player, and everyone is told.
- The host can remove a player from the same **⋯** menu. **Players** in the top bar also shows everyone's totals and the scores by round (other players see these under **Scores**).
- **Removing someone mid-round stops that round:** no points are given for it, and everyone left is dealt a new one straight away (it keeps the same round number, since stopped rounds don't count). If too few players are left for the game, the round just stops, and the host can end the game or wait for others to join.
- Everyone sees who was removed. A removed player can ask to join again with the room code.
- **Once a game has started, new people ask to join.** They see "Asking to join" while the host gets a card at the top of the screen (with a ding) to **Let in** or say **Not now**. Players already in the game who come back after a refresh or a dropped connection sit straight back down, without asking.
- **Letting someone in starts the game again with them:** everyone's score goes back to 0, the game so far is saved to profiles as "not finished", and the first round of a new game is dealt straight away. After the final scores, letting someone in takes everyone back to the lobby instead. Someone still waiting when the host presses **Play again** sits down for the new game.
- **Not now** tells them the host didn't let them in. Closing the page also takes them off the list.

## Declare rules (as built)

- **Card values:** A = 1, 2–10 as shown, J = 11, Q = 12, K = 13, Joker = 0.
- **Host settings:**
  - Decks: 1–4, each with 52 cards and 2 jokers.
  - Cards per player: 2–10, default 5.
  - Failed declare penalty: default 50 points.
- **Start of a round:** each player gets their cards and one card is turned face up. The first player can pick that card up.
- **On your turn, do one of these (no passing):**
  - **Put down, then pick up.** Put down one card, several cards of the same number, or 3+ cards in a row of the same suit. Ace is low only (A-2-3, not Q-K-A), and jokers are not wild. Then pick up one card: from the deck, or the top card the previous player put down. When you put down several cards, the last one you tap goes on top.
  - **Declare.** Everyone's hand is shown.
- **Scoring a declare:**
  - If every other hand is higher, the declarer scores 0 and everyone else scores their hand.
  - If any hand is equal or lower, the declarer scores the penalty. Those equal or lower score 0, and everyone else scores their hand.
- **Rounds:** scores add up across rounds and the first player moves one seat along each round. The host ends the game whenever they like, and the lowest total wins.
- **The table:** players sit around an oval table in turn order, with you at the bottom. On a phone held upright, the table and your hand fit on one screen: the table stretches to the space your hand leaves.
  - Play goes clockwise, so the next player sits on your left.
  - Beside each player are the cards they have put down this round, newest nearest them. "Round history" lists every turn.
  - The player before you is marked "passes to you", with their newest cards highlighted. The middle of the table always shows their latest cards: on your turn that's the pile you pick up from.
- **When the deck runs out:** the older put-down cards are shuffled back in as a new deck.
- **Pictures:** each player's profile picture shows around the table, in the lobby, in Round history and on the results. Players without one show the first letter of their name.
- **Players coming and going:**
  - A refresh or dropped connection puts you back in your seat.
  - Once the game has started, someone new asks the host to let them in, and everyone starts again from 0 (see [The host](#the-host)).
  - The host can remove a player (see [The host](#the-host)).
  - If the host goes offline, the next player who is online (and dealt in, if anyone is) can run the game.

## Kachuful rules (as built)

- **Deck:** one 52-card deck, no jokers. Ace is high.
- **Host settings:**
  - Most cards per player: 1–13, default 7. If there aren't enough cards for everyone to get that many, the most is lowered to what fits (for example, 5 each with 10 players).
  - Points for making your bid: default 10.
- **Rounds:** 1 card each in the first round, then 2, and so on up to the most, then back down to 1. With the default of 7 that is 13 rounds. The game ends after the last round.
- **Trump:** changes every round in the order of the name: **Ka**ali ♠, **Chu**kat ♦, **Fu**li ♣, **L**aal ♥, then round again.
- **Dealer:** moves one seat clockwise each round (marked "D" on their seat). The player after the dealer bids first and leads the first trick. If the player who would deal next leaves, the next seat along deals instead.
- **Bidding:** in turn, everyone says how many tricks they will win (0 up to the number of cards). The dealer bids last and can't choose the number that makes all the bids add up to the number of cards, so someone always misses. Bids are shown to everyone.
- **Playing:**
  - Follow the suit that was led if you can. If you can't, play any card, including a trump.
  - The highest trump wins the trick. With no trump in it, the highest card of the suit led wins.
  - The winner leads the next trick.
- **Scoring:** win exactly the number you bid and you score the points setting (10 by default) plus your bid, so bidding 0 and winning none scores 10. Any other number scores 0. The highest total wins.
- **The table:**
  - Each seat shows tricks won out of the bid, for example `1/2`. It turns green when it matches the bid and red when it has gone over.
  - The card each player puts into the trick lies beside them. When a trick is finished, the winning card is marked for a moment before the next trick starts.
  - "Tricks" lists every bid and every trick played so far this round.
- **Players coming and going:** someone who leaves mid-round has their cards and bid removed, and the round carries on. If fewer than 2 players are left, the round stops and is dealt again. If the host removes someone, the round is dealt again straight away.

## Kaadi Tiri rules (as built)

Also called Kaali Teeri, "the 3 of spades". Rules vary a lot between groups; this is the version built.

- **Players:** 4 to 8.
- **Deck:** one 52-card deck, no jokers. Ace is high.
- **Points in tricks:** 3♠ is 30, every A, K, Q, J and 10 is 10, and every 5 is 5. That's 250 in all; other cards are worth nothing.
- **Dealing:** all the cards are dealt out. When they don't share evenly, low cards worth nothing are taken out first (2♣, 2♦, 2♥, 2♠), so there are always 250 points to win.

  | Players | Cards each | Taken out | Partner cards called |
  | --- | --- | --- | --- |
  | 4 | 13 | none | 1 |
  | 5 | 10 | 2♣ 2♦ | 1 |
  | 6 | 8 | all four 2s | 2 |
  | 7 | 7 | 2♣ 2♦ 2♥ | 2 |
  | 8 | 6 | all four 2s | 3 |
- **Host settings:**
  - Lowest bid: default 150 (50 to 250).
  - Raise by at least: default 5.
- **Bidding:** starting after the dealer, each player bids how many points their team will win, or passes. Bids are in fives, from the lowest bid up to 250, and each one is at least the raise setting more than the last (going straight to 250 is always allowed). Once you pass, you're out of the bidding for that round. When everyone else has passed, the highest bid wins; a bid of 250 wins at once. If nobody bids, the dealer has to bid the lowest bid.
- **Trump and partners:** the winner of the bid picks trump and names cards they don't hold (the number depends on the players, see the table). Whoever holds a named card is their partner. Everyone sees the named cards, but who holds them stays secret, even from the bidder, until that card is played; the partner's own screen tells them. If one player holds two named cards, the team is just smaller.
- **Playing:** the winner of the bid leads. Follow the suit that was led if you can; if you can't, play any card, including a trump. The highest trump wins the trick, or else the highest card of the suit led. The winner takes the trick's points and leads next.
- **Scoring:** if the bidder and partners take at least the bid between them, each of them scores the bid. If not, each of them loses it. Everyone else scores 0. Scores add up across rounds; the dealer moves one seat clockwise each round, and the host ends the game whenever they like. The highest total wins.
- **The table:**
  - While bidding, each seat shows its latest bid, or "pass". The dealer is marked "D", and the middle shows the high bid.
  - During play, the bidder is marked "B" and each partner "P" once they've played a called card. Each seat shows the points it has taken; the bidder's known team is in gold. The middle shows trump, the bid, the team's points so far, and each called card with who played it ("?" until then).
  - "Tricks" lists every bid and every trick so far this round, with its points.
- **Players coming and going:** every hand counts, so if anyone leaves mid-round, the round stops with no points given, and the host deals again. If the host removes someone, the round is dealt again straight away when 4 or more players are left.

## Pen Fight rules (as built)

- **Players:** 2 to 6. Each player's pen lies on a school desk (seen from above), and wears a band in that player's colour with their name over it.
- **Pens:** pick one in the lobby, or between rounds under **Change your pen**; the choice counts from the next round. Anyone who doesn't pick gets a pen nobody else has. Two people can pick the same pen.

  | Pen | Weight | Grip | Bounce | What it's like |
  | --- | --- | --- | --- | --- |
  | Pencil | 0.75 | 0.28 | 0.5 | Light and long. Flies far, but is easy to knock off. |
  | Ballpoint | 1 | 0.32 | 0.55 | The all-rounder. |
  | Gel pen | 1.1 | 0.46 | 0.35 | Rubber grip: stops fast and stays put. |
  | Highlighter | 1.45 | 0.38 | 0.4 | Short and chunky. Hard to shift, but doesn't go far. |
  | Fountain pen | 1.8 | 0.26 | 0.3 | The heaviest. Hard to shove, but slides once it moves. |
  | 4-colour pen | 1.25 | 0.34 | 0.78 | Fat and bouncy: its hits knock pens furthest. |
- **Host settings:**
  - Rounds: default 5 (1 to 15). The game ends after the last one.
  - Points for the last pen on the desk: default 3 (0 to 10).
  - Things on the desk: default 1 (0 to 3): an eraser, then a sharpener, then a second eraser, near the middle. They don't move; pens bounce off them.
- **Each round:** the pens are put down around the middle of the desk, sideways on, the first player's at the bottom. The first player moves one seat along each round. Your screen turns the desk round so your pen starts at your end.
- **Your turn:** touch your pen, pull back and let go, like a catapult: it shoots the opposite way. An arrow shows the direction and the power (the further you pull, the harder, up to 100%). Where you touch matters: in the middle it goes straight, near an end it spins (a curved arrow shows which way).
- **Falling off:** a pen falls when its middle goes over the edge. It can hang over the edge and stay. The pen's player watches the rest of the round.
- **Scoring:** 1 point for each other pen that falls off during your flick (your own doesn't count, and doesn't cost anything). The last pen on the desk gets the bonus. If the last pens all fall off together, nobody gets it. The highest total after the last round wins.
- **Players coming and going:** someone who leaves takes their pen with them, and the round carries on (if only one pen is left, that player wins the round). With fewer than two players left, the round stops.
- **How the physics works:** the pens slide and spin with friction, knock into each other and bounce off things, all worked out by the server (`public/shared/penphysics.js`). Every screen then plays the same flick back with the same code, step by step, so everyone sees exactly the same thing; it only uses arithmetic that gives the same answer in every browser. Working out a flick takes the server well under a millisecond.

## Voice chat

Players in a room can talk live, in the lobby and during any game.

- **Joining:** tap the microphone button in the top bar. The browser asks once for the microphone. A number on the button shows how many others are already in voice.
- **While in voice:** the green button mutes and unmutes you, and the red button leaves voice. Each player's avatar gets a small microphone badge (crossed out when muted) and a green ring while they're speaking.
- **No microphone, or it's blocked:** you join to listen only. Tap the button again to try the microphone after allowing it in the browser's site settings.
- **Dropped connection or refresh:** a short drop doesn't cut the audio. After a refresh, tap the button to join again.
- **Fixing itself:** a connection to another player that doesn't connect within about 10 seconds, or drops and doesn't come back, is set up again, without anyone refreshing. This also covers messages lost while a phone's link to the room was down. If the phone pauses the audio in the background, coming back to the page (or any tap) starts it again, and a microphone the phone took away (a call, another app) is opened again.
- **Connected but silent:** a connection can stay up while sound stops getting through one way (you can't hear someone who can hear you). Every 2 seconds each page checks that sound is still arriving from everyone in voice who isn't muted (silence is sent too, so a quiet player still counts). After about 5 seconds with nothing, that person's microphone badge turns amber ("Their voice isn't reaching you: reconnecting"), and after about 10 seconds the connection is set up again, waiting longer after each try that doesn't help (up to a minute).
- **Microphone checks:** every connection is given the microphone as it is now. A microphone the phone has silenced (it can stay that way after a call) is opened again after a few seconds, or at once when someone can't hear you, while the page is in front and you aren't muted; at most twice in a row, 30 seconds apart. Audio the browser won't play until you tap shows "Tap anywhere to hear voice chat".
- **One tab at a time:** joining voice from a second tab moves you there.
- **Privacy:** audio goes directly between players' browsers and is never recorded or stored. Because it's direct, players in voice can see each other's public IP addresses (as in most video-call apps). Nobody's address is shared until they join voice.

### How it connects, and when it might not

Each pair of players in voice has a direct connection (WebRTC). To find each other, browsers ask a free public address-lookup server (STUN) from Cloudflare or Google. This works for most home and phone networks.

Some strict networks (some office, school or hotel Wi-Fi) block direct connections. For those, players can't hear each other unless you add a relay (TURN) server. This is optional and **not free**: Cloudflare's TURN service costs $0.05 per GB of audio relayed (check Cloudflare's current pricing). A relayed connection between two players uses roughly 40 MB an hour, well under a cent at that rate, and only connections that need the relay use it.

To turn on the relay:

1. In the Cloudflare dashboard, go to **Realtime > TURN Server** and create a TURN key.
2. In this folder, save its two values as secrets (each command asks you to paste one):
   ```powershell
   npx wrangler secret put TURN_KEY_ID
   ```
   ```powershell
   npx wrangler secret put TURN_KEY_API_TOKEN
   ```
3. Run `npm run deploy`. Rooms then hand out short-lived relay passwords. Without these secrets, the relay stays off and nothing is charged.

## Sounds

- **Your turn:** a short ding when the turn comes to you, in every game.
- **A declare** (Declare): a round of applause with confetti when it goes your way, and a "fah" scream when it goes against you.

  | Who declared | It won | It failed |
  | --- | --- | --- |
  | You | applause and confetti | fah |
  | Someone else | fah | applause and confetti |
  | Someone else, and you weren't dealt into that round | applause and confetti | fah |
- **When the end-of-round sounds play:** when the result shows, after the last hand's pause on the table (see "Between rounds"), not while the last hand is still showing.
- **The end of each round** (Kachuful): applause with confetti if you won exactly the tricks you bid, and a "fah" if you didn't. Nothing plays for someone who wasn't dealt into that round.
- **The end of each round** (Kaadi Tiri): if the bidder's team made the bid, the team gets applause with confetti and everyone else gets the fah. If they fell short, it's the other way round. Nothing plays for someone who wasn't dealt into that round.
- **Pen Fight:** a click when you flick, a clack when pens knock together (softer off an eraser, a ting off the sharpener), and a clatter when a pen falls off the desk. When the round ends, the last pen's player gets applause with confetti, and the others in the round get the fah, when the result shows.
- **Turning them off:** the speaker button in the corner of your hand mutes and unmutes the sounds. The choice is kept in that browser. Turning sounds on plays one ding so you know they're working.
- **First tap:** browsers only let a page play sound after you've tapped or typed on it, so sounds start from your first tap (choosing a game, joining or playing a card all count).
- **After the background:** phones pause a page's sound in the background, and sometimes for a call or when the microphone starts. Sound starts again when you come back, or at the latest on your next tap. A sound that can't play at that moment is skipped, rather than playing late.
- **Less motion:** if your phone or computer is set to reduce motion, the confetti is skipped. The sound still plays.
- **Soundboard:** the ♪ button at the top of a room opens it. Tap a sound and everyone in the room hears it on their own device, like the ding, whether or not they're in voice chat (and if their sounds are on). A small note in the top right corner says who played what, without covering the cards. One sound every 1.5 seconds per person, and at most 3 play at once; **Stop sounds** stops them on your device. The sounds are MP3s the site's admin adds on the admin page (**Sounds** tab). They're kept in the accounts database and each device fetches a sound the first time it plays.

The ding and the applause are made in the browser (Web Audio), so there's nothing to download for them. The fah is `public/sounds/fah.mp3`: ["Fah" Scream](https://bigsoundbank.com/fah-scream-s3591.html) from BigSoundBank.com, which the site offers free to use, including commercially, without credit. It's the well-known meme sound, so swap the file if you'd rather not use it.

## On phones

Almost everyone plays on a phone, so the room is laid out for one:

- **The top bar** keeps what you use during a game as icons: voice chat, the room code (tap to copy the invite link), **Players** or **Scores**, and the ♪ soundboard. Rules, the invite link and Leave are in the **⋯** menu.
- **What to do next stays at the bottom of the screen**, within thumb reach: Start game in the lobby, the countdown or Deal next round after a round, Play again at the end.
- **Menus slide up from the bottom** (rules, players, scores, the soundboard, a player's menu).
- **Messages show at the top** in a room, so they never cover your hand.
- **Pen Fight fills the screen:** the players in turn order across the top, the desk in the middle, and whose turn it is at the bottom. Dragging on the desk never scrolls the page.
- **No zooming by accident:** a double tap doesn't zoom the page, holding a card doesn't select text, and a tapped card doesn't stay lifted. Pinch zoom still works.

## How the code is laid out

| File | What it does |
| --- | --- |
| `public/shared/declare.js` | Declare's rules: dealing, moves, scoring. Used by both the server and the browser. |
| `public/shared/kachuful.js` | Kachuful's rules: the rounds, bidding, tricks, scoring |
| `public/shared/kaaditiri.js` | Kaadi Tiri's rules: dealing, the bidding, calling partners, tricks, scoring. Uses Kachuful's trick helpers |
| `public/shared/cards.js` | Decks, shuffling, card labels |
| `public/shared/penfight.js` | Pen Fight's rules: choosing and placing pens, turns, flicks, knock-offs and scoring |
| `public/shared/penphysics.js` | Pen Fight's physics: the pens, sliding, spinning, collisions and falling off, the same on the server and in every browser |
| `public/shared/games.js` | The list of games shown on the home page |
| `src/room.js` | Rooms for any game: players, host controls (removing a player, letting in people who ask to join), rounds, running scores, what's saved when a game ends, and what the admin page sees of a room |
| `src/worker.js` | The Cloudflare server: signs people in and out, creates rooms, runs each one over WebSockets, serves profile pictures, the admin page's data and closing rooms from it, and keeps accounts, friends and saved games in one Durable Object (`Accounts`) |
| `src/accounts.js` | Accounts in SQLite: users, usernames, email addresses, sessions, profile pictures, friends, saved games, stats and profiles, plus visits, the activity log, the list of rooms and the soundboard's sounds for the admin page |
| `src/google.js` | Checks the token Google's sign-in button gives the page |
| `src/photo.js` | Checks that an uploaded profile picture is a small JPEG, PNG or WEBP image |
| `src/sound.js` | Checks a soundboard sound the admin adds: an MP3 of at most 400 KB, with a short name and emoji |
| `src/voice.js` | Voice chat on the server: checks the connection messages players pass to each other, and gets relay passwords if TURN is set up |
| `public/app.js`, `public/styles.css` | The browser app: sign-in, username, profile, friends and admin pages, home, lobby, asking to join and the host's answer, Declare's table, scores, the photo camera, the voice buttons and when to play each sound |
| `public/kachuful-ui.js` | Kachuful's table, round result, rules and trick list |
| `public/kaaditiri-ui.js` | Kaadi Tiri's table (bidding, choosing trump and partners, tricks), round result, rules and trick list |
| `public/penfight-ui.js` | Pen Fight's desk (a canvas: the desk and its doodles, the pens, aiming and flicking, playing flicks back with sparks and falls), the pen picker, round result and rules |
| `public/voice.js` | Voice chat in the browser: the microphone, a connection to each player in voice (set up again if it stops working), and who is speaking |
| `public/effects.js`, `public/sounds/fah.mp3` | The your-turn ding, the applause and fah at the end of a round, the soundboard's sounds, the confetti, and the sound on/off setting. Each game's `cheer()` says which one a player hears |
| `test/declare.test.js`, `test/kachuful.test.js`, `test/kaaditiri.test.js`, `test/photo.test.js`, `test/voice.test.js` | Tests for the rules, rooms, photo checks and voice messages |
| `test/voice-client.test.js` | Tests for voice chat in the browser, with stand-in connections and microphones: a connection that brings no sound, someone muted, a silenced microphone, and whose voice isn't getting through |
| `test/accounts.test.js` | Tests for accounts, usernames, saved games and profiles, Google sign-in checks, and the host removing players |
| `test/social.test.js` | Tests for profile pictures, stats, friends, and the host letting people in |
| `test/admin.test.js` | Tests for visits, how long games last, the list of rooms, and what the admin page is given |
| `test/logs.test.js` | Tests for email addresses, the sign-in list and activity log, renaming, each room's history, and the soundboard's sounds |
| `test/host.test.js` | Tests for passing hosting on (sitting out, Make host, leaving) and dealing the next round by itself, including Stop and the host's two waits between rounds |
| `test/penfight.test.js` | Tests for Pen Fight: the physics (sliding, spinning, falling off, collisions, a flick playing back exactly), placing pens, turns, scoring, players leaving, picking pens, and the pause after the last flick |
| `test/sitout.test.js` | Tests for sitting out: who is dealt in, the points it adds in each game, and what the room logs |

The server is the only place a move is checked and the deck is kept. Each player's browser receives only their own hand and the card counts of everyone else.

**Adding another game:**

1. Write a rules module with the same shape as `declare.js` (`settings`, `checkStart`, `startRound`, `act`, `removePlayer`, `view`). Set `lowWins` to say whether the lowest or highest total wins. A game with a set number of rounds also has `rounds`, like `kachuful.js`. For the end-of-round sounds, add `cheer(result, you)`: true for applause, false for the fah, null for nothing. If sitting out should score something other than 0, add `sitOutPoints(points)`, like `declare.js`.
2. Add it to `games.js`. To try it out before everyone sees it, also add it to `UNLISTED` there (then only `?games=all` on the home page shows it).
3. Give it its screens (`table`, `result`, `rules`, `history`), like `kachuful-ui.js`, and add them to `gameUIs` in `app.js`. If a stopped round needs its own message, add `stopped` too, like `kaaditiri-ui.js`.

The home page, lobby, settings, rounds and scoreboard work for it without changes.
