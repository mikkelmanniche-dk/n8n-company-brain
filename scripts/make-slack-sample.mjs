// Writes a small, fictional Slack export to slack-export/ in Slack's real export format:
// channels.json, users.json and one folder per channel with one JSON file per day.
import { mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const OUT = join(dirname(fileURLToPath(import.meta.url)), '..', 'slack-export');
rmSync(OUT, { recursive: true, force: true });

const users = [
  ['U01LENA', 'lena.brandt', 'Lena Brandt', 'Finance Operations Lead'],
  ['U02TOM', 'tom.okafor', 'Tom Okafor', 'Account Executive'],
  ['U03PRIYA', 'priya.nair', 'Priya Nair', 'IT Administrator'],
  ['U04JONAS', 'jonas.weber', 'Jonas Weber', 'Software Engineer'],
  ['U05SARA', 'sara.lind', 'Sara Lind', 'People Partner'],
  ['U06BEN', 'ben.carter', 'Ben Carter', 'Engineering Manager'],
  ['U07MIA', 'mia.rossi', 'Mia Rossi', 'Support Agent'],
].map(([id, name, real, title]) => ({ id, team_id: 'T0KESTREL', name, real_name: real, deleted: false, is_bot: false,
  profile: { title, real_name: real, display_name: real.split(' ')[0] } }));
const byId = Object.fromEntries(users.map((u) => [u.id, u]));

const channels = [
  ['C01FIN', 'ask-finance', 'Questions about expenses, invoices and budgets. Answered by Finance.'],
  ['C02IT', 'ask-it', 'Accounts, access and devices. Answered by IT.'],
  ['C03PPL', 'ask-people', 'Leave, benefits and onboarding. Answered by People.'],
  ['C04ENG', 'eng-releases', 'Release coordination. Owned by Engineering.'],
  ['C05RND', 'random', 'Anything that is not work.'],
].map(([id, name, purpose]) => ({ id, name, created: 1735689600, creator: 'U06BEN', is_archived: false, is_general: name === 'random',
  members: users.map((u) => u.id), topic: { value: '', creator: '', last_set: 0 }, purpose: { value: purpose, creator: 'U06BEN', last_set: 1735689600 } }));

// thread: [channel, date, time, user, text, replies: [[minutesLater, user, text, reactions?]]]
const threads = [
  ['ask-finance', '2026-12-08', '09:12', 'U02TOM', 'Can I expense a co-working day pass when I am travelling for a customer visit?', [
    [6, 'U01LENA', 'Yes. Up to EUR 30 per day, with a receipt, under the category "Travel - other". Only on days you would otherwise work from the hotel.', ['white_check_mark']],
    [9, 'U02TOM', 'Perfect, thanks!'],
  ]],
  ['ask-finance', '2026-12-10', '14:03', 'U04JONAS', 'How much can I spend on meals when I travel? The travel tips page says EUR 60 a day.', [
    [11, 'U01LENA', 'It is EUR 45 per day, as in the expense policy. The travel tips page is out of date, I will ask People to fix it.', ['white_check_mark']],
  ]],
  ['ask-it', '2026-12-09', '10:41', 'U07MIA', 'How do I get access to the staging database?', [
    [14, 'U03PRIYA', 'Request "Staging DB (read-only)" in the IT portal. Your manager approves, then IT adds you to the db-staging-readonly group within one working day. Write access needs a ticket with a reason and expires after 7 days.', ['white_check_mark']],
    [20, 'U07MIA', 'Got it, thank you!'],
  ]],
  ['ask-it', '2026-12-11', '16:22', 'U04JONAS', 'Do I need a VPN to open the internal dashboards from home?', []],
  ['ask-people', '2026-12-07', '11:05', 'U02TOM', 'How many vacation days do we get, and do Dec 24 and Dec 31 count?', [
    [25, 'U05SARA', '30 days per calendar year. Dec 24 and Dec 31 are company days off, so they do not count. Up to 5 unused days carry over until 31 March.', ['white_check_mark']],
    [31, 'U02TOM', 'Great, thanks Sara'],
  ]],
  ['ask-people', '2026-12-11', '09:30', 'U03PRIYA', 'Is there a budget for conferences or courses?', []],
  ['eng-releases', '2026-12-09', '08:55', 'U07MIA', 'Are we still releasing every second Thursday?', [
    [7, 'U06BEN', 'No, since October we release every Tuesday. See the decision record in decisions/.'],
  ]],
  ['random', '2026-12-10', '13:58', 'U04JONAS', 'Anyone up for a virtual coffee at 3?', [[2, 'U07MIA', 'Sure!']]],
];

const files = {};
let seq = 0;
const ts = (date, time, plusMin = 0) => {
  const t = Date.parse(`${date}T${time}:00Z`) / 1000 + plusMin * 60;
  return `${t}.${String(100 + (seq++ % 900)).padStart(6, '0')}`;
};
const msg = (user, text, tsv, extra = {}) => ({ type: 'message', user, text, ts: tsv, team: 'T0KESTREL',
  user_profile: { real_name: byId[user].real_name, display_name: byId[user].profile.display_name }, ...extra });

for (const [channel, date, time, user, text, replies] of threads) {
  const rootTs = ts(date, time);
  const replyMsgs = replies.map(([plus, u, t, reactions]) => msg(u, t, ts(date, time, plus), {
    thread_ts: rootTs, parent_user_id: user,
    ...(reactions ? { reactions: reactions.map((name) => ({ name, users: [user], count: 1 })) } : {}),
  }));
  const root = msg(user, text, rootTs, replies.length ? {
    thread_ts: rootTs, reply_count: replies.length, reply_users_count: new Set(replies.map((r) => r[1])).size,
    latest_reply: replyMsgs[replyMsgs.length - 1].ts, reply_users: [...new Set(replies.map((r) => r[1]))],
    replies: replyMsgs.map((r) => ({ user: r.user, ts: r.ts })),
  } : {});
  const key = `${channel}/${date}.json`;
  (files[key] ||= []).push(root, ...replyMsgs);
}

mkdirSync(OUT, { recursive: true });
writeFileSync(join(OUT, 'users.json'), JSON.stringify(users, null, 2));
writeFileSync(join(OUT, 'channels.json'), JSON.stringify(channels, null, 2));
for (const [key, list] of Object.entries(files)) {
  mkdirSync(join(OUT, dirname(key)), { recursive: true });
  list.sort((a, b) => Number(a.ts) - Number(b.ts));
  writeFileSync(join(OUT, key), JSON.stringify(list, null, 2));
}
console.log('wrote', Object.keys(files).length, 'day files to slack-export/');
