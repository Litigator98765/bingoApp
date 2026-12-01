const { createApp } = require('./app');

const port = Number(process.env.PORT) || 3000;
// Only reachable from this machine by default (in production Caddy sits in front).
// Set HOST=0.0.0.0 to open it to other devices, e.g. a phone on your Wi-Fi.
const host = process.env.HOST || '127.0.0.1';
createApp().listen(port, host, () => {
  console.log(`Bingo 2027 running at http://${host === '0.0.0.0' ? 'localhost' : host}:${port}`);
});
