# Bingo 2027

Goal bingo for friends and family. Everyone makes a 5×5 card of 24 goals for 2027 (the center is free), checks them off through the year, and sees how everyone in their groups is doing.

- Email + password accounts with password reset by email
- Groups with invite links (for example, one for family and one for friends). Each person has one card, shared with all their groups.
- Family cards: run a card for someone without a login (like a child) from the Account page. It's in all your groups, and only you can edit it.
- Everyone: a global group, first in the Groups tab, that ranks every user. Anyone signed in can open anyone's card; private goals stay hidden.
- Counter goals ("Read 12 books" → 4 / 12)
- Bingo lines highlighted; group pages rank members by bingos, then goals done
- Phone-first design; can be added to the home screen

## Run locally

```bash
npm install
npm run dev            # http://localhost:3000
node scripts/seed-dev.js   # optional: sample people, group, and goals (see the file for logins)
npm test
```

Without SES settings, password-reset links are printed to the server console.

## Layout

- `server/`: Express API (`routes/auth.js`, `routes/groups.js`, `routes/cards.js`), SQLite (`db.js`), bingo scoring (`bingo.js`), SES email (`mailer.js`)
- `ui/`: the web app (plain HTML/CSS/JS, no build step)
- `test/`: `node:test` + supertest
- `deploy/`: server config, backup script, and `push.sh` to deploy. See [DEPLOY.md](DEPLOY.md) for the AWS setup.
