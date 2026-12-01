// Fills a local dev server with sample people, a group, and goals.
// Usage: npm start (in another terminal), then: node scripts/seed-dev.js
// Dev accounts: ann@example.test / bob@example.test / cy@example.test, password "bingo-dev-2027"
const BASE = process.env.BASE_URL || 'http://localhost:3000';
const PASSWORD = 'bingo-dev-2027';

async function call(cookie, path, body, method = 'POST') {
  const res = await fetch(BASE + '/api' + path, {
    method, headers: { 'Content-Type': 'application/json', cookie: cookie || '' }, body: JSON.stringify(body),
  });
  const set = res.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
  return { data: await res.json(), cookie: set || cookie };
}

async function user(email, displayName) {
  let r = await call(null, '/signup', { email, displayName, password: PASSWORD });
  if (!r.data.user) r = await call(null, '/login', { email, password: PASSWORD });
  return r.cookie;
}

const goals = ['Read 12 books', 'Run a 5K', 'Learn to make bread', 'Visit a new state', 'Call Grandma weekly',
  'Drink more water', 'Try 10 new recipes', 'Go camping', 'Save $1,000', 'Plant a garden', 'Learn 5 songs on guitar',
  'Volunteer 3 times', 'No phone at dinner', 'Hike a 14er', 'Write 20 letters', 'Finish a puzzle', 'See a play',
  'Take a pottery class', 'Do 50 workouts', 'Watch a sunrise', 'Organize the garage', 'Learn to juggle',
  'Go to a concert', 'Swim in the ocean'];
const counters = { 'Read 12 books': 12, 'Try 10 new recipes': 10, 'Volunteer 3 times': 3, 'Write 20 letters': 20,
  'Do 50 workouts': 50, 'Learn 5 songs on guitar': 5 };

(async () => {
  const people = [await user('ann@example.test', 'Ann'), await user('bob@example.test', 'Bob'), await user('cy@example.test', 'Cy')];
  const { data } = await call(people[0], '/groups', { name: 'The Family' });
  for (const c of people.slice(1)) await call(c, '/groups/join', { code: data.group.inviteCode });
  const positions = [...Array(25).keys()].filter((p) => p !== 12);
  for (const [i, c] of people.entries()) {
    for (const [j, pos] of positions.entries()) {
      const text = goals[(j + i * 5) % goals.length];
      await call(c, `/squares/${pos}`, { text, target: counters[text] || 1 }, 'PUT');
    }
  }
  const doneSets = [[0, 1, 2, 3, 4, 7, 17], [5, 9, 15, 20], [0, 6, 18, 24, 11]];
  for (const [i, c] of people.entries()) for (const p of doneSets[i]) await call(c, `/squares/${p}/progress`, { done: true });
  await call(people[0], '/squares/10/progress', { value: 4 });
  console.log(`Seeded. Group invite code: ${data.group.inviteCode}`);
})();
